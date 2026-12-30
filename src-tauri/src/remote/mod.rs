//! Remote machines over SSH: a project at `ssh://host/path` lives on another computer (a VPS,
//! the PC at home), and Nyxs reads, edits, searches and runs commands there through a small
//! helper (`remote/` crate, `nyxs-remote`) that it uploads on the first connection.
//!
//! The account's cloud computer is one more machine (`cloud://path`, host `uri::CLOUD_HOST`),
//! reached over a WebSocket instead of ssh (`cloud.rs`). It has the helper already, and it
//! sleeps: only what the user does wakes it (`user_acted`, `wake`).
//!
//! Commands that take a path check `uri::parse` first and come here for remote ones; the rest
//! of the app keeps working with local paths unchanged.

pub(crate) mod askpass;
pub(crate) mod cloud;
mod cloud_tunnel;
pub mod commands;
mod conn;
pub mod fs;
pub(crate) mod git;
pub mod hosts;
mod install;
mod link;
// The computer's end is in it too: only the helper and the tests use it.
#[cfg_attr(not(test), allow(dead_code))]
mod mux;
pub mod node;
pub mod procs;
pub mod ssh;
pub mod tunnel;
pub mod uri;

use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter};

pub use conn::{HostInfo, RemoteError};
pub use uri::{is_cloud, is_remote, parse, RemotePath};

pub(crate) use conn::Conn;
use link::StartError;

/// Bumped together with `PROTOCOL` in `remote/src/main.rs` when requests change shape.
pub const PROTOCOL: u32 = 1;

static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

pub(crate) fn app() -> Option<&'static AppHandle> {
    APP.get()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusEvent {
    pub host: String,
    /// `connecting`, `installing`, `connected`, `disconnected` or `error`; the cloud computer
    /// also `waking`, `restoring` (its disk comes back from the archive) and `asleep`.
    pub state: String,
    /// Why it isn't awake yet, the server's word for it (`box_full`: no room for it now).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// How much of its disk is back while it is `restoring`, 0 to 100.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<u64>,
    /// `RemoteError::kind` of an `error`, for the interface to say it in its own words.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub info: Option<HostInfo>,
}

fn emit_status(host: &str, state: &str, message: Option<String>, info: Option<HostInfo>) {
    emit(StatusEvent {
        host: host.to_string(),
        state: state.to_string(),
        detail: None,
        progress: None,
        kind: None,
        message,
        info,
    });
}

/// The last thing said of the cloud computer, for a page that wasn't there to hear it (the app's
/// page reloads, the connection stays).
fn last_cloud_status() -> &'static Mutex<Option<StatusEvent>> {
    static L: OnceLock<Mutex<Option<StatusEvent>>> = OnceLock::new();
    L.get_or_init(Default::default)
}

pub(crate) fn cloud_status() -> Option<StatusEvent> {
    last_cloud_status()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

fn emit(event: StatusEvent) {
    if is_cloud(&event.host) {
        *last_cloud_status()
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(event.clone());
    }
    if let Some(app) = app() {
        let _ = app.emit("remote-status", event);
    }
}

/// The state of the connection to one machine. Dialing runs outside the lock, so status
/// checks (`existing`) and `disconnect` never wait for a dial.
#[derive(Default)]
enum State {
    #[default]
    Idle,
    /// A dial is under way since then; other callers wait for its result instead of dialing
    /// again.
    Connecting(Instant),
    Connected(Arc<Conn>),
    /// The last dial failed: until `RETRY_AFTER` passes, callers get the same error at once
    /// instead of each one waiting for ssh to fail again. An asleep cloud computer is here too.
    Failed(Instant, RemoteError),
}

#[derive(Default)]
struct SlotState {
    state: State,
    /// Bumped by `disconnect`: a dial that finishes after it is closed instead of kept.
    generation: u64,
    /// The user did something on the cloud computer: the next dial wakes it.
    wake: bool,
}

#[derive(Default)]
struct SlotInner {
    state: Mutex<SlotState>,
    changed: Condvar,
}

type Slot = Arc<SlotInner>;

const RETRY_AFTER: Duration = Duration::from_secs(10);
/// An asleep cloud computer isn't a failure to try again soon: the app's polls leave it alone,
/// looking only now and then in case another of the user's PCs woke it.
const ASLEEP_FOR: Duration = Duration::from_secs(5 * 60);
/// Without a session, until the user signs in again.
const SIGNED_OUT_FOR: Duration = Duration::from_secs(60);
/// How long a call waits for the cloud computer to wake, from the start of its dial. The dial
/// goes on: restoring a disk takes minutes, which no file read should hang for.
const WAKE_PATIENCE: Duration = Duration::from_secs(45);

fn retry_after(e: &RemoteError) -> Duration {
    match e.kind.as_str() {
        cloud::KIND_ASLEEP => ASLEEP_FOR,
        cloud::KIND_SIGNED_OUT => SIGNED_OUT_FOR,
        _ => RETRY_AFTER,
    }
}

fn slots() -> &'static Mutex<HashMap<String, Slot>> {
    static SLOTS: OnceLock<Mutex<HashMap<String, Slot>>> = OnceLock::new();
    SLOTS.get_or_init(Default::default)
}

fn slot(host: &str) -> Slot {
    slots()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(host.to_string())
        .or_default()
        .clone()
}

fn lock(slot: &SlotInner) -> std::sync::MutexGuard<'_, SlotState> {
    slot.state.lock().unwrap_or_else(|e| e.into_inner())
}

/// The live connection to `host`, opening it (and installing the helper there) if needed.
/// Opening takes a few seconds; every later call reuses it. It never wakes the cloud computer.
pub(crate) fn conn(host: &str) -> Result<Arc<Conn>, RemoteError> {
    connect(host, false, Some(WAKE_PATIENCE))
}

/// `conn`, or a fresh dial when `retry_now` even if the last one failed a moment ago: the user
/// pressing "connect" shouldn't get the cached error. `patience` is for the cloud computer only.
fn connect(
    host: &str,
    retry_now: bool,
    patience: Option<Duration>,
) -> Result<Arc<Conn>, RemoteError> {
    match existing(host) {
        Some(c) => Ok(c),
        None => conn::waiting(|| dial(host, retry_now, patience)),
    }
}

