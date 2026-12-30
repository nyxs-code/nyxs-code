//! The Chromium process, its tabs and their frames.
//!
//! - It talks through two pipes (`--remote-debugging-pipe`), never a port: no web page nor other
//!   program can reach its controls, and it ends by itself when Nyxs does.
//! - Each chat has a browser context of its own, kept in memory: the cookies and storage of one don't
//!   reach another, and nothing is written to the account's disk.
//! - It starts with the first page opened and ends when no tab is left: one that isn't used for
//!   `IDLE` is closed, since the computer's memory is shared by all of its sessions.
//! - Chromium's own sandbox needs user namespaces, which the container doesn't have (it runs without
//!   capabilities and with Docker's seccomp): the container is the sandbox. What the page could get
//!   at is what the agent's commands already can.
//!
//! One thread reads what the browser says. It never waits for an answer (it is who would bring it),
//! so what it asks for goes with `tell`.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::os::fd::AsRawFd;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::value::RawValue;
use serde_json::{json, Value};

use super::{Opened, Shot};
use crate::preview_page::FrameEntry;

/// The binary itself: `/usr/bin` has a shell script that starts it, and stopping that one would leave
/// the browser running.
const BINARY: &str = "/usr/lib/chromium/chromium-headless-shell";
/// The screen a page is laid out for until `viewport` says another.
const SCREEN: (u32, u32) = (1280, 800);
/// How long a tab stays open without a command.
const IDLE: Duration = Duration::from_secs(15 * 60);
const REAP_EVERY: Duration = Duration::from_secs(30);
const SHORT: Duration = Duration::from_secs(5);
const LOAD: Duration = Duration::from_secs(20);
/// How much sharper than the page a close-up may be.
const MAX_ZOOM: f64 = 3.0;
const JPEG_QUALITY: u32 = 85;
/// Pictures kept for each chat.
const MAX_SHOTS: usize = 30;
/// Where the pages of the project's HTML files are, which `agent::serve_site` answers.
const FILES_HOST: &str = "nyxspreview.localhost";

// ── The process and its channel ─────────────────────────────────────────────

type Answer = Result<Value, String>;
type OnAnswer = Box<dyn FnOnce(Answer) + Send>;

struct Browser {
    to: Mutex<std::io::PipeWriter>,
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, OnAnswer>>,
    gone: AtomicBool,
    child: Mutex<Child>,
    /// Its folder, removed with it.
    profile: PathBuf,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// What the browser sends: an answer (`id`) or an event (`method`). Its parameters are parsed by who
/// wants them: a page makes many requests and most of each event isn't used.
#[derive(Deserialize)]
struct Message<'a> {
    id: Option<u64>,
    #[serde(borrow)]
    result: Option<&'a RawValue>,
    error: Option<Failure>,
    method: Option<String>,
    #[serde(borrow)]
    params: Option<&'a RawValue>,
    #[serde(rename = "sessionId")]
    session: Option<String>,
}

#[derive(Deserialize)]
struct Failure {
    message: String,
}

impl Browser {
    fn send(
        &self,
        session: &str,
        method: &str,
        params: &Value,
        then: Option<OnAnswer>,
    ) -> Result<u64, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let mut msg = json!({ "id": id, "method": method, "params": params });
        if !session.is_empty() {
            msg["sessionId"] = json!(session);
        }
        let mut bytes = msg.to_string().into_bytes();
        bytes.push(0);
        if let Some(then) = then {
            lock(&self.waiting).insert(id, then);
        }
        let sent = if self.gone.load(Ordering::SeqCst) {
            Err("it ended".to_string())
        } else {
            lock(&self.to).write_all(&bytes).map_err(|e| e.to_string())
        };
        sent.map(|()| id).map_err(|e| {
            lock(&self.waiting).remove(&id);
            format!("The browser isn't answering: {e}")
        })
    }

    /// Asks for something without waiting for it.
    fn tell(&self, session: &str, method: &str, params: &Value) {
        let _ = self.send(session, method, params, None);
    }

    fn call(&self, session: &str, method: &str, params: &Value, wait: Duration) -> Answer {
        let (tx, rx) = mpsc::channel();
        let then: OnAnswer = Box::new(move |answer| {
            let _ = tx.send(answer);
        });
        let id = self.send(session, method, params, Some(then))?;
        match rx.recv_timeout(wait) {
            Ok(answer) => answer,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                lock(&self.waiting).remove(&id);
                Err("The browser didn't answer in time.".into())
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err("The browser ended. Use navigate to open the page again.".into())
            }
        }
    }

    fn hear(self: &Arc<Self>, bytes: &[u8]) {
        let Ok(msg) = serde_json::from_slice::<Message>(bytes) else {
            log::warn!("[browser] a message of {} bytes can't be read", bytes.len());
            return;
        };
        if let Some(id) = msg.id {
            let then = lock(&self.waiting).remove(&id);
            if let Some(then) = then {
                then(match msg.error {
                    Some(e) => Err(e.message),
                    None => Ok(msg.result.map_or(Value::Null, |r| {
                        serde_json::from_str(r.get()).unwrap_or(Value::Null)
                    })),
                });
            }
        } else if let Some(method) = msg.method {
            let raw = msg.params.map_or("{}", RawValue::get);
            on_event(self, &msg.session.unwrap_or_default(), &method, raw);
        }
    }

    fn stop(&self) {
        let _ = lock(&self.child).kill();
    }
}

