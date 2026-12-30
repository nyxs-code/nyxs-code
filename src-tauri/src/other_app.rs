//! What Nyxs Code and Nyxs Video say to each other: "open this", "are you working?" and "close, an
//! update is about to install". They are two processes and share nothing else.
//!
//! Each app listens on a port of 127.0.0.1 and writes it, with a token only this user can read, in
//! `~/.nyxs/run/<app>-<install>.json`. The file is named after the executable, so a development
//! build finds the development build of the other app and never the installed one. That also makes
//! it work where the single instance doesn't apply (development, a test run).

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::app_kind::{self, AppKind};

/// The page is told to take what it was asked to open (`app_take_open`).
const OPEN_EVENT: &str = "app-open-request";
/// The page saves and closes: the other app is about to install an update.
const QUIT_EVENT: &str = "app:quit-for-update";

/// How long the page has to close by itself before Rust does, by the normal exit.
const PAGE_CLOSES: Duration = Duration::from_secs(10);
/// How long the app that updates waits for the other one's process to end.
const QUIT_WAIT: Duration = Duration::from_secs(30);
/// How long an app just started may take until it listens.
const START_WAIT: Duration = Duration::from_secs(20);
/// Asking takes a moment on this computer: a longer wait means nobody is there. Windows retries a
/// refused connection for two seconds otherwise.
const CONNECT_WAIT: Duration = Duration::from_millis(500);
const ANSWER_WAIT: Duration = Duration::from_secs(3);
/// What a starting app was asked to open is of no use after this.
const OPEN_KEEP: Duration = Duration::from_secs(120);
/// An update that takes longer than this to install isn't coming back.
const REOPEN_KEEP: Duration = Duration::from_secs(15 * 60);
const MAX_MESSAGE: u64 = 64 * 1024;

/// What one app asks the other to open: a folder, a file to edit or a video of that folder.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slug: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "ask", rename_all = "camelCase")]
enum Ask {
    State,
    Open { request: Option<OpenRequest> },
    Quit,
}

#[derive(Serialize, Deserialize)]
struct Message {
    token: String,
    #[serde(flatten)]
    ask: Ask,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
struct Answer {
    working: bool,
}

/// Where a running app is found.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
struct Peer {
    pid: u32,
    port: u16,
    token: String,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct OtherAppState {
    running: bool,
    working: bool,
    /// Runs without a window (`Nyxs -p`) an update would cut: the installer can't replace a program
    /// in use, so on Windows they are ended first (`update_prep`).
    runs: usize,
}

/// Whether this app has an agent or an export running, as its page says.
static WORKING: AtomicBool = AtomicBool::new(false);
/// How this app is found, once it listens.
static OWN: OnceLock<Peer> = OnceLock::new();
/// What the page hasn't taken yet.
static PENDING: Mutex<Option<OpenRequest>> = Mutex::new(None);
/// The process this app last started for the other one, and when.
static LAUNCHED: Mutex<Option<(u32, Instant)>> = Mutex::new(None);

// ── The files ────────────────────────────────────────────────────────────────

/// The program this process is, and what starts it again: an AppImage runs from a mount that has
/// another path each time and is gone once it quits, so the image itself.
fn program() -> Result<PathBuf, String> {
    #[cfg(target_os = "linux")]
    if let Some(image) = std::env::var_os("APPIMAGE").filter(|p| !p.is_empty()) {
        return Ok(PathBuf::from(image));
    }
    std::env::current_exe().map_err(|e| format!("couldn't find the program: {e}"))
}

/// Tells one install from another by its program's path.
fn install_id(program: &Path) -> String {
    use sha2::{Digest, Sha256};
    let path = program.to_string_lossy();
    let path = if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.into_owned()
    };
    Sha256::digest(path.as_bytes())[..6]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The files the two apps of one install leave each other.
struct Files {
    dir: PathBuf,
    install: String,
}

impl Files {
    fn of_this_install() -> Result<Self, String> {
        let home = app_kind::shared_home().ok_or("Couldn't find the home folder")?;
        Ok(Files {
            dir: home.join("run"),
            install: install_id(&program()?),
        })
    }

    /// Where a running app is found.
    fn peer(&self, kind: AppKind) -> PathBuf {
        self.dir
            .join(format!("{}-{}.json", kind.key(), self.install))
    }