fn dial(host: &str, retry_now: bool, patience: Option<Duration>) -> Result<Arc<Conn>, RemoteError> {
    // Checked before anything reaches ssh (or scp, to install the helper).
    if !uri::valid_host(host) {
        return Err(RemoteError::new(
            "badHost",
            format!("{host} isn't a machine name ssh can take."),
        ));
    }
    let slot = slot(host);
    let mut guard = lock(&slot);
    let mut retry_now = retry_now;
    let mut dialed = false;
    loop {
        match &guard.state {
            State::Connected(c) if c.is_alive() => {
                let open = c.clone();
                // Awake already: nothing left for a later dial to wake.
                guard.wake = false;
                return Ok(open);
            }
            State::Connecting(since) => {
                let left = patience
                    .filter(|_| is_cloud(host))
                    .map(|p| p.saturating_sub(since.elapsed()));
                guard = match left {
                    Some(Duration::ZERO) => {
                        return Err(RemoteError::new(
                            "waking",
                            "Your cloud computer is still starting. Try again in a moment.",
                        ))
                    }
                    Some(left) => {
                        let waited = slot.changed.wait_timeout(guard, left);
                        waited.unwrap_or_else(|e| e.into_inner()).0
                    }
                    None => slot.changed.wait(guard).unwrap_or_else(|e| e.into_inner()),
                };
                // The dial we waited for is the retry the caller asked for.
                retry_now = false;
                continue;
            }
            // Woken by the user meanwhile: the answer from before no longer counts.
            State::Failed(at, e) if !retry_now && !guard.wake && at.elapsed() < retry_after(e) => {
                return Err(e.clone())
            }
            State::Idle if dialed => return Err(closed_while_opening(host)),
            _ => {}
        }
        guard.state = State::Connecting(Instant::now());
        let generation = guard.generation;
        if !is_cloud(host) {
            drop(guard);
            emit_status(host, "connecting", None, None);
            return finish_dial(host, &slot, generation, open(host));
        }
        // Waking can take minutes: the dial has a thread of its own and whoever asked waits as
        // long as they can.
        let wake = std::mem::take(&mut guard.wake);
        (dialed, retry_now) = (true, false);
        let (owned, slot) = (host.to_string(), slot.clone());
        std::thread::spawn(move || {
            // The app's own dials say nothing until they know: a poll that finds the computer
            // asleep would show it connecting each time.
            if wake {
                emit_status(&owned, "connecting", None, None);
            }
            let opened = open_cloud(&slot, generation, wake);
            let _ = finish_dial(&owned, &slot, generation, opened);
        });
    }
}

fn closed_while_opening(host: &str) -> RemoteError {
    RemoteError::new(
        "disconnected",
        format!(
            "The connection to {} was closed while it opened.",
            uri::label(host)
        ),
    )
}

/// Keeps what a dial gave for everyone who waits for it.
fn finish_dial(
    host: &str,
    slot: &SlotInner,
    generation: u64,
    opened: Result<Arc<Conn>, RemoteError>,
) -> Result<Arc<Conn>, RemoteError> {
    let mut guard = lock(slot);
    let result = if guard.generation != generation {
        // Disconnected while dialing: the user (or shutdown) no longer wants it.
        if let Ok(c) = &opened {
            c.close();
        }
        // The state stays: `reset` cleared it, and by now it may be a newer dial's.
        Err(closed_while_opening(host))
    } else {
        match &opened {
            Ok(c) => {
                guard.state = State::Connected(c.clone());
                guard.wake = false;
                emit_status(host, "connected", None, Some(c.info.clone()));
            }
            Err(e) => {
                guard.state = State::Failed(Instant::now(), e.clone());
                if e.kind == cloud::KIND_ASLEEP {
                    emit_status(host, "asleep", None, None);
                } else {
                    emit(StatusEvent {
                        host: host.to_string(),
                        state: "error".into(),
                        detail: None,
                        progress: None,
                        kind: Some(e.kind.clone()),
                        message: Some(e.message.clone()),
                        info: None,
                    });
                }
            }
        }
        opened
    };
    drop(guard);
    slot.changed.notify_all();
    if let Ok(c) = &result {
        procs::reattach(host, c);
    }
    result
}

fn open(host: &str) -> Result<Arc<Conn>, RemoteError> {
    let lost_host = host.to_string();
    let on_lost = move |lost: conn::Lost| {
        tunnel::close_host(&lost_host);
        emit_status(&lost_host, "disconnected", None, None);
        procs::orphaned(&lost_host, lost.kept);
    };
    let target = install::known_target(host);
    if let Some(t) = &target {
        if let Ok(cmd) = install::helper_command(t) {
            match over_ssh(host, &cmd, on_lost.clone()) {
                Ok(c) => return Ok(c),
                Err(StartError::Failed(e)) => return Err(e),
                Err(StartError::NoHelper(_)) => {}
            }
        }
    }
    emit_status(host, "installing", None, None);
    let t = install::install(host)?;
    let cmd = install::helper_command(&t)?;
    match over_ssh(host, &cmd, on_lost) {
        Ok(c) => Ok(c),
        Err(StartError::Failed(e)) => Err(e),
        Err(StartError::NoHelper(detail)) => Err(RemoteError::new(
            "helper",
            format!(
                "Nyxs' helper didn't start on the machine.{}",
                if detail.trim().is_empty() {
                    String::new()
                } else {
                    format!("\n{}", detail.trim())
                }
            ),
        )),
    }
}

fn over_ssh(
    host: &str,
    helper_command: &str,
    on_lost: impl FnOnce(conn::Lost) + Send + 'static,
) -> Result<Arc<Conn>, StartError> {
    Conn::start(
        link::ssh_link(host, helper_command)?,
        PROTOCOL,
        Box::new(on_lost),
    )
}