/// Starts Chromium with its two ends of the channel as file descriptors 3 and 4, as it wants them.
fn launch(binary: &Path) -> Result<Arc<Browser>, String> {
    let profile = std::env::temp_dir().join(format!("nyxs-browser-{}", std::process::id()));
    // One that a host with the same number left when it was killed.
    let _ = std::fs::remove_dir_all(&profile);
    std::fs::create_dir_all(&profile)
        .map_err(|e| format!("Couldn't make {}: {e}", profile.display()))?;
    let (its_in, to) = std::io::pipe().map_err(|e| e.to_string())?;
    let (from, its_out) = std::io::pipe().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(binary);
    cmd.args([
        "--remote-debugging-pipe",
        "--no-sandbox",
        "--no-startup-window",
        "--no-first-run",
        "--no-default-browser-check",
        // Docker gives /dev/shm 64 MB, and a page over them would crash.
        "--disable-dev-shm-usage",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-breakpad",
        "--disable-sync",
        "--mute-audio",
        // They take room from the page's width, and nobody drags them.
        "--hide-scrollbars",
        "--password-store=basic",
        // WebGL without a GPU.
        "--enable-unsafe-swiftshader",
    ])
    .arg(format!("--window-size={},{}", SCREEN.0, SCREEN.1))
    .arg(format!("--user-data-dir={}", profile.display()))
    // Its caches and certificates too, instead of the account's home.
    .env_clear()
    .env("HOME", &profile)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    // The last one is how the entrypoint finds what a host that crashed left running.
    for name in ["PATH", "LANG", "TZ", "TMPDIR", "NYXS_HOST_RUN"] {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value);
        }
    }
    let (r, w) = (its_in.as_raw_fd(), its_out.as_raw_fd());
    // SAFETY: only async-signal-safe calls between fork and exec.
    unsafe {
        cmd.pre_exec(move || {
            // Out of the way first: either could be 3 or 4 already.
            let (a, b) = (
                libc::fcntl(r, libc::F_DUPFD_CLOEXEC, 10),
                libc::fcntl(w, libc::F_DUPFD_CLOEXEC, 10),
            );
            if a < 0 || b < 0 || libc::dup2(a, 3) < 0 || libc::dup2(b, 4) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = cmd.spawn().map_err(|e| {
        let _ = std::fs::remove_dir_all(&profile);
        format!("The browser of this computer didn't start: {e}")
    })?;
    drop((its_in, its_out));
    let browser = Arc::new(Browser {
        to: Mutex::new(to),
        next: AtomicU64::new(1),
        waiting: Mutex::default(),
        gone: AtomicBool::new(false),
        child: Mutex::new(child),
        profile,
    });
    let reading = browser.clone();
    std::thread::spawn(move || {
        let mut from = BufReader::with_capacity(1 << 16, from);
        let mut buf = Vec::new();
        while matches!(from.read_until(0, &mut buf), Ok(n) if n > 0) {
            if buf.last() == Some(&0) {
                buf.pop();
            }
            reading.hear(&buf);
            buf.clear();
            // A big picture isn't kept for the small messages after it.
            buf.shrink_to(1 << 20);
        }
        ended(&reading);
    });
    let version = browser.call("", "Browser.getVersion", &json!({}), LOAD);
    let ready = version.and_then(|v| {
        // Tells of the windows a page opens (`Target.targetCreated`) and of the ones that close.
        browser.call(
            "",
            "Target.setDiscoverTargets",
            &json!({ "discover": true }),
            SHORT,
        )?;
        Ok(v)
    });
    match ready {
        Ok(v) => {
            log::info!("[browser] started {}", v["product"].as_str().unwrap_or("?"));
            Ok(browser)
        }
        Err(e) => {
            browser.stop();
            Err(format!("The browser of this computer didn't start: {e}"))
        }
    }
}

/// The browser closed its end: it was told to, or it crashed.
fn ended(browser: &Arc<Browser>) {
    browser.gone.store(true, Ordering::SeqCst);
    let tabs = {
        let mut state = state();
        match &state.browser {
            Some(b) if Arc::ptr_eq(b, browser) => {
                state.browser = None;
                state.contexts.clear();
                std::mem::take(&mut state.tabs)
            }
            _ => HashMap::new(),
        }
    };
    for tab in tabs.values() {
        tab.pages.iter().for_each(forget);
    }
    lock(&browser.waiting).clear();
    browser.stop();
    let status = lock(&browser.child).wait();
    log::info!("[browser] ended ({status:?}) with {} tabs open", tabs.len());
    let _ = std::fs::remove_dir_all(&browser.profile);
}

// ── The tabs ────────────────────────────────────────────────────────────────

#[derive(Default)]
struct State {
    browser: Option<Arc<Browser>>,
    /// The browser context of each chat.
    contexts: HashMap<String, String>,
    tabs: HashMap<String, Tab>,
}

struct Tab {
    chat: String,
    /// The tab's page and, over it, the windows that page opened, the last one in front.
    pages: Vec<Target>,
    used: Instant,
    /// Commands running in it now.
    busy: u32,
}

/// A page of the browser, by the names the protocol has for it.
struct Target {
    id: String,
    session: String,
    label: String,
    /// The sessions of its frames of other sites.
    inner: HashSet<String>,
    frames: Vec<Frame>,
    /// Where each frame's own scripts run: its session and the context in it.
    contexts: HashMap<String, (String, i64)>,
}

struct Frame {
    /// Its number in the agent's refs ("f12:e5").
    n: u32,
    id: String,
    parent: Option<String>,
    name: String,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);
static FRAMES: AtomicU32 = AtomicU32::new(1);
static PAGES: AtomicU32 = AtomicU32::new(1);

struct StateGuard(MutexGuard<'static, Option<State>>);
impl std::ops::Deref for StateGuard {
    type Target = State;
    fn deref(&self) -> &State {
        self.0.as_ref().expect("made by state()")
    }
}
impl std::ops::DerefMut for StateGuard {
    fn deref_mut(&mut self) -> &mut State {
        self.0.as_mut().expect("made by state()")
    }
}
fn state() -> StateGuard {
    let mut guard = lock(&STATE);
    guard.get_or_insert_with(State::default);
    StateGuard(guard)
}

impl State {
    /// The page a session is of, or of a frame of.
    fn page_of(&mut self, session: &str) -> Option<&mut Target> {
        self.tabs
            .values_mut()
            .flat_map(|t| t.pages.iter_mut())
            .find(|p| p.session == session || p.inner.contains(session))
    }

    /// Takes a closed page out of its tab, and the tab with its last one.
    fn drop_page(&mut self, target: &str) -> Option<Target> {
        let mut gone = None;
        for tab in self.tabs.values_mut() {
            if let Some(i) = tab.pages.iter().position(|p| p.id == target) {
                gone = Some(tab.pages.remove(i));
            }
        }
        self.tabs.retain(|_, t| !t.pages.is_empty());
        gone
    }
}

impl Target {
    fn new(id: &str, session: &str) -> Self {
        Self {
            id: id.to_string(),
            session: session.to_string(),
            label: format!("headless-{}", PAGES.fetch_add(1, Ordering::Relaxed)),
            inner: HashSet::new(),
            frames: Vec::new(),
            contexts: HashMap::new(),
        }
    }

    /// A frame as an event tells it. What the event doesn't say stays: a frame that went to a process
    /// of its own is told of by its own session, which doesn't know where it is.
    fn frame(&mut self, id: &str, parent: Option<&str>, name: Option<&str>) {
        // The page itself: the browser gives both the same name.
        if id == self.id || id.is_empty() {
            return;
        }
        let at = self
            .frames
            .iter()
            .position(|f| f.id == id)
            .unwrap_or_else(|| {
                self.frames.push(Frame {
                    n: FRAMES.fetch_add(1, Ordering::Relaxed),
                    id: id.to_string(),
                    parent: None,
                    name: String::new(),
                });
                self.frames.len() - 1
            });
        let frame = &mut self.frames[at];
        if let Some(parent) = parent {
            frame.parent = Some(parent.to_string());
        }
        if let Some(name) = name {
            frame.name = name.to_string();
        }
    }

    /// Takes a frame out, with the ones inside it.
    fn drop_frame(&mut self, id: &str) {
        let mut gone = vec![id.to_string()];
        while let Some(id) = gone.pop() {
            self.contexts.remove(&id);
            self.frames.retain(|f| {
                if f.parent.as_deref() == Some(&id) {
                    gone.push(f.id.clone());
                }
                f.id != id
            });
        }
    }

    /// `Page.getFrameTree`: the frames that were there before anybody listened.
    fn tree(&mut self, node: &Value) {
        let frame = &node["frame"];
        self.frame(
            frame["id"].as_str().unwrap_or(""),
            frame["parentId"].as_str(),
            frame["name"].as_str(),
        );
        for child in node["childFrames"].as_array().into_iter().flatten() {
            self.tree(child);
        }
    }

    fn entries(&self) -> Vec<FrameEntry> {
        let number = |id: &str| self.frames.iter().find(|f| f.id == id).map(|f| f.n);
        self.frames
            .iter()
            .map(|f| (f.n, f.parent.as_deref().and_then(number), f.name.clone()))
            .collect()
    }
}

/// Forgets what the tools keep about a closed page.
fn forget(page: &Target) {
    crate::preview_cdp::forget(&page.label);
    crate::preview_devtools::forget(&page.label);
    crate::preview_frames::forget_places(&page.label);
}

/// What every page is asked for once attached, before it goes anywhere.
fn prepare(browser: &Browser, session: &str) {
    browser.tell(session, "Page.enable", &json!({}));
    browser.tell(session, "Runtime.enable", &json!({}));
    // The bodies it keeps for `network`.
    let kept = json!({ "maxTotalBufferSize": 50_000_000, "maxResourceBufferSize": 10_000_000 });
    browser.tell(session, "Network.enable", &kept);
    browser.tell(session, "Console.enable", &json!({}));
    let bridge = crate::preview_webview::AGENT_JS;
    // The frames of the page's own site are read by the page's bridge, and the others get theirs
    // when the agent reads them.
    let start = format!("if (window === window.top) {{ window.__nyxsDoc = Math.random().toString(36).slice(2); window.__nyxsNative = true;\n{bridge}\n}}");
    browser.tell(
        session,
        "Page.addScriptToEvaluateOnNewDocument",
        &json!({ "source": start }),
    );
    let files = json!({ "patterns": [{ "urlPattern": format!("http://{FILES_HOST}*") }] });
    browser.tell(session, "Fetch.enable", &files);
    browser.tell(
        session,
        "Target.setAutoAttach",
        &crate::preview_devtools::auto_attach(),
    );
}

fn ask_for_frames(browser: &Browser, session: &str) {
    let of = session.to_string();
    let then: OnAnswer = Box::new(move |answer| {
        if let (Ok(v), Some(page)) = (answer, state().page_of(&of)) {
            page.tree(&v["frameTree"]);
        }
    });
    let _ = browser.send(session, "Page.getFrameTree", &json!({}), Some(then));
}

fn on_event(browser: &Arc<Browser>, session: &str, name: &str, raw: &str) {
    let parse = || serde_json::from_str::<Value>(raw).unwrap_or(Value::Null);
    let text = |v: &Value| v.as_str().unwrap_or("").to_string();
    // The browser's own.
    if session.is_empty() {
        let e = parse();
        match name {
            // A window a page opened: it goes over it in its tab.
            "Target.targetCreated" => {
                let info = &e["targetInfo"];
                let opener = text(&info["openerId"]);
                let ours = |s: &State| {
                    s.tabs
                        .values()
                        .flat_map(|t| &t.pages)
                        .any(|p| p.id == opener)
                };
                if info["type"] == "page" && !opener.is_empty() && ours(&state()) {
                    let target = json!({ "targetId": info["targetId"], "flatten": true });
                    browser.tell("", "Target.attachToTarget", &target);
                }
            }
            "Target.attachedToTarget" => {
                let info = &e["targetInfo"];
                let (opener, id) = (text(&info["openerId"]), text(&info["targetId"]));
                let own = text(&e["sessionId"]);
                let mut state = state();
                let tab = (state.tabs.values_mut())
                    .find(|t| !opener.is_empty() && t.pages.iter().any(|p| p.id == opener));
                if let Some(tab) = tab {
                    tab.pages.push(Target::new(&id, &own));
                    drop(state);
                    prepare(browser, &own);
                    ask_for_frames(browser, &own);
                }
            }
            "Target.targetDestroyed" | "Target.targetCrashed" => {
                let id = text(&e["targetId"]);
                let gone = state().drop_page(&id);
                if let Some(page) = gone {
                    forget(&page);
                    if name == "Target.targetCrashed" {
                        log::warn!("[browser] a page crashed: {}", text(&e["status"]));
                        browser.tell("", "Target.closeTarget", &json!({ "targetId": id }));
                    }
                }
            }
            _ => {}
        }
        return;
    }
    let Some((label, main)) = state()
        .page_of(session)
        .map(|p| (p.label.clone(), p.session == session))
    else {
        return;
    };
    match name {
        _ if name.starts_with("Network.") => {
            // A frame's requests are its own, as in WebView2.
            if main {
                on_network(&label, name, raw);
            }
        }
        "Console.messageAdded" if main => on_network(&label, name, raw),
        "Console.messageAdded" => {
            crate::preview_devtools::on_event(&label, session, name, &parse());
        }
        "Target.attachedToTarget" | "Target.detachedFromTarget" => {
            let e = parse();
            let from = if main { "" } else { session };
            let frame = crate::preview_devtools::on_event(&label, from, name, &e);
            if let Some(frame) = frame {
                if let Some(page) = state().page_of(session) {
                    page.inner.insert(frame.clone());
                }
                browser.tell(&frame, "Page.enable", &json!({}));
                browser.tell(&frame, "Runtime.enable", &json!({}));
                browser.tell(
                    &frame,
                    "Target.setAutoAttach",
                    &crate::preview_devtools::auto_attach(),
                );
                ask_for_frames(browser, &frame);
            } else if name == "Target.detachedFromTarget" {
                if let Some(page) = state().page_of(session) {
                    page.inner.remove(&text(&e["sessionId"]));
                }
            }
        }
        "Page.frameAttached" | "Page.frameNavigated" | "Page.frameDetached" => {
            let e = parse();
            if name == "Page.frameNavigated" && main && e["frame"]["parentId"].is_null() {
                crate::preview_cdp::with_net(&label, |net| net.new_document());
            }
            let mut state = state();
            let Some(page) = state.page_of(session) else {
                return;
            };
            match name {
                "Page.frameAttached" => {
                    page.frame(&text(&e["frameId"]), e["parentFrameId"].as_str(), None)
                }
                "Page.frameNavigated" => page.frame(
                    &text(&e["frame"]["id"]),
                    e["frame"]["parentId"].as_str(),
                    e["frame"]["name"].as_str(),
                ),
                // `swap`: it goes on in a process of its own.
                _ if e["reason"] != "swap" => page.drop_frame(&text(&e["frameId"])),
                _ => {}
            }
        }
        "Runtime.executionContextCreated" => {
            let e = parse();
            let c = &e["context"];
            if let (Some(true), Some(id)) = (c["auxData"]["isDefault"].as_bool(), c["id"].as_i64())
            {
                if let Some(page) = state().page_of(session) {
                    page.contexts
                        .insert(text(&c["auxData"]["frameId"]), (session.to_string(), id));
                }
            }
        }
        "Runtime.executionContextDestroyed" | "Runtime.executionContextsCleared" => {
            let gone = parse()["executionContextId"].as_i64();
            if let Some(page) = state().page_of(session) {
                page.contexts
                    .retain(|_, (s, id)| s != session || gone.is_some_and(|g| g != *id));
            }
        }
        // Nobody is there to answer it, and the page waits: it goes on as if the user had said yes.
        "Page.javascriptDialogOpening" => {
            let e = parse();
            let answer = json!({ "accept": true, "promptText": e["defaultPrompt"] });
            browser.tell(session, "Page.handleJavaScriptDialog", &answer);
            if e["type"] != "beforeunload" {
                let note = format!(
                    "The page showed a dialog ({}), which was accepted: {}",
                    text(&e["type"]),
                    text(&e["message"])
                );
                crate::preview_cdp::with_net(&label, |net| net.note(&note));
            }
        }
        "Fetch.requestPaused" => serve_file(browser, session, &parse()),
        _ => {}
    }
}

/// An event of the page's requests or console, for the logs the tools read.
fn on_network(label: &str, name: &str, raw: &str) {
    let now = Instant::now();
    if name.starts_with("Network.") {
        crate::preview_tools::on_event(label, name, raw, now);
    }
    let running = name.starts_with("Network.loading")
        && crate::preview_cdp::with_net(label, |n| n.has_running());
    if crate::preview_cdp::worth_parsing(name, raw, running) {
        if let Ok(params) = serde_json::from_str::<Value>(raw) {
            crate::preview_cdp::with_net(label, |net| net.on_event(name, &params, now));
        }
    }
}

/// Answers a page of the project's files, or one of the files it asks for.
fn serve_file(browser: &Arc<Browser>, session: &str, e: &Value) {
    let request = e["requestId"].clone();
    let url = e["request"]["url"].as_str().unwrap_or("");
    let Some(url) = tauri::Url::parse(url)
        .ok()
        .filter(|u| u.host_str() == Some(FILES_HOST))
    else {
        browser.tell(
            session,
            "Fetch.continueRequest",
            &json!({ "requestId": request }),
        );
        return;
    };
    let range = (e["request"]["headers"].as_object().into_iter().flatten())
        .find(|(k, _)| k.eq_ignore_ascii_case("range"))
        .and_then(|(_, v)| v.as_str())
        .map(str::to_string);
    let (browser, session) = (browser.clone(), session.to_string());
    tauri::async_runtime::spawn(async move {
        use base64::Engine;
        let served = crate::agent::serve_site(url.port(), url.path().to_string(), range).await;
        let headers: Vec<Value> = (served.headers().iter())
            .map(|(k, v)| json!({ "name": k.as_str(), "value": v.to_str().unwrap_or("") }))
            .collect();
        let answer = json!({
            "requestId": request,
            "responseCode": served.status().as_u16(),
            "responseHeaders": headers,
            "body": base64::engine::general_purpose::STANDARD.encode(served.body()),
        });
        // A pipe that is full waits for the browser.
        let _ = tauri::async_runtime::spawn_blocking(move || {
            browser.tell(&session, "Fetch.fulfillRequest", &answer);
        })
        .await;
    });
}

/// Closes what nobody uses, and the browser with its last tab.
fn reap(browser: &Arc<Browser>) {
    while !browser.gone.load(Ordering::SeqCst) {
        std::thread::sleep(REAP_EVERY);
        let idle: Vec<String> = {
            let state = state();
            let idle = state
                .tabs
                .iter()
                .filter(|(_, t)| t.busy == 0 && t.used.elapsed() >= IDLE);
            idle.map(|(name, _)| name.clone()).collect()
        };
        if !idle.is_empty() {
            log::info!("[browser] closing {} tabs that aren't used", idle.len());
            close(|name, _| idle.iter().any(|i| i == name));
        }
    }
}

/// Closes the tabs `which` picks. A chat left without tabs loses its cookies and storage, and the
/// browser ends with the last tab.
fn close(which: impl Fn(&str, &Tab) -> bool) {
    let (browser, gone, contexts, last) = {
        let mut state = state();
        let Some(browser) = state.browser.clone() else {
            return;
        };
        let names: Vec<String> = (state.tabs.iter())
            .filter(|(name, tab)| which(name, tab))
            .map(|(name, _)| name.clone())
            .collect();
        let gone: Vec<Tab> = names.iter().filter_map(|n| state.tabs.remove(n)).collect();
        let used: HashSet<String> = state.tabs.values().map(|t| t.chat.clone()).collect();
        let mut contexts = Vec::new();
        for tab in gone.iter().filter(|t| !used.contains(&t.chat)) {
            contexts.extend(state.contexts.remove(&tab.chat));
        }
        let last = !gone.is_empty() && state.tabs.is_empty();
        if last {
            // The next page starts another; this one's end finds that it isn't the current one.
            state.browser = None;
            state.contexts.clear();
        }
        (browser, gone, contexts, last)
    };
    for page in gone.iter().flat_map(|t| &t.pages) {
        forget(page);
        if !last {
            browser.tell("", "Target.closeTarget", &json!({ "targetId": page.id }));
        }
    }
    if last {
        browser.stop();
        return;
    }
    for context in contexts {
        let which = json!({ "browserContextId": context });
        browser.tell("", "Target.disposeBrowserContext", &which);
    }
}

pub fn close_chat(chat: &str) {
    close(|_, tab| tab.chat == chat);
    let _ = std::fs::remove_dir_all(shots_dir(chat));
}

/// The browser, started if it isn't running.
fn running() -> Result<Arc<Browser>, String> {
    // Two chats may open their first page at once.
    static STARTING: Mutex<()> = Mutex::new(());
    let _turn = lock(&STARTING);
    let current = state().browser.clone();
    if let Some(browser) = current.filter(|b| !b.gone.load(Ordering::SeqCst)) {
        return Ok(browser);
    }
    let browser = launch(Path::new(BINARY))?;
    state().browser = Some(browser.clone());
    let watched = browser.clone();
    std::thread::spawn(move || reap(&watched));
    Ok(browser)
}

/// The tab `name`, opened blank if there is none.
fn tab(chat: &str, name: &str) -> Result<Page, String> {
    if let Some(page) = find(name) {
        return Ok(page);
    }
    let browser = running()?;
    let known = state().contexts.get(chat).cloned();
    let context = match known {
        Some(context) => context,
        None => {
            let made = browser.call("", "Target.createBrowserContext", &json!({}), SHORT)?;
            let context = made["browserContextId"].as_str().unwrap_or("").to_string();
            // Nobody would see what it brings.
            let deny = json!({ "behavior": "deny", "browserContextId": context });
            browser.tell("", "Browser.setDownloadBehavior", &deny);
            state().contexts.insert(chat.to_string(), context.clone());
            context
        }
    };
    let blank = json!({ "url": "about:blank", "browserContextId": context, "width": SCREEN.0, "height": SCREEN.1 });
    let made = browser.call("", "Target.createTarget", &blank, SHORT)?;
    let id = made["targetId"].as_str().unwrap_or("").to_string();
    let which = json!({ "targetId": id, "flatten": true });
    let attached = browser.call("", "Target.attachToTarget", &which, SHORT)?;
    let session = attached["sessionId"].as_str().unwrap_or("").to_string();
    state().tabs.insert(
        name.to_string(),
        Tab {
            chat: chat.to_string(),
            pages: vec![Target::new(&id, &session)],
            used: Instant::now(),
            busy: 0,
        },
    );
    prepare(&browser, &session);
    // Its answer says that everything before it is done.
    browser.call(&session, "Page.getFrameTree", &json!({}), SHORT)?;
    find(name).ok_or_else(|| "The browser closed the page as it opened.".into())
}

// ── A page, for the tools ───────────────────────────────────────────────────

/// The page a tab shows: the window its page opened, if there is one.
#[derive(Clone)]
pub struct Page {
    browser: Arc<Browser>,
    tab: String,
    session: String,
    label: String,
    popup: bool,
}

/// Keeps a tab open while a command runs in it.
pub struct InUse(String);

impl Drop for InUse {
    fn drop(&mut self) {
        if let Some(tab) = state().tabs.get_mut(&self.0) {
            tab.busy = tab.busy.saturating_sub(1);
            tab.used = Instant::now();
        }
    }
}

pub fn find(tab: &str) -> Option<Page> {
    let state = state();
    let browser = state.browser.clone()?;
    let pages = &state.tabs.get(tab)?.pages;
    let page = pages.last()?;
    Some(Page {
        browser,
        tab: tab.to_string(),
        session: page.session.clone(),
        label: page.label.clone(),
        popup: pages.len() > 1,
    })
}

impl Page {
    pub fn label(&self) -> &str {
        &self.label
    }

    pub fn is_popup(&self) -> bool {
        self.popup
    }

    pub fn in_use(&self) -> InUse {
        if let Some(tab) = state().tabs.get_mut(&self.tab) {
            tab.busy += 1;
        }
        InUse(self.tab.clone())
    }

    pub fn call_in(&self, session: &str, method: &str, params: &Value, wait: Duration) -> Answer {
        let session = if session.is_empty() {
            &self.session
        } else {
            session
        };
        self.browser.call(session, method, params, wait)
    }

    pub fn frames(&self) -> Vec<FrameEntry> {
        state()
            .page_of(&self.session)
            .map(|p| p.entries())
            .unwrap_or_default()
    }

    /// Runs `js` in the page, or in one of its frames, and returns its value (null if it throws).
    pub fn eval(&self, frame: Option<u32>, js: &str, wait: Duration) -> Answer {
        let mut params = json!({ "expression": js, "returnByValue": true });
        let mut session = self.session.clone();
        if let Some(n) = frame {
            let place = state().page_of(&self.session).and_then(|p| {
                let frame = p.frames.iter().find(|f| f.n == n)?;
                p.contexts.get(&frame.id).cloned()
            });
            let (own, context) = place.ok_or("That embedded page is gone. Take a new snapshot.")?;
            session = own;
            params["contextId"] = json!(context);
        }
        let mut out = self
            .browser
            .call(&session, "Runtime.evaluate", &params, wait)?;
        if out.get("exceptionDetails").is_some() {
            return Ok(Value::Null);
        }
        Ok(out["result"]["value"].take())
    }

    /// Where it is: its document, address, load state and title.
    fn status(&self) -> Answer {
        self.eval(None, crate::preview_webview::STATUS_JS, SHORT)
    }
}

/// See `headless_browser_open`.
pub fn navigate(chat: &str, name: &str, url: Option<&str>) -> Result<Opened, String> {
    let page = match url {
        Some(_) => tab(chat, name)?,
        None => find(name).ok_or("The browser has no page open. Use navigate with an address.")?,
    };
    let _busy = page.in_use();
    let before = page.status().map(|s| s["doc"].clone()).unwrap_or_default();
    match url {
        Some(url) => {
            // It answers once the new page has started, or with what kept it from doing so.
            let out = page.call_in("", "Page.navigate", &json!({ "url": url }), LOAD)?;
            if let Some(why) = out["errorText"].as_str().filter(|e| !e.is_empty()) {
                return Err(match why {
                    // A download or an answer with nothing in it leaves the page where it was.
                    "net::ERR_ABORTED" => {
                        format!("{url} opened no page: it is a download, or its answer is empty.")
                    }
                    _ => format!("{url} didn't open: {why}"),
                });
            }
            // The same page, at another `#place`.
            if out["loaderId"].is_null() {
                return Ok(opened(&page.status()?, true));
            }
        }
        None => {
            page.call_in("", "Page.reload", &json!({}), SHORT)?;
        }
    }
    let deadline = Instant::now() + LOAD;
    let mut last = Value::Null;
    while Instant::now() < deadline {
        if let Ok(s) = page.status() {
            if s["state"] == "complete" && s["doc"] != before {
                return Ok(opened(&s, true));
            }
            last = s;
        }
        std::thread::sleep(Duration::from_millis(60));
    }
    Ok(opened(&last, false))
}

fn opened(status: &Value, complete: bool) -> Opened {
    Opened {
        url: status["url"].as_str().unwrap_or("").to_string(),
        title: status["title"].as_str().unwrap_or("").to_string(),
        complete,
    }
}

/// An area in CSS pixels and how much bigger it is drawn.
#[derive(Debug, PartialEq)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
}

/// What to draw for a picture of at most `max` pixels of a page that shows `width`x`height`: all of
/// it, never bigger than it is, or `crop`, as big as it can be to read what is small.
fn area(width: f64, height: f64, max: u32, crop: Option<[f64; 4]>) -> Result<Area, String> {
    let [x, y, w, h] = crop.unwrap_or([0.0, 0.0, width, height]);
    let (left, top) = (x.clamp(0.0, width), y.clamp(0.0, height));
    let (w, h) = ((x + w).min(width) - left, (y + h).min(height) - top);
    if !(w >= 1.0 && h >= 1.0) {
        return Err("That region is outside the picture.".into());
    }
    let most = if crop.is_some() { MAX_ZOOM } else { 1.0 };
    Ok(Area {
        x: left,
        y: top,
        width: w,
        height: h,
        scale: (f64::from(max.max(1)) / w.max(h)).min(most),
    })
}

/// See `headless_browser_shot`.
pub fn shot(chat: &str, tab: &str, max: u32, crop: Option<[f64; 4]>) -> Result<Shot, String> {
    use base64::Engine;
    let page = find(tab).ok_or("The browser has no page open. Use navigate first.")?;
    let _busy = page.in_use();
    let metrics = page.call_in("", "Page.getLayoutMetrics", &json!({}), SHORT)?;
    let view = &metrics["cssVisualViewport"];
    let side = |k: &str| view[k].as_f64().unwrap_or(0.0);
    let (width, height) = (side("clientWidth"), side("clientHeight"));
    let a = area(width, height, max, crop)?;
    // The protocol counts from the corner of the document, not of what shows of it.
    let clip = json!({ "x": a.x + side("pageX"), "y": a.y + side("pageY"), "width": a.width, "height": a.height, "scale": a.scale });
    let what = json!({ "format": "jpeg", "quality": JPEG_QUALITY, "clip": clip });
    let mut out = page.call_in("", "Page.captureScreenshot", &what, LOAD)?;
    let Value::String(data) = out["data"].take() else {
        return Err("The browser drew no picture.".into());
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&data)
        .map_err(|e| e.to_string())?;
    let path = keep(&shots_dir(chat), &bytes)
        .map_err(|e| log::warn!("[browser] a picture wasn't saved: {e}"))
        .ok();
    Ok(Shot {
        data,
        width: (a.width * a.scale).round() as u32,
        height: (a.height * a.scale).round() as u32,
        source_width: a.width.round() as u32,
        source_height: a.height.round() as u32,
        path: path.map(|p| p.to_string_lossy().into_owned()),
    })
}

/// Where a chat's pictures are: out of its project, where they would show up as changes. The ones a
/// reply shows are copied as soon as it names them (src/host/pictures.ts).
fn shots_dir(chat: &str) -> PathBuf {
    let name: String = (chat.chars())
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    std::env::temp_dir().join("nyxs-screenshots").join(name)
}

/// Saves a picture and takes away the oldest over `MAX_SHOTS`.
fn keep(dir: &Path, bytes: &[u8]) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let path = dir.join(format!("screenshot-{millis}.jpg"));
    std::fs::write(&path, bytes)?;
    let mut all: Vec<PathBuf> = (std::fs::read_dir(dir)?.flatten())
        .map(|f| f.path())
        .collect();
    // By name is by time.
    all.sort();
    let over = all.len().saturating_sub(MAX_SHOTS);
    for old in &all[..over] {
        let _ = std::fs::remove_file(old);
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_is_never_bigger_than_the_page_and_a_close_up_is_sharper() {
        let whole = area(1280.0, 800.0, 1280, None).unwrap();
        assert_eq!(
            (whole.width, whole.height, whole.scale),
            (1280.0, 800.0, 1.0)
        );
        assert_eq!(area(375.0, 812.0, 1280, None).unwrap().scale, 1.0);
        assert_eq!(area(2560.0, 1000.0, 1280, None).unwrap().scale, 0.5);
        let close = area(1280.0, 800.0, 1280, Some([100.0, 50.0, 640.0, 200.0])).unwrap();
        assert_eq!((close.x, close.y, close.scale), (100.0, 50.0, 2.0));
        assert_eq!(
            area(1280.0, 800.0, 1280, Some([0.0, 0.0, 10.0, 10.0]))
                .unwrap()
                .scale,
            MAX_ZOOM
        );
        // Cut to what shows.
        let edge = area(1280.0, 800.0, 1280, Some([-20.0, 700.0, 120.0, 300.0])).unwrap();
        assert_eq!((edge.x, edge.width, edge.height), (0.0, 100.0, 100.0));
        assert!(area(1280.0, 800.0, 1280, Some([1300.0, 0.0, 50.0, 50.0]))
            .unwrap_err()
            .contains("outside the picture"));
    }

    #[test]
    fn frames_keep_their_number_and_place_when_they_move_to_another_process() {
        let mut page = Target::new("MAIN", "S");
        page.tree(&json!({ "frame": { "id": "MAIN" }, "childFrames": [{ "frame": { "id": "A", "parentId": "MAIN", "name": "pay" } }] }));
        page.frame("B", Some("A"), None);
        let before = page.entries();
        assert_eq!(before.len(), 2);
        assert_eq!((before[0].1, before[0].2.as_str()), (None, "pay"));
        assert_eq!(before[1].1, Some(before[0].0));
        // Its new session tells of it without saying where it is.
        page.frame("A", None, Some("pay"));
        assert_eq!(page.entries(), before);
        page.drop_frame("A");
        assert!(page.entries().is_empty());
    }

    #[test]
    fn keeps_the_last_pictures() {
        let dir = std::env::temp_dir().join(format!("nyxs-shots-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for i in 0..MAX_SHOTS {
            std::fs::write(dir.join(format!("screenshot-{i:04}.jpg")), b"old").unwrap();
        }
        let path = keep(&dir, b"new").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"new");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), MAX_SHOTS);
        assert!(!dir.join("screenshot-0000.jpg").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A site on a port of its own: `pages` by path.
    fn site(pages: &'static [(&'static str, &'static str)]) -> u16 {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for mut stream in server.incoming().flatten() {
                let mut line = String::new();
                let _ = BufReader::new(&stream).read_line(&mut line);
                let path = line.split(' ').nth(1).unwrap_or("/");
                let body = pages.iter().find(|(p, _)| *p == path).map(|(_, b)| *b);
                let status = if body.is_some() {
                    "200 OK"
                } else {
                    "404 Not Found"
                };
                let body = body.unwrap_or("none");
                let _ = write!(stream, "HTTP/1.1 {status}\r\ncontent-type: text/html\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            }
        });
        port
    }

    fn until(what: &str, done: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(8);
        while !done() {
            assert!(Instant::now() < end, "{what}");
            std::thread::sleep(Duration::from_millis(30));
        }
    }

    fn value(tab: &str, js: &str) -> Value {
        find(tab).unwrap().eval(None, js, SHORT).unwrap()
    }

    /// The real browser, in the image of the cloud computers:
    /// `cargo test --lib headless_browser -- --ignored`.
    #[test]
    #[ignore = "needs the Chromium of a cloud computer"]
    fn live() {
        let inner = site(&[(
            "/",
            "<title>in</title><body>inside <script>window.secret = 7</script>",
        )]);
        let port = site(&[
            ("/", "<title>Home</title><body style='margin:0;height:4000px'><div style='position:fixed;top:0;width:100%;height:20px;background:#f00'></div><h1>Hello</h1><a id=pop href='/popup' target=_blank>open</a>"),
            ("/popup", "<title>Popup</title><button onclick='window.close()'>close</button>"),
            ("/gone", "<title>Gone</title>"),
        ]);
        let home = format!("http://localhost:{port}/");
        let started = Instant::now();
        let page = navigate("a", "a1", Some(&home)).unwrap();
        println!("first page in {} ms", started.elapsed().as_millis());
        assert_eq!(
            (page.url.as_str(), page.title.as_str(), page.complete),
            (home.as_str(), "Home", true)
        );
        assert_eq!(
            value("a1", "typeof window.__nyxsAgentRun + window.__nyxsNative"),
            "functionundefined"
        );
        assert!(navigate("a", "a1", Some("http://localhost:1/"))
            .unwrap_err()
            .contains("ERR_"));
        navigate("a", "a1", Some(&home)).unwrap();
        navigate("a", "a1", Some(&format!("{home}#there"))).unwrap();
        let doc = value("a1", "__nyxsDoc");
        assert!(navigate("a", "a1", None).unwrap().complete);
        assert_ne!(value("a1", "__nyxsDoc"), doc, "it didn't load again");

        // A picture is of what shows, also with the page scrolled.
        value("a1", "scrollTo(0, 1500)");
        let whole = shot("a", "a1", 1280, None).unwrap();
        assert_eq!(
            (whole.width, whole.height, whole.source_width),
            (1280, 800, 1280)
        );
        let close = shot("a", "a1", 1280, Some([0.0, 0.0, 400.0, 100.0])).unwrap();
        assert_eq!((close.width, close.height), (1200, 300));
        assert_eq!(value("a1", "scrollY"), 1500);
        // The bar at the top, fixed there, and nothing of it below.
        let pixel = |x: u32, y: u32| {
            let js = format!("window.at = null; {{ const i = new Image(); i.onload = () => {{ const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); window.at = [i.width, i.height, ...g.getImageData({x}, {y}, 1, 1).data.slice(0, 3)]; }}; i.src = 'data:image/jpeg;base64,{}'; }}", close.data);
            value("a1", &js);
            until("the picture can't be read", || !value("a1", "at").is_null());
            value("a1", "at")
        };
        let red = |v: &Value| v[2].as_i64() > Some(200) && v[3].as_i64() < Some(60);
        let (bar, below) = (pixel(600, 30), pixel(600, 150));
        assert_eq!((bar[0].as_i64(), bar[1].as_i64()), (Some(1200), Some(300)));
        assert!(red(&bar) && !red(&below), "{bar} {below}");
        assert!(Path::new(whole.path.as_deref().unwrap()).is_file());

        // A dialog doesn't stop the page, and is told of.
        assert_eq!(value("a1", "confirm('Sure?')"), true);
        let label = find("a1").unwrap().label().to_string();
        let said = crate::preview_cdp::with_net(&label, |n| n.take_console());
        assert!(
            json!(said)
                .to_string()
                .contains("(confirm), which was accepted: Sure?"),
            "{said:?}"
        );
        assert_eq!(
            value(
                "a1",
                "!!document.createElement('canvas').getContext('webgl')"
            ),
            true
        );

        // A frame of another origin, in the same process and in one of its own.
        for host in ["localhost", "127.0.0.1"] {
            let add = format!("document.body.innerHTML = '<iframe name=box src=\"http://{host}:{inner}/\"></iframe>'");
            value("a1", &add);
            let has = |f: &FrameEntry| {
                find("a1").unwrap().eval(Some(f.0), "window.secret", SHORT) == Ok(json!(7))
            };
            until(host, || find("a1").unwrap().frames().iter().any(has));
            let frames = find("a1").unwrap().frames();
            assert_eq!(
                (frames.len(), frames[0].1, frames[0].2.as_str()),
                (1, None, "box"),
                "{host}"
            );
        }

        // A window the page opens goes over it until it closes.
        navigate("a", "a1", Some(&home)).unwrap();
        for (method, params) in crate::preview_cdp::input_calls(&json!({ "kind": "click", "x": value("a1", "pop.getBoundingClientRect().x + 5"), "y": value("a1", "pop.getBoundingClientRect().y + 5") })).unwrap() {
            find("a1").unwrap().call_in("", method, &params, SHORT).unwrap();
        }
        until("no popup", || {
            find("a1").unwrap().is_popup() && value("a1", "document.title") == "Popup"
        });
        value("a1", "window.close()");
        until("the popup stayed", || !find("a1").unwrap().is_popup());
        assert_eq!(value("a1", "document.title"), "Home");

        // Cookies are of one chat, in all of its tabs.
        value("a1", "document.cookie = 'who=a'");
        navigate("a", "a2", Some(&home)).unwrap();
        navigate("b", "b1", Some(&home)).unwrap();
        assert_eq!(value("a2", "document.cookie"), "who=a");
        assert_eq!(value("b1", "document.cookie"), "");

        // It crashes, and the next page starts another.
        let first = state().browser.clone().unwrap();
        first.stop();
        until("it never ended", || {
            first.gone.load(Ordering::SeqCst) && find("a1").is_none()
        });
        until("its folder stayed", || !first.profile.exists());
        navigate("b", "b1", Some(&home)).unwrap();
        let second = state().browser.clone().unwrap();
        close_chat("a");
        assert!(find("b1").is_some());
        close_chat("b");
        until("the last tab didn't end it", || {
            second.gone.load(Ordering::SeqCst) && !second.profile.exists()
        });
        assert!(!shots_dir("a").exists());
    }
}