    /// What an app that isn't running yet has to open when it starts.
    fn open(&self, kind: AppKind) -> PathBuf {
        self.dir
            .join(format!("{}-{}.open.json", kind.key(), self.install))
    }

    /// Left while an update installs: this app was open and has to come back.
    fn reopen(&self, kind: AppKind) -> PathBuf {
        self.dir
            .join(format!("{}-{}.reopen", kind.key(), self.install))
    }

    /// How the files of the runs without a window start, one each.
    fn run_prefix(&self) -> String {
        format!("headless-{}-", self.install)
    }

    fn hold_run(&self, pid: u32) -> Option<crate::agent::FileLock> {
        let path = self.dir.join(format!("{}{pid}.lock", self.run_prefix()));
        crate::agent::FileLock::acquire(&path, Duration::ZERO)
    }

    /// How many are going on: the system lets go of a file's lock when its process ends, also one
    /// that was killed. The files of those that ended go.
    fn runs(&self) -> usize {
        let prefix = self.run_prefix();
        let Ok(entries) = std::fs::read_dir(&self.dir) else {
            return 0;
        };
        entries
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with(&prefix))
            .filter(|e| {
                let ended = crate::agent::FileLock::acquire(&e.path(), Duration::ZERO).is_some();
                if ended {
                    let _ = std::fs::remove_file(e.path());
                }
                !ended
            })
            .count()
    }

    fn read_peer(&self, kind: AppKind) -> Option<Peer> {
        serde_json::from_slice(&std::fs::read(self.peer(kind)).ok()?).ok()
    }

    fn save(&self, path: &Path, value: &impl Serialize) -> Result<(), String> {
        let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
        crate::agent::write_private(path, &bytes)
    }
}

/// Reads a file and removes it: what it says is for one time. None when it's older than `keep`.
fn take_file(path: &Path, keep: Duration) -> Option<Vec<u8>> {
    let written = std::fs::metadata(path).and_then(|m| m.modified()).ok()?;
    let bytes = std::fs::read(path).ok();
    let _ = std::fs::remove_file(path);
    // A date ahead of the clock is one written now, as the clock went back.
    let age = SystemTime::now()
        .duration_since(written)
        .unwrap_or_default();
    bytes.filter(|_| age <= keep)
}

// ── Listening ────────────────────────────────────────────────────────────────

/// Starts answering the other app. Called from `setup`, once this is the running copy.
pub fn listen(app: &AppHandle) {
    if let Err(e) = start_listening(app) {
        log::warn!("the other app won't find this one: {e}");
    }
}

fn start_listening(app: &AppHandle) -> Result<(), String> {
    let files = Files::of_this_install()?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|e| e.to_string())?;
    let own = Peer {
        pid: std::process::id(),
        port: listener.local_addr().map_err(|e| e.to_string())?.port(),
        token: crate::agent::new_token(),
    };
    files.save(&files.peer(app_kind::current()), &own)?;
    // This one is here: it doesn't have to be brought back.
    let _ = std::fs::remove_file(files.reopen(app_kind::current()));
    let token = own.token.clone();
    let _ = OWN.set(own);
    let app = app.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            // One at a time would let a silent connection hold the rest.
            let (app, token) = (app.clone(), token.clone());
            std::thread::spawn(move || {
                let _ = answer(stream, &token, |ask| do_what_it_asks(&app, ask));
            });
        }
    });
    Ok(())
}

/// Reads one message and answers it; a wrong token gets nothing.
fn answer(
    mut stream: TcpStream,
    token: &str,
    act: impl FnOnce(Ask) -> Answer,
) -> std::io::Result<()> {
    stream.set_read_timeout(Some(ANSWER_WAIT))?;
    let mut line = String::new();
    BufReader::new((&stream).take(MAX_MESSAGE)).read_line(&mut line)?;
    let Ok(message) = serde_json::from_str::<Message>(&line) else {
        return Ok(());
    };
    if !crate::agent::same_token(&message.token, token) {
        return Ok(());
    }
    let reply = serde_json::to_string(&act(message.ask)).map_err(std::io::Error::other)?;
    stream.write_all(format!("{reply}\n").as_bytes())?;
    stream.flush()
}