/// The connection to the cloud computer, waking it only with `wake`.
fn open_cloud(slot: &Slot, generation: u64, wake: bool) -> Result<Arc<Conn>, RemoteError> {
    let on_step = |step: cloud::Step| {
        emit(StatusEvent {
            host: uri::CLOUD_HOST.to_string(),
            state: step.state.to_string(),
            detail: step.detail.map(str::to_string),
            progress: step.progress,
            kind: None,
            message: None,
            info: None,
        });
    };
    let link = cloud::open(wake, &on_step, &|| lock(slot).generation == generation)?;
    let lost_slot = slot.clone();
    let on_lost = move |lost: conn::Lost| {
        if !lost.asleep {
            emit_status(uri::CLOUD_HOST, "disconnected", None, None);
            return procs::orphaned(uri::CLOUD_HOST, lost.kept);
        }
        // Its processes ended with it: whoever reads them is told, and nobody dials again.
        {
            let mut guard = lock(&lost_slot);
            if matches!(&guard.state, State::Connected(c) if !c.is_alive()) {
                guard.state = State::Failed(Instant::now(), cloud::asleep());
            }
        }
        tunnel::close_host(uri::CLOUD_HOST);
        emit_status(uri::CLOUD_HOST, "asleep", None, None);
        procs::ended(lost.kept);
    };
    match Conn::start(link, PROTOCOL, Box::new(on_lost)) {
        Ok(c) => Ok(c),
        Err(StartError::Failed(e)) => Err(e),
        // It comes with the computer, so there is nothing to install: another version of Nyxs is
        // on one of the two ends.
        Err(StartError::NoHelper(detail)) => Err(RemoteError::new(
            "helper",
            format!("Your cloud computer and this Nyxs have versions that don't work together ({detail}). Update Nyxs or restart the computer."),
        )),
    }
}

/// The connection only if it is already open: for status checks that must not dial.
pub(crate) fn existing(host: &str) -> Option<Arc<Conn>> {
    let slot = slots()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(host)
        .cloned()?;
    let guard = lock(&slot);
    match &guard.state {
        State::Connected(c) if c.is_alive() => Some(c.clone()),
        _ => None,
    }
}

/// The open connection to `host`, if any, for code outside this module that registers for
/// its events.
pub(crate) fn existing_conn(host: &str) -> Option<Arc<Conn>> {
    existing(host)
}

/// The connection to `host`, opening it if needed.
pub(crate) fn conn_for(host: &str) -> Result<Arc<Conn>, RemoteError> {
    conn(host)
}

/// The connection to `host`, dialing again now even if the last attempt just failed. Nyxs' own
/// doing: it doesn't wake the cloud computer.
pub(crate) fn reconnect(host: &str) -> Result<Arc<Conn>, RemoteError> {
    connect(host, true, Some(WAKE_PATIENCE))
}

/// `conn` for what the user waits for on screen: while the cloud computer wakes, for as long as
/// that takes. It doesn't wake it by itself.
pub(crate) fn conn_awaited(host: &str) -> Result<Arc<Conn>, RemoteError> {
    connect(host, false, None)
}

/// `reconnect` because the user asked: it wakes the cloud computer and waits for as long as
/// that takes.
pub(crate) fn wake(host: &str) -> Result<Arc<Conn>, RemoteError> {
    // Not on one already awake: it would stay for a later dial, after the computer slept.
    if is_cloud(host) && existing(host).is_none() {
        lock(&slot(host)).wake = true;
    }
    connect(host, true, None)
}

/// The user did something on `host` (a message, a key in its terminal, a file opened or saved
/// by hand): it keeps the cloud computer awake, or wakes it. The interface says so from where
/// the user acts (`noteUserAction` in `src/lib/remote.ts`), since a command can't tell by itself
/// whether the user or a poll asked for it, and a poll must never count. It answers at once:
/// what the action asks for next already finds the dial that wakes the computer.
pub(crate) fn user_acted(host: &str) {
    if !is_cloud(host) {
        return;
    }
    let slot = slot(host);
    {
        let mut guard = lock(&slot);
        match &guard.state {
            State::Connected(c) if c.is_alive() => return c.user_active(),
            // Without a connection to the Internet, each key would be another try.
            State::Failed(at, e)
                if e.kind != cloud::KIND_ASLEEP && at.elapsed() < retry_after(e) =>
            {
                return
            }
            _ => guard.wake = true,
        }
    }
    let host = host.to_string();
    std::thread::spawn(move || {
        let _ = connect(&host, false, None);
    });
}

/// The account in use changed: the other one's computer isn't this one's.
pub(crate) fn account_changed() {
    // Also a dial under way. On a thread: it waits for the machine to stop what ran there.
    std::thread::spawn(|| disconnect(uri::CLOUD_HOST));
}

/// Forgets `slot`'s connection (closing it) and any cached failure; a dial under way is
/// dropped when it finishes.
fn reset(slot: &SlotInner) {
    // Closed on purpose: the processes kept for a lost connection stop too, instead of waiting
    // on the machine for an app that isn't coming back. Outside the lock, which status checks take.
    let open = match &lock(slot).state {
        State::Connected(c) if c.is_alive() => Some(c.clone()),
        _ => None,
    };
    if let Some(c) = open {
        for id in c.kept_procs() {
            let _ = c.call(
                "kill",
                serde_json::json!({ "proc": id }),
                Some(Duration::from_secs(2)),
            );
        }
    }
    let mut guard = lock(slot);
    guard.generation += 1;
    guard.wake = false;
    if let State::Connected(c) = std::mem::take(&mut guard.state) {
        c.close();
    }
    drop(guard);
    slot.changed.notify_all();
}

pub(crate) fn existing_info(host: &str) -> Option<HostInfo> {
    existing(host).map(|c| c.info.clone())
}

pub fn disconnect(host: &str) {
    let slot = slots()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(host)
        .cloned();
    if let Some(slot) = slot {
        reset(&slot);
    }
    tunnel::close_host(host);
}

pub fn shutdown_all() {
    let all: Vec<Slot> = slots()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .values()
        .cloned()
        .collect();
    for slot in all {
        reset(&slot);
    }
    tunnel::close_all();
    procs::shutdown_all();
}

/// A request to the helper on `host`, with the default 60-second patience.
pub(crate) fn call(host: &str, op: &str, params: Value) -> Result<Value, RemoteError> {
    conn(host)?.call(op, params, Some(Duration::from_secs(60)))
}

pub(crate) fn call_with(
    host: &str,
    op: &str,
    params: Value,
    timeout: Option<Duration>,
) -> Result<Value, RemoteError> {
    conn(host)?.call(op, params, timeout)
}