fn do_what_it_asks(app: &AppHandle, ask: Ask) -> Answer {
    let working = WORKING.load(Ordering::SeqCst);
    match ask {
        Ask::State => {}
        Ask::Open { request } => {
            if let Some(request) = request {
                *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some(request);
            }
            // Behind the answer: showing the window waits for the main thread, which may be busy.
            let app = app.clone();
            std::thread::spawn(move || come_forward(&app));
        }
        Ask::Quit => {
            log::info!("the other app is installing an update: closing");
            let _ = app.emit_to(crate::MAIN_LABEL, QUIT_EVENT, ());
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(PAGE_CLOSES);
                log::warn!("the page didn't close in {PAGE_CLOSES:?}; exiting");
                crate::exit_after_main_closed(&app);
            });
        }
    }
    Answer { working }
}

/// Brings the window to the front and has the page take what it was asked to open.
fn come_forward(app: &AppHandle) {
    crate::tray::show_main(app);
    let _ = app.emit_to(crate::MAIN_LABEL, OPEN_EVENT, ());
}

/// This app was started again while it runs (`single_instance`).
pub fn started_again(app: &AppHandle) {
    come_forward(app);
}

/// This app is closing: it can't be found any more.
pub fn stop_listening() {
    let (Some(own), Ok(files)) = (OWN.get(), Files::of_this_install()) else {
        return;
    };
    // Another copy may have started since and written its own (development).
    if files.read_peer(app_kind::current()).as_ref() == Some(own) {
        let _ = std::fs::remove_file(files.peer(app_kind::current()));
    }
}

// ── Asking ───────────────────────────────────────────────────────────────────

fn ask(peer: &Peer, ask: Ask) -> Result<Answer, String> {
    let to = SocketAddr::from((Ipv4Addr::LOCALHOST, peer.port));
    let mut stream = TcpStream::connect_timeout(&to, CONNECT_WAIT).map_err(|e| e.to_string())?;
    stream
        .set_read_timeout(Some(ANSWER_WAIT))
        .map_err(|e| e.to_string())?;
    let message = Message {
        token: peer.token.clone(),
        ask,
    };
    let line = serde_json::to_string(&message).map_err(|e| e.to_string())?;
    stream
        .write_all(format!("{line}\n").as_bytes())
        .map_err(|e| e.to_string())?;
    let mut reply = String::new();
    BufReader::new(stream.take(MAX_MESSAGE))
        .read_line(&mut reply)
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&reply).map_err(|e| format!("it didn't answer: {e}"))
}

/// The other app and what it says it's doing, when it's running. A file left by one that was ended
/// names a port nobody answers at, or that a stranger has, who doesn't know what to answer.
fn running() -> Option<(Peer, Answer)> {
    let peer = Files::of_this_install()
        .ok()?
        .read_peer(app_kind::current().other())?;
    let answer = ask(&peer, Ask::State).ok()?;
    Some((peer, answer))
}

/// Whether the other app is running.
pub fn is_running() -> bool {
    running().is_some()
}

/// Waits until the process `pid` ends. False when `wait` went by first.
fn wait_for_end(pid: u32, wait: Duration) -> bool {
    let until = Instant::now() + wait;
    while is_alive(pid) {
        if Instant::now() >= until {
            return false;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    true
}

#[cfg(windows)]
fn is_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    };
    unsafe {
        let process = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if process.is_null() {
            return false;
        }
        let state = WaitForSingleObject(process, 0);
        CloseHandle(process);
        state == WAIT_TIMEOUT
    }
}

#[cfg(not(windows))]
fn is_alive(pid: u32) -> bool {
    // SAFETY: signal 0 only asks whether the process exists.
    unsafe { libc::kill(pid as i32, 0) == 0 }
}

/// Lets the other app put its window in front: Windows only allows it to the app in use, which is
/// this one, and to whom it names.
fn let_it_come_forward(pid: u32) {
    #[cfg(windows)]
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(pid);
    }
    #[cfg(not(windows))]
    let _ = pid;
}

// ── Starting it ──────────────────────────────────────────────────────────────

/// Starts the other app as if the user had opened it: it isn't a child that ends with this one.
/// Returns the process started.
fn launch(kind: AppKind) -> Result<u32, String> {
    let program = program()?;
    let mut cmd = command_for(&program, kind);
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    // This app's own in a test run: the other one has a browser profile of its own.
    if crate::test_data_dir::active() {
        cmd.env_remove(crate::test_data_dir::WEBVIEW_ENV);
    }
    let pid = spawn_apart(&mut cmd).map_err(|e| format!("Couldn't open {}: {e}", kind.name()))?;
    log::info!("{} started", kind.name());
    Ok(pid)
}