pub(crate) fn info(host: &str) -> Result<HostInfo, RemoteError> {
    Ok(conn(host)?.info.clone())
}

/// Against a real SSH server: `NYXS_SSH_CONFIG=<config> NYXS_REMOTE_TEST_HOST=<host>
/// cargo test remote::live -- --ignored --nocapture`. The host needs a writable home.
///
/// With `NYXS_REMOTE_TEST_OVER=cloud` too, the same tests run on that machine as if it were the
/// cloud computer: `cloud://` paths, over the WebSocket instead of ssh (`cloud::tests::bridge_to`).
/// `NYXS_REMOTE_TEST_OVER=server` runs them on a real cloud computer, through the real server at
/// `NYXS_API_BASE` with the session `NYXS_CLOUD_TEST_TOKEN` (`e2e-native/cloud.ts` starts all that).
#[cfg(test)]
mod live {
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use crate::agent::*;

    fn host() -> Option<String> {
        let over = std::env::var("NYXS_REMOTE_TEST_OVER").unwrap_or_default();
        let cloud = super::uri::CLOUD_HOST;
        static READY: std::sync::Once = std::sync::Once::new();
        if over == "server" {
            READY.call_once(|| {
                super::cloud::tests::real_server();
                super::wake(cloud).expect("wake");
            });
            return Some(cloud.to_string());
        }
        let host = std::env::var("NYXS_REMOTE_TEST_HOST")
            .ok()
            .filter(|h| !h.is_empty())?;
        if over != "cloud" {
            return Some(host);
        }
        READY.call_once(|| super::cloud::tests::bridge_to(&host));
        Some(cloud.to_string())
    }

    #[test]
    #[ignore]
    fn files_search_and_commands_work_on_the_remote_machine() {
        let Some(host) = host() else { return };
        let info = super::info(&host).expect("connect");
        println!("connected: {info:?}");
        let root = super::uri::uri(&host, &format!("{}/nyxs-live-test", info.home));
        let scope = "remote-live-test".to_string();
        crate::agent::set_scope_roots_for_tests(&scope, std::slice::from_ref(&root));
        let _ = super::procs::exec(
            &host,
            super::procs::Exec {
                command: Some(&format!("rm -rf '{}/nyxs-live-test'", info.home)),
                argv: None,
                cwd: None,
                env: None,
                timeout_ms: Some(10_000),
                run_id: None,
            },
        );

        let file = format!("{root}/src/main.ts");
        let out = agent_write_file(
            file.clone(),
            "const a = 1;\nconsole.log(a);\n".into(),
            Some(scope.clone()),
            None,
            None,
        )
        .unwrap()
        .output;
        assert!(out.contains("new file"), "{out}");
        let read = agent_read_file(file.clone(), None, None, Some(scope.clone())).unwrap();
        assert!(read.contains("     1\tconst a = 1;"), "{read}");
        let mtime = agent_file_mtime(file.clone()).expect("mtime");
        let edited = agent_edit_file(
            file.clone(),
            "const a = 1;".into(),
            "const a = 2;".into(),
            None,
            Some(scope.clone()),
            None,
            None,
            Some(mtime),
        )
        .unwrap()
        .output;
        assert!(edited.contains("1 replacement"), "{edited}");
        assert!(agent_path_exists(file.clone()));
        assert!(path_is_dir(format!("{root}/src")).unwrap());
        assert!(!path_is_dir(format!("{root}/missing")).unwrap());
        let listed = agent_list_dir(root.clone(), Some(scope.clone())).unwrap();
        assert_eq!(listed, vec!["src/".to_string()]);

        let globbed =
            agent_glob("**/*.ts".into(), root.clone(), None, Some(scope.clone())).unwrap();
        assert_eq!(globbed, vec![file.clone()]);
        let grepped = agent_grep(
            "a = 2".into(),
            root.clone(),
            None,
            Some("content".into()),
            None,
            None,
            None,
            None,
            Some(scope.clone()),
        )
        .unwrap();
        assert_eq!(grepped, format!("{file}:1:const a = 2;"));
        let files = agent_list_files(root.clone()).unwrap();
        assert_eq!(files, vec!["src/main.ts".to_string()]);

        let outside = agent_read_file(
            super::uri::uri(&host, "/etc/passwd"),
            None,
            None,
            Some(scope.clone()),
        );
        assert!(outside.unwrap_err().contains("Access denied"));

        let ran = tauri::async_runtime::block_on(agent_run(
            "cat src/main.ts && pwd".into(),
            Some(root.clone()),
            Some(20_000),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            Some(CommandOrigin::app()),
            None,
        ))
        .unwrap();
        let v = serde_json::to_value(&ran).unwrap();
        assert!(
            v["stdout"].as_str().unwrap().contains("const a = 2;"),
            "{v}"
        );
        assert!(
            v["stdout"].as_str().unwrap().contains("/nyxs-live-test"),
            "{v}"
        );
        let git = tauri::async_runtime::block_on(agent_git(
            vec!["--version".into()],
            Some(root.clone()),
            None,
        ))
        .unwrap();
        assert!(serde_json::to_value(&git).unwrap()["stdout"]
            .as_str()
            .unwrap()
            .starts_with("git version"));

        let piped = tauri::async_runtime::block_on(agent_run(
            "cat".into(),
            Some(root.clone()),
            Some(20_000),
            None,
            None,
            None,
            Some("{\"hook\":\"añø ✓\"}".into()),
            None,
            None,
            None,
            Some(CommandOrigin::app()),
            None,
        ))
        .unwrap();
        assert_eq!(
            serde_json::to_value(&piped).unwrap()["stdout"],
            "{\"hook\":\"añø ✓\"}"
        );

        let timed = tauri::async_runtime::block_on(agent_run(
            "sleep 5".into(),
            Some(root.clone()),
            Some(1_000),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            Some(CommandOrigin::app()),
            None,
        ))
        .unwrap();
        assert_eq!(
            serde_json::to_value(&timed).unwrap()["timed_out"],
            serde_json::json!(true)
        );

        // A new id each run: a deleted session's id is never taken again on that machine.
        let session = format!("s{}", std::process::id());
        let sessions = crate::agent::nyxs_list_sessions(root.clone()).unwrap();
        assert!(sessions.is_empty());
        crate::agent::nyxs_session_append(
            root.clone(),
            session.clone(),
            "{\"role\":\"user\"}".into(),
        )
        .unwrap();
        crate::agent::nyxs_session_write_meta(
            root.clone(),
            session.clone(),
            "{\"title\":\"hola\"}".into(),
            None,
        )
        .unwrap();
        let sessions =
            serde_json::to_value(crate::agent::nyxs_list_sessions(root.clone()).unwrap()).unwrap();
        assert_eq!(sessions[0]["id"], session);
        assert_eq!(sessions[0]["messageCount"], 1);
        let read = serde_json::to_value(
            crate::agent::nyxs_session_read(root.clone(), session.clone()).unwrap(),
        )
        .unwrap();
        assert_eq!(read["meta"], "{\"title\":\"hola\"}");
        crate::agent::nyxs_session_delete(root.clone(), session.clone()).unwrap();
    }

    #[test]
    #[ignore]
    fn a_remote_dev_server_opens_through_a_tunnel() {
        let Some(host) = host() else { return };
        let info = super::info(&host).expect("connect");
        let port = 47_000 + (std::process::id() % 1000) as u16;
        let mut child = super::procs::spawn(
            &host,
            super::procs::Spawn {
                command: Some(&format!("python3 -m http.server {port} --bind 127.0.0.1")),
                argv: None,
                cwd: Some(&info.home),
                env: None,
                stdin: false,
                interactive: false,
                keep: false,
            },
        )
        .unwrap();
        let mut out = child.stderr.take().unwrap();
        std::thread::spawn(move || {
            let mut sink = Vec::new();
            let _ = std::io::Read::read_to_end(&mut out, &mut sink);
        });
        let started = std::time::Instant::now();
        while !super::call(&host, "tcp", serde_json::json!({ "port": port }))
            .unwrap()
            .as_bool()
            .unwrap()
        {
            assert!(started.elapsed().as_secs() < 15, "server never listened");
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        let local = super::tunnel::forward(&host, port).unwrap();
        let body = reqwest::blocking::get(format!("http://127.0.0.1:{local}/"))
            .unwrap()
            .text()
            .unwrap();
        assert!(body.contains("Directory listing"), "{body}");
        child.handle().kill();
        assert!(
            child
                .wait_timeout(std::time::Duration::from_secs(10))
                .is_some(),
            "kill didn't end it"
        );
        super::tunnel::close(&host, port);
    }

    /// A dev server or an agent's turn through a dropped connection (a laptop closed, the Wi-Fi
    /// gone): it goes on running on the machine, Nyxs dials again by itself and the output
    /// resumes where it stopped, nothing lost or repeated. Needs a machine where the helper runs
    /// its daemon (Linux or macOS).
    #[test]
    #[ignore]
    fn a_kept_process_goes_on_through_a_dropped_connection() {
        let Some(host) = host() else { return };
        let info = super::info(&host).expect("connect");
        assert!(info.daemon, "the helper there has no daemon");
        let go = format!("/tmp/nyxs-go-{}", std::process::id());
        let mut child = super::procs::spawn(
            &host,
            super::procs::Spawn {
                command: Some(&format!(
                    "echo one; while [ ! -f {go} ]; do sleep 0.1; done; echo two; rm -f {go}"
                )),
                argv: None,
                cwd: Some(&info.home),
                env: None,
                stdin: false,
                interactive: false,
                keep: true,
            },
        )
        .unwrap();
        let printed = Arc::new(Mutex::new(String::new()));
        {
            let printed = printed.clone();
            let mut out = child.stdout.take().unwrap();
            std::thread::spawn(move || {
                let mut buf = [0u8; 1024];
                while let Ok(n) = std::io::Read::read(&mut out, &mut buf) {
                    if n == 0 {
                        break;
                    }
                    printed
                        .lock()
                        .unwrap()
                        .push_str(&String::from_utf8_lossy(&buf[..n]));
                }
            });
        }
        let wait = |what: &str, done: &dyn Fn() -> bool| {
            let until = Instant::now() + Duration::from_secs(60);
            while !done() {
                assert!(Instant::now() < until, "{what}");
                std::thread::sleep(Duration::from_millis(100));
            }
        };
        wait("no `one`", &|| printed.lock().unwrap().contains("one"));

        let lost = super::existing(&host).unwrap();
        lost.drop_link();
        wait("Nyxs never connected again", &|| {
            super::existing(&host).is_some_and(|c| !Arc::ptr_eq(&c, &lost))
        });
        assert!(
            child.handle().try_wait().is_none(),
            "it ended with the connection"
        );
        super::call(
            &host,
            "exec",
            serde_json::json!({ "command": format!("touch {go}") }),
        )
        .unwrap();
        assert_eq!(
            child.wait_timeout(Duration::from_secs(30)),
            Some(Some(0)),
            "it didn't end well"
        );
        wait("the output after the drop is missing", &|| {
            printed.lock().unwrap().contains("two")
        });
        assert_eq!(printed.lock().unwrap().matches("one").count(), 1);
    }

    /// The terminal's own commands, on the cloud computer: an SSH machine's goes by `ssh -tt`.
    #[test]
    #[ignore]
    fn a_terminal_on_the_cloud_computer() {
        use crate::pty;
        use tauri::ipc::{Channel, InvokeResponseBody};
        let Some(host) = host() else { return };
        if !super::is_cloud(&host) {
            return;
        }
        let home = super::fs::home(&host).expect("connect").uri();
        let shown = Arc::new(Mutex::new(String::new()));
        let channel = {
            let shown = shown.clone();
            Channel::new(move |body| {
                let text = match body {
                    InvokeResponseBody::Raw(b) => String::from_utf8_lossy(&b).into_owned(),
                    InvokeResponseBody::Json(j) => j,
                };
                shown.lock().unwrap().push_str(&text);
                Ok(())
            })
        };
        let term = pty::open(Some(home), 30, 100, channel).unwrap();
        let wait = |what: &str, done: &dyn Fn(&str) -> bool| {
            let until = Instant::now() + Duration::from_secs(30);
            while !done(&shown.lock().unwrap()) {
                let now = shown.lock().unwrap().clone();
                assert!(Instant::now() < until, "{what}: {now:?}");
                std::thread::sleep(Duration::from_millis(50));
            }
        };
        let type_in = |keys: &str| {
            for k in keys.chars() {
                pty::term_write(term.clone(), k.to_string()).unwrap();
            }
        };
        type_in("echo at-$(pwd)-$(stty size)\r");
        wait("no shell", &|s| s.contains("-30 100") && s.contains("at-/"));
        for cols in 101..=140 {
            pty::term_resize(term.clone(), 31, cols).unwrap();
        }
        type_in("echo now-$(stty size)\r");
        wait("the last size isn't the one it has", &|s| {
            s.contains("now-31 140")
        });
        assert_eq!(pty::term_busy(term.clone()), None);

        // Through a dropped connection, with the window changing size meanwhile.
        type_in("sleep 4; echo aw$((1))ay-$(stty size)\r");
        let until = Instant::now() + Duration::from_secs(10);
        while pty::term_busy(term.clone()).as_deref() != Some("sleep") {
            assert!(Instant::now() < until, "`sleep` isn't seen");
            std::thread::sleep(Duration::from_millis(50));
        }
        super::existing(&host).unwrap().drop_link();
        pty::term_resize(term.clone(), 20, 90).unwrap();
        wait("it didn't come back", &|s| s.contains("aw1ay-20 90"));

        type_in("exit 3\r");
        wait("no exit", &|s| s.contains(r#"{"exit":3}"#));
        assert!(pty::term_write(term, "x".into()).is_err());
    }

    /// Needs `typescript-language-server` on the machine's PATH.
    #[test]
    #[ignore]
    fn a_language_server_runs_on_the_remote_machine() {
        let Some(host) = host() else { return };
        let info = super::info(&host).expect("connect");
        let root = super::uri::uri(&host, &format!("{}/nyxs-lsp-test", info.home));
        let file = format!("{root}/a.ts");
        super::fs::write(
            &super::parse(&file).unwrap(),
            b"const n: number = 'x';
",
        )
        .unwrap();
        super::fs::write(
            &super::parse(&format!("{root}/tsconfig.json")).unwrap(),
            b"{}",
        )
        .unwrap();
        // Like a real project, it has `typescript` in its node_modules (linked to the global one).
        super::procs::exec(
            &host,
            super::procs::Exec {
                command: Some(
                    "g=~/.local/lib/node_modules; [ -d $g/typescript ] || g=$(npm root -g); mkdir -p node_modules && ln -sfn $g/typescript node_modules/typescript",
                ),
                argv: None,
                cwd: Some(&super::parse(&root).unwrap().path),
                env: None,
                timeout_ms: Some(30_000),
                run_id: None,
            },
        )
        .unwrap();
        let status =
            crate::lsp::lsp_ensure_server(root.clone(), "typescript".into()).expect("server");
        assert_eq!(status.state, "ready");
        crate::lsp::lsp_did_open(
            root.clone(),
            "typescript".into(),
            file.clone(),
            "typescript".into(),
            1,
            "const n: number = 'x';
"
            .into(),
            None,
        )
        .unwrap();
        let diags =
            crate::lsp::lsp_diagnostics_wait(root.clone(), "typescript".into(), 15_000, None)
                .unwrap();
        let list = diags
            .get(&file)
            .unwrap_or_else(|| panic!("no diagnostics for {file}: {:?}", diags.keys()));
        assert!(
            list.iter().any(|d| d.message.contains("not assignable")),
            "{:?}",
            list.iter().map(|d| &d.message).collect::<Vec<_>>()
        );
        let defs =
            crate::lsp::lsp_definition(root.clone(), "typescript".into(), file.clone(), 0, 6)
                .unwrap();
        assert!(defs.to_string().contains(&file), "{defs}");
        crate::lsp::lsp_dispose_workspace(root);
    }

    #[test]
    #[ignore]
    fn symlinks_the_watcher_and_html_pages_on_the_remote_machine() {
        let Some(host) = host() else { return };
        let info = super::info(&host).expect("connect");
        let dir = format!("{}/nyxs-live-links", info.home);
        let root = super::uri::uri(&host, &dir);
        let sh = |cmd: String| {
            super::procs::exec(
                &host,
                super::procs::Exec {
                    command: Some(&cmd),
                    argv: None,
                    cwd: None,
                    env: None,
                    timeout_ms: Some(10_000),
                    run_id: None,
                },
            )
            .expect("exec")
        };
        sh(format!(
            "rm -rf '{dir}' && mkdir -p '{dir}/site/css' '{dir}/node_modules' && \
             printf '<html><head></head><body>hola</body></html>' > '{dir}/site/index.html' && \
             printf 'body{{}}' > '{dir}/site/css/a.css' && ln -s /etc '{dir}/away' && \
             ln -s /etc/hostname '{dir}/site/leak' && ln -s '{dir}/missing' '{dir}/dangling'"
        ));
        let scope = "remote-live-links".to_string();
        crate::agent::set_scope_roots_for_tests(&scope, std::slice::from_ref(&root));

        // 1. A symlink out of the project is refused, as locally.
        let read = |p: &str| {
            crate::agent::agent_read_file(format!("{root}/{p}"), None, None, Some(scope.clone()))
        };
        assert!(read("site/index.html").unwrap().contains("hola"));
        assert!(read("away/passwd").unwrap_err().contains("symlink"));
        assert!(read("dangling").unwrap_err().contains("broken symlink"));
        let new_file = crate::agent::agent_write_file(
            format!("{root}/away/nyxs-escape.txt"),
            "x".into(),
            Some(scope.clone()),
            None,
            None,
        );
        assert!(new_file.unwrap_err().contains("Access denied"));

        // 2. The watcher answers within a moment (inotify), not on the 2 s poll, and not for
        //    an ignored folder.
        let conn = super::conn_for(&host).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let tx = std::sync::Mutex::new(tx);
        conn.on_watch(
            "live-w",
            std::sync::Arc::new(move || {
                let _ = tx.lock().unwrap().send(());
            }),
        );
        conn.call(
            "watch",
            serde_json::json!({ "watch": "live-w", "root": dir }),
            None,
        )
        .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(500));
        sh(format!("echo x > '{dir}/node_modules/dep.js'"));
        assert!(
            rx.recv_timeout(std::time::Duration::from_millis(900))
                .is_err(),
            "ignored folder"
        );
        let t0 = std::time::Instant::now();
        sh(format!("echo x > '{dir}/site/new.txt'"));
        rx.recv_timeout(std::time::Duration::from_secs(5))
            .expect("a change event");
        let took = t0.elapsed();
        println!("change seen after {took:?}");
        assert!(
            took < std::time::Duration::from_millis(1500),
            "{took:?}: polling, not inotify"
        );
        let _ = conn.call("unwatch", serde_json::json!({ "watch": "live-w" }), None);

        // 3. An HTML page of the project, served from the machine for the browser.
        let site = crate::agent::remote_real_path(&format!("{root}/site")).unwrap();
        let get = |p: &str| {
            crate::agent::serve_remote_preview_file(&site, p, &crate::agent::remote_real_path)
        };
        let (status, ct, body) = get("/");
        assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
        assert!(ct.starts_with("text/html"));
        let html = String::from_utf8(body).unwrap();
        assert!(
            html.contains("hola") && html.contains("nyxs-agent-reply"),
            "{html}"
        );
        assert_eq!(get("/css/a.css").2, b"body{}");
        assert_eq!(get("/leak").0, 403);
        assert_eq!(get("/missing.html").0, 404);
        sh(format!("rm -rf '{dir}'"));
    }

    #[test]
    #[ignore]
    fn worktrees_and_snapshots_on_the_remote_machine() {
        let Some(host) = host() else { return };
        let info = super::info(&host).expect("connect");
        let dir = format!("{}/nyxs-live-wt", info.home);
        let root = super::uri::uri(&host, &dir);
        crate::agent::set_scope_roots_for_tests("remote-live-wt", std::slice::from_ref(&root));
        let sh = |cmd: String| {
            let r = super::procs::exec(
                &host,
                super::procs::Exec {
                    command: Some(&cmd),
                    argv: None,
                    cwd: None,
                    env: None,
                    timeout_ms: Some(30_000),
                    run_id: None,
                },
            )
            .expect("exec");
            assert_eq!(r.code, Some(0), "{cmd}: {}", r.stderr);
            r.stdout
        };
        let read = |uri: &str| String::from_utf8(crate::agent::vfs::read(uri).unwrap()).unwrap();
        let g = "git -c user.name=T -c user.email=t@t -c commit.gpgsign=false";
        sh(format!(
            "rm -rf '{dir}' ~/.nyxs/worktree && mkdir -p '{dir}' && cd '{dir}' && git init -q -b main && \
             printf 'line 1\\n' > a.txt && printf '.env\\n' > .gitignore && printf '.env\\n' > .worktreeinclude && \
             printf 'TOKEN=1\\n' > .env && git add -A && {g} commit -q -m init"
        ));

        // The session's worktree, on the machine, with the listed local file.
        assert!(crate::worktree::worktree_supported(root.clone()));
        let wt = crate::worktree::session_worktree_create(
            root.clone(),
            "session-live".into(),
            "Nyxs/live".into(),
            None,
            None,
        )
        .unwrap();
        assert!(
            wt.starts_with(&super::uri::uri(
                &host,
                &format!("{}/.nyxs/worktree/", info.home)
            )),
            "{wt}"
        );
        assert_eq!(read(&format!("{wt}/a.txt")), "line 1\n");
        assert_eq!(read(&format!("{wt}/.env")), "TOKEN=1\n");
        let wt_dir = super::parse(&wt).unwrap().path;
        assert_eq!(
            sh(format!("git -C '{wt_dir}' rev-parse --abbrev-ref HEAD")).trim(),
            "Nyxs/live"
        );
        // Reopened: the same one.
        assert_eq!(
            crate::worktree::session_worktree_create(
                root.clone(),
                "session-live".into(),
                "Nyxs/live".into(),
                None,
                None
            )
            .unwrap(),
            wt
        );
        crate::worktree::session_worktree_remove(root.clone(), wt.clone(), Some(true)).unwrap();
        assert!(!crate::agent::vfs::exists(&wt));

        // A sub-agent's worktree starts from the uncommitted work and its patch comes back.
        sh(format!(
            "cd '{dir}' && printf 'line 1\\nuncommitted\\n' > a.txt && printf 'new\\n' > new.md"
        ));
        let sub = crate::worktree::worktree_create(
            root.clone(),
            "sub-live".into(),
            None,
            Some("Nyxs".into()),
        )
        .unwrap();
        assert_eq!(read(&format!("{sub}/a.txt")), "line 1\nuncommitted\n");
        assert_eq!(read(&format!("{sub}/new.md")), "new\n");
        crate::agent::vfs::write(&format!("{sub}/agent.md"), b"from the agent\n").unwrap();
        let patch =
            crate::worktree::worktree_export_patch(root.clone(), "sub-live".into(), None).unwrap();
        assert!(
            patch.contains("agent.md") && !patch.contains("a.txt"),
            "{patch}"
        );
        crate::worktree::worktree_check_patch(root.clone(), patch.clone()).unwrap();
        crate::worktree::worktree_apply_patch(root.clone(), patch).unwrap();
        assert_eq!(read(&format!("{root}/agent.md")), "from the agent\n");
        // A conflict leaves the project as it was and keeps the patch on the machine.
        crate::agent::vfs::write(&format!("{sub}/a.txt"), b"from the agent\n").unwrap();
        let clash =
            crate::worktree::worktree_export_patch(root.clone(), "sub-live".into(), None).unwrap();
        sh(format!("cd '{dir}' && printf 'from the user\\n' > a.txt"));
        let err = crate::worktree::worktree_apply_patch(root.clone(), clash).unwrap_err();
        assert!(
            err.contains(&format!("saved at {}", super::uri::prefix(&host))),
            "{err}"
        );
        assert_eq!(read(&format!("{root}/a.txt")), "from the user\n");
        crate::worktree::worktree_remove(
            root.clone(),
            "sub-live".into(),
            Some(true),
            None,
            Some("Nyxs".into()),
        )
        .unwrap();
        assert!(!crate::agent::vfs::exists(&sub));

        // Shadow snapshots: what a command changed, read back and put back.
        let snap = |ws: &str| {
            tauri::async_runtime::block_on(crate::agent::agent_shadow_snapshot(ws.into())).unwrap()
        };
        let before = snap(&root);
        sh(format!(
            "cd '{dir}' && printf 'by a script\\n' > a.txt && printf 'x\\n' > made.txt"
        ));
        let after = snap(&root);
        assert_ne!(before, after);
        let mut changed = tauri::async_runtime::block_on(crate::agent::agent_shadow_changed(
            root.clone(),
            before.clone(),
            after.clone(),
        ))
        .unwrap();
        changed.sort();
        assert_eq!(changed, vec!["a.txt".to_string(), "made.txt".to_string()]);
        let files = serde_json::json!([
            { "tree": before, "file": "a.txt" },
            { "tree": before, "file": "made.txt" },
        ]);
        let compared = tauri::async_runtime::block_on(crate::agent::agent_shadow_compare(
            root.clone(),
            serde_json::from_value(files).unwrap(),
        ))
        .unwrap();
        assert_eq!(
            serde_json::to_value(compared).unwrap(),
            serde_json::json!([
                { "kind": "differs", "added": 1, "removed": 1 },
                { "kind": "differs", "added": 0, "removed": 1 },
            ])
        );
        let restored = tauri::async_runtime::block_on(crate::agent::agent_shadow_restore(
            root.clone(),
            before,
            changed,
        ))
        .unwrap();
        assert_eq!(restored, 2);
        assert_eq!(read(&format!("{root}/a.txt")), "from the user\n");
        assert!(!crate::agent::vfs::exists(&format!("{root}/made.txt")));
        sh(format!("rm -rf '{dir}'"));
    }

    /// `NYXS_REMOTE_PASSWORD_HOST`: a host in the ssh_config that only takes a password,
    /// `NYXS_REMOTE_PASSWORD`: that password.
    #[test]
    #[ignore]
    fn a_machine_that_takes_only_a_password() {
        let (Ok(host), Ok(password)) = (
            std::env::var("NYXS_REMOTE_PASSWORD_HOST"),
            std::env::var("NYXS_REMOTE_PASSWORD"),
        ) else {
            return;
        };
        let asked = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = asked.clone();
        super::askpass::set_responder(Some(Box::new(move |r| {
            log.lock()
                .unwrap()
                .push((r.prompt.clone(), r.kind, r.retry));
            // Wrong the first time: ssh asks again and the dialog says so.
            let value = if r.retry {
                password.clone()
            } else {
                "not-it".to_string()
            };
            Some(super::askpass::Answer {
                value,
                remember: false,
            })
        })));
        let info = super::info(&host);
        super::askpass::set_responder(None);
        let info = info.expect("connect with a password");
        println!("connected: {info:?}, asked: {:?}", asked.lock().unwrap());
        let asked = asked.lock().unwrap();
        assert!(asked[0].0.to_lowercase().contains("password"), "{asked:?}");
        assert_eq!(asked[0].1, "password");
        assert!(
            asked.iter().any(|a| a.2),
            "the wrong answer was asked again: {asked:?}"
        );
        // One question per answer: the connection's other ssh runs (probe, copy, serve) used
        // the answer kept in memory.
        assert!(asked.len() <= 3, "{asked:?}");
    }

    /// Needs a host of its own whose key isn't known: `NYXS_REMOTE_UNKNOWN_HOST`, in the same
    /// `ssh_config`, with an empty `UserKnownHostsFile`.
    #[test]
    #[ignore]
    fn a_machine_never_seen_is_trusted_only_when_the_user_says_so() {
        let Ok(host) = std::env::var("NYXS_REMOTE_UNKNOWN_HOST") else {
            return;
        };
        type Dialed = Result<(), super::RemoteError>;
        let connect = |answer: &'static str, dial: &dyn Fn() -> Dialed| {
            let asked = Arc::new(Mutex::new(Vec::new()));
            let log = asked.clone();
            super::askpass::set_responder(Some(Box::new(move |r| {
                log.lock().unwrap().push((r.prompt.clone(), r.kind));
                Some(super::askpass::Answer {
                    value: answer.into(),
                    remember: false,
                })
            })));
            let info = dial();
            super::askpass::set_responder(None);
            let asked = asked.lock().unwrap().clone();
            println!("{answer}: {info:?}, asked: {asked:?}");
            (info, asked)
        };
        let (refused, asked) = connect("no", &|| super::info(&host).map(|_| ()));
        let why = refused.expect_err("connected without trust").message;
        assert!(why.contains("wasn't trusted"), "{why}");
        assert_eq!(asked[0].1, "hostKey");
        assert!(asked[0].0.contains("SHA256:"), "{asked:?}");
        // What the user's "Retry" does: a plain call gets the same error for a moment.
        let (trusted, asked) = connect("yes", &|| super::reconnect(&host).map(|_| ()));
        trusted.expect("connect once trusted");
        // Trusted once, its other ssh runs don't ask again.
        assert_eq!(asked.len(), 1, "{asked:?}");
    }

    #[test]
    #[ignore]
    fn the_folder_picker_makes_new_folders() {
        let Some(host) = host() else { return };
        let info = super::info(&host).expect("connect");
        let home = super::uri::uri(&host, &info.home);
        let _ = super::fs::remove(&super::parse(&format!("{home}/nyxs-made")).unwrap(), true);
        let run = |name: &str| {
            tauri::async_runtime::block_on(super::commands::remote_create_folder(
                home.clone(),
                name.into(),
            ))
        };
        assert_eq!(run("nyxs-made").unwrap(), format!("{home}/nyxs-made"));
        assert!(run("nyxs-made").unwrap_err().contains("already exists"));
        assert!(run("../x").unwrap_err().contains("valid"));
        assert!(run("..").is_err());
        let folders =
            tauri::async_runtime::block_on(super::commands::remote_list_folders(home.clone()))
                .unwrap();
        assert!(folders.contains(&"nyxs-made".to_string()));
        super::fs::remove(&super::parse(&format!("{home}/nyxs-made")).unwrap(), true).unwrap();
    }
}