fn command_for(program: &Path, kind: AppKind) -> std::process::Command {
    // As Tauri relaunches the app: LaunchServices then owns the process, with its own session. `-n`
    // because it's the same bundle, which is already open. It passes no environment on, which a test
    // run needs.
    #[cfg(target_os = "macos")]
    if !crate::test_data_dir::active() {
        if let Some(bundle) = program
            .ancestors()
            .find(|p| p.extension().is_some_and(|e| e == "app"))
        {
            let mut cmd = std::process::Command::new("/usr/bin/open");
            cmd.arg("-n").arg(bundle);
            if !kind.args().is_empty() {
                cmd.arg("--args").args(kind.args());
            }
            return cmd;
        }
    }
    let mut cmd = std::process::Command::new(program);
    cmd.args(kind.args());
    cmd
}

/// Out of any job this process is in: Nyxs started from an agent's shell is inside that agent's,
/// which ends all it holds. A job that lets nobody out refuses the start, so it's tried without.
/// Not in a process group of its own, which turns Ctrl+C off in every terminal opened in it.
#[cfg(windows)]
fn spawn_apart(cmd: &mut std::process::Command) -> std::io::Result<u32> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::{CREATE_BREAKAWAY_FROM_JOB, DETACHED_PROCESS};
    cmd.creation_flags(DETACHED_PROCESS | CREATE_BREAKAWAY_FROM_JOB);
    if let Ok(child) = cmd.spawn() {
        return Ok(child.id());
    }
    cmd.creation_flags(DETACHED_PROCESS);
    cmd.spawn().map(|child| child.id())
}

#[cfg(not(windows))]
fn spawn_apart(cmd: &mut std::process::Command) -> std::io::Result<u32> {
    use std::os::unix::process::CommandExt;
    // A group of its own: a Ctrl+C in the terminal this app was started from isn't for it.
    let mut child = cmd.process_group(0).spawn()?;
    let pid = child.id();
    // Waited for, or it would stay as a zombie that still looks alive when it closes.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(pid)
}

fn open(request: Option<OpenRequest>) -> Result<(), String> {
    let kind = app_kind::current().other();
    let files = Files::of_this_install()?;
    let to_running = |request: &Option<OpenRequest>| {
        files.read_peer(kind).is_some_and(|peer| {
            let_it_come_forward(peer.pid);
            let request = request.clone();
            ask(&peer, Ask::Open { request }).is_ok()
        })
    };
    if to_running(&request) {
        return Ok(());
    }
    // One start at a time: a second press while it starts waits for that one.
    let mut launched = LAUNCHED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((pid, at)) = *launched {
        while at.elapsed() < START_WAIT && is_alive(pid) {
            if to_running(&request) {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    let waiting = files.open(kind);
    match &request {
        Some(request) => files.save(&waiting, request)?,
        None => {
            let _ = std::fs::remove_file(&waiting);
        }
    }
    let pid = launch(kind).inspect_err(|_| {
        let _ = std::fs::remove_file(&waiting);
    })?;
    *launched = Some((pid, Instant::now()));
    Ok(())
}

/// Opens the other app, or brings its window to the front, with something to open in it.
#[tauri::command(async)]
pub fn open_other_app(request: Option<OpenRequest>) -> Result<(), String> {
    open(request)
}

/// What this app was asked to open, once: a second call gets None.
#[tauri::command(async)]
pub fn app_take_open() -> Option<OpenRequest> {
    let asked = PENDING.lock().unwrap_or_else(|e| e.into_inner()).take();
    asked.or_else(|| {
        // Asked before this app was running.
        let files = Files::of_this_install().ok()?;
        let bytes = take_file(&files.open(app_kind::current()), OPEN_KEEP)?;
        serde_json::from_slice(&bytes).ok()
    })
}

/// The page has an agent or an export running (`true`), or nothing any more.
#[tauri::command]
pub fn app_working_set(on: bool) {
    WORKING.store(on, Ordering::SeqCst);
}

#[tauri::command(async)]
pub fn other_app_state() -> OtherAppState {
    let answer = running().map(|(_, answer)| answer);
    OtherAppState {
        running: answer.is_some(),
        working: answer.is_some_and(|a| a.working),
        runs: runs_an_update_cuts(),
    }
}

/// Held while this run without a window lasts, however it ends.
static OWN_RUN: OnceLock<crate::agent::FileLock> = OnceLock::new();

/// This process is a run without a window: an update asks before it cuts it.
pub fn note_headless_run() {
    match Files::of_this_install() {
        Ok(files) => {
            if let Some(lock) = files.hold_run(std::process::id()) {
                let _ = OWN_RUN.set(lock);
            }
        }
        Err(e) => log::warn!("an update won't know of this run: {e}"),
    }
}

fn runs_an_update_cuts() -> usize {
    if !cfg!(windows) {
        return 0;
    }
    Files::of_this_install().map_or(0, |files| files.runs())
}

/// Asks the other app to close, before an update installs, and waits for its process to end. True
/// when it isn't running any more (or wasn't). It opens again once the update is in
/// (`reopen_after_update`).
#[tauri::command(async)]
pub fn other_app_quit() -> bool {
    let Some((peer, _)) = running() else {
        return true;
    };
    let Ok(files) = Files::of_this_install() else {
        return false;
    };
    let mark = files.reopen(app_kind::current().other());
    if let Err(e) = crate::agent::write_private(&mark, b"") {
        log::warn!("update: the other app won't open again by itself: {e}");
    }
    let closed = ask(&peer, Ask::Quit).is_ok() && wait_for_end(peer.pid, QUIT_WAIT);
    if !closed {
        log::warn!("update: the other app is still open");
        let _ = std::fs::remove_file(&mark);
    }
    closed
}

/// Opens the other app again when an update closed it: the installer only brings back the one that
/// ran it. Also when the update failed after closing it.
pub fn reopen_after_update() {
    let kind = app_kind::current().other();
    let Ok(files) = Files::of_this_install() else {
        return;
    };
    if take_file(&files.reopen(kind), REOPEN_KEEP).is_none() || is_running() {
        return;
    }
    if let Err(e) = launch(kind) {
        log::error!("update: {e}");
    }
}

/// `tauri dev` ends Nyxs Code to build it again, and the build fails while Nyxs Video, the same
/// program, is still running: in development Nyxs Video closes when Nyxs Code is ended like that.
/// One that closes by itself removes its file first, and this leaves Nyxs Video open.
#[cfg(debug_assertions)]
pub fn close_when_rebuilt(app: &AppHandle) {
    if !app_kind::is_video() || crate::test_data_dir::active() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let Ok(files) = Files::of_this_install() else {
            return;
        };
        let mut seen = None;
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let Some(code) = files.read_peer(AppKind::Code) else {
                seen = None;
                continue;
            };
            if is_alive(code.pid) {
                seen = Some(code.pid);
            } else if seen == Some(code.pid) {
                log::info!("Nyxs Code was ended to be built again: closing");
                return crate::exit_after_main_closed(&app);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);

    impl Temp {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("nyxs-other-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Temp(dir)
        }

        fn files(&self, program: &str) -> Files {
            Files {
                dir: self.0.join("run"),
                install: install_id(Path::new(program)),
            }
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// An app that answers every message with `working` and passes on what it was asked.
    fn listening(working: bool) -> (Peer, std::sync::mpsc::Receiver<Ask>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let peer = Peer {
            pid: std::process::id(),
            port: listener.local_addr().unwrap().port(),
            token: "t0k3n".into(),
        };
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let tx = tx.clone();
                std::thread::spawn(move || {
                    let _ = answer(stream, "t0k3n", |ask| {
                        let _ = tx.send(ask);
                        Answer { working }
                    });
                });
            }
        });
        (peer, rx)
    }

    #[test]
    fn counts_the_runs_without_a_window_that_go_on_and_forgets_those_that_ended() {
        let temp = Temp::new("runs");
        let files = temp.files("C:/Nyxs/Nyxs.exe");
        assert_eq!(files.runs(), 0);
        let first = files.hold_run(11).unwrap();
        let _second = files.hold_run(22).unwrap();
        // Another install's aren't this one's to cut.
        let _other = temp.files("C:/dev/app.exe").hold_run(33).unwrap();
        assert_eq!(files.runs(), 2);
        drop(first);
        assert_eq!(files.runs(), 1);
        assert_eq!(std::fs::read_dir(&files.dir).unwrap().count(), 2);
    }

    #[test]
    fn what_one_app_asks_reaches_the_other_and_is_answered() {
        let (peer, asked) = listening(true);
        assert_eq!(ask(&peer, Ask::State), Ok(Answer { working: true }));
        assert_eq!(asked.recv().unwrap(), Ask::State);
        let request = OpenRequest {
            workspace: Some("C:/w|x".into()),
            file: Some("C:/clips/a \"b\".mp4".into()),
            slug: None,
        };
        let open = || Ask::Open {
            request: Some(request.clone()),
        };
        assert!(ask(&peer, open()).is_ok());
        assert_eq!(asked.recv().unwrap(), open());
        assert!(ask(&peer, Ask::Quit).is_ok());
        assert_eq!(asked.recv().unwrap(), Ask::Quit);
    }

    #[test]
    fn a_wrong_token_does_nothing() {
        let (mut peer, asked) = listening(false);
        peer.token = "other".into();
        assert!(ask(&peer, Ask::Quit).is_err());
        assert!(asked.try_recv().is_err());
    }

    #[test]
    fn a_file_left_by_an_app_that_was_ended_says_nobody_is_there() {
        // Bound and never answering: the port went to a program that isn't Nyxs.
        let stranger = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = stranger.local_addr().unwrap().port();
        std::thread::spawn(move || drop(stranger.accept()));
        let peer = Peer {
            pid: 1,
            port,
            token: "t".into(),
        };
        assert!(ask(&peer, Ask::State).is_err());
    }

    #[test]
    fn each_install_has_files_of_its_own() {
        let t = Temp::new("installs");
        let (installed, dev) = (t.files("C:/Nyxs/Nyxs.exe"), t.files("C:/dev/app.exe"));
        let peer = Peer {
            pid: 7,
            port: 8,
            token: "x".into(),
        };
        installed
            .save(&installed.peer(AppKind::Video), &peer)
            .unwrap();
        assert_eq!(installed.read_peer(AppKind::Video), Some(peer));
        assert_eq!(installed.read_peer(AppKind::Code), None);
        assert_eq!(dev.read_peer(AppKind::Video), None);
        if cfg!(windows) {
            let same = t.files("c:/nyxs/nyxs.exe");
            assert!(same.read_peer(AppKind::Video).is_some());
        }
    }

    #[test]
    fn what_was_left_for_a_starting_app_is_taken_once_and_not_too_late() {
        let t = Temp::new("open");
        let files = t.files("app");
        let path = files.open(AppKind::Video);
        let request = OpenRequest {
            slug: Some("intro".into()),
            ..Default::default()
        };
        files.save(&path, &request).unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            r#"{"slug":"intro"}"#
        );
        let taken = take_file(&path, OPEN_KEEP).unwrap();
        assert_eq!(
            serde_json::from_slice::<OpenRequest>(&taken).unwrap(),
            request
        );
        assert!(take_file(&path, OPEN_KEEP).is_none());

        files.save(&path, &request).unwrap();
        let old = SystemTime::now() - OPEN_KEEP - Duration::from_secs(5);
        std::fs::File::options()
            .write(true)
            .open(&path)
            .and_then(|f| f.set_modified(old))
            .unwrap();
        assert!(take_file(&path, OPEN_KEEP).is_none());
        assert!(!path.exists());
    }

    #[test]
    fn a_process_is_waited_for_until_it_ends() {
        assert!(is_alive(std::process::id()));
        assert!(!wait_for_end(
            std::process::id(),
            Duration::from_millis(150)
        ));
        let mut cmd = std::process::Command::new(if cfg!(windows) { "cmd" } else { "true" });
        if cfg!(windows) {
            cmd.args(["/c", "exit"]);
        }
        crate::agent::hide_console(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let pid = child.id();
        child.wait().unwrap();
        assert!(wait_for_end(pid, Duration::from_secs(10)));
    }

    #[test]
    fn nyxs_video_is_the_same_program_with_its_argument() {
        // Outside a bundle, on every system.
        let program = Path::new("/opt/nyxs/app");
        let video = command_for(program, AppKind::Video);
        assert_eq!(video.get_program(), program.as_os_str());
        assert_eq!(video.get_args().collect::<Vec<_>>(), ["--video"]);
        assert_eq!(command_for(program, AppKind::Code).get_args().count(), 0);
    }
}
