//! One connection to a machine, with the helper running at the other end, over whatever carries
//! it (`link.rs`): requests go out as JSON lines and each answer is matched back by its id; process output and change
//! notices arrive as events and go to whoever registered for them.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::link::{Link, StartError, Wire};

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    pub version: String,
    pub protocol: u32,
    /// `linux`, `macos` or `windows`.
    pub os: String,
    pub arch: String,
    /// The user's home folder there, with forward slashes.
    pub home: String,
    pub shell: String,
    pub hostname: String,
    pub user: String,
    /// The helper hands its work to a daemon there: processes started with `keep` outlive this
    /// connection, and the next one attaches to them again (`procs::reattach`).
    #[serde(default)]
    pub daemon: bool,
    /// The helper opens terminals there (`procs::open_terminal`).
    #[serde(default)]
    pub pty: bool,
}

#[derive(Debug, Clone)]
pub struct RemoteError {
    pub kind: String,
    pub message: String,
}

impl RemoteError {
    pub fn new(kind: &str, message: impl Into<String>) -> Self {
        RemoteError {
            kind: kind.into(),
            message: message.into(),
        }
    }

    pub fn is_not_found(&self) -> bool {
        self.kind == "notFound"
    }
}

impl std::fmt::Display for RemoteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<RemoteError> for String {
    fn from(e: RemoteError) -> String {
        e.message
    }
}

pub enum ProcEvent {
    Out { stderr: bool, data: Vec<u8> },
    Exit { code: Option<i32> },
}

type Reply = Result<Value, RemoteError>;
pub type ProcHandler = Box<dyn FnMut(ProcEvent) + Send>;
type WatchHandler = Arc<dyn Fn() + Send + Sync>;

/// Waits for a machine with `wait`. A command waits on one of the app's runtime threads, and a few
/// of them at once, while a machine is slow or wakes up, left none for the rest of the app, not
/// even to read a local file: this one's other work goes to another thread meanwhile.
pub fn waiting<T>(wait: impl FnOnce() -> T) -> T {
    tokio::task::block_in_place(wait)
}

/// Who gets a remote process's output, and how far it got: a kept process's next connection
/// asks for what came after `seq`.
pub struct ProcEntry {
    pub handler: ProcHandler,
    pub keep: bool,
    pub seq: u64,
}

type Procs = Arc<Mutex<HashMap<String, ProcEntry>>>;

/// What a connection that ended leaves.
pub struct Lost {
    /// The kept processes still running on the machine.
    pub kept: Vec<(String, ProcEntry)>,
    /// The machine went to sleep, instead of the connection breaking (`Wire::fell_asleep`).
    pub asleep: bool,
}

type OnLost = Box<dyn FnOnce(Lost) + Send>;

pub struct Conn {
    pub info: HostInfo,
    out: Mutex<Box<dyn Write + Send>>,
    wire: Arc<dyn Wire>,
    pending: Arc<Mutex<HashMap<u64, mpsc::Sender<Reply>>>>,
    procs: Procs,
    watches: Arc<Mutex<HashMap<String, WatchHandler>>>,
    next: AtomicU64,
    alive: Arc<AtomicBool>,
    /// Set from `hello`: kept processes outlive a lost connection (see `HostInfo::daemon`).
    daemon: Arc<AtomicBool>,
    /// Closed on purpose (the user disconnected, Nyxs quit): kept processes aren't waited for.
    closing: Arc<AtomicBool>,
}

impl Conn {
    /// Waits for the helper at the other end of `link` to say it's ready.
    /// `on_lost` gets the kept processes still running on the machine when the connection was
    /// lost (not closed on purpose) and the helper has a daemon: they wait for the next one.
    pub fn start(link: Link, protocol: u32, on_lost: OnLost) -> Result<Arc<Conn>, StartError> {
        let Link {
            reader,
            writer,
            wire,
        } = link;
        // The first JSON line is the helper's `ready`. Anything a login script prints before
        // it is skipped.
        let (ready_tx, ready_rx) = mpsc::channel::<Option<Value>>();
        let pending: Arc<Mutex<HashMap<u64, mpsc::Sender<Reply>>>> = Default::default();
        let procs: Procs = Default::default();
        let watches: Arc<Mutex<HashMap<String, WatchHandler>>> = Default::default();
        let alive = Arc::new(AtomicBool::new(true));
        let daemon = Arc::new(AtomicBool::new(false));
        let closing = Arc::new(AtomicBool::new(false));
        {
            let pending = pending.clone();
            let procs = procs.clone();
            let watches = watches.clone();
            let alive = alive.clone();
            let daemon = daemon.clone();
            let closing = closing.clone();
            let wire = wire.clone();
            std::thread::spawn(move || {
                read_loop(reader, ready_tx, &pending, &procs, &watches);
                alive.store(false, Ordering::Release);
                let waiting: Vec<_> = pending
                    .lock()
                    .map(|mut p| p.drain().collect())
                    .unwrap_or_default();
                for (_, tx) in waiting {
                    let _ = tx.send(Err(RemoteError::new(
                        "disconnected",
                        "The connection to the remote machine was lost.",
                    )));
                }
                let entries: Vec<(String, ProcEntry)> = procs
                    .lock()
                    .map(|mut p| p.drain().collect())
                    .unwrap_or_default();
                let wait_for_them =
                    daemon.load(Ordering::Acquire) && !closing.load(Ordering::Acquire);
                let (kept, ended): (Vec<_>, Vec<_>) = entries
                    .into_iter()
                    .partition(|(_, e)| wait_for_them && e.keep);
                for (_, mut e) in ended {
                    (e.handler)(ProcEvent::Exit { code: None });
                }
                on_lost(Lost {
                    kept,
                    asleep: wire.fell_asleep(),
                });
            });
        }

        // 45 s for the helper to start, not counting the time the user spends on a password
        // dialog for this machine.
        let ready = {
            let mut waited = Duration::ZERO;
            loop {
                match ready_rx.recv_timeout(Duration::from_secs(1)) {
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        if !wire.waits_for_user() {
                            waited += Duration::from_secs(1);
                        }
                        if waited < Duration::from_secs(45) {
                            continue;
                        }
                        break Err(mpsc::RecvTimeoutError::Timeout);
                    }
                    other => break other,
                }
            }
        };
        let ready = match ready {
            Ok(Some(v)) => v,
            other => {
                wire.close();
                return Err(wire.start_error(other.is_err()));
            }
        };
        let theirs = ready.get("protocol").and_then(Value::as_u64).unwrap_or(0) as u32;
        if theirs != protocol {
            wire.close();
            return Err(StartError::NoHelper(format!(
                "helper protocol {theirs}, expected {protocol}"
            )));
        }

        let mut conn = Conn {
            info: HostInfo::default(),
            out: Mutex::new(writer),
            wire,
            pending,
            procs,
            watches,
            next: AtomicU64::new(1),
            alive,
            daemon,
            closing,
        };
        let hello = conn
            .call("hello", json!({}), Some(Duration::from_secs(20)))
            .map_err(|e| StartError::Failed(RemoteError::new("ssh", e.message)))?;
        conn.info = serde_json::from_value(hello).unwrap_or_default();
        conn.daemon.store(conn.info.daemon, Ordering::Release);
        Ok(Arc::new(conn))
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    /// Sends a request and waits for its answer. `None` waits as long as it takes (a command
    /// with its own timeout); otherwise a silent machine fails the call after `timeout`.
    pub fn call(&self, op: &str, params: Value, timeout: Option<Duration>) -> Reply {
        if !self.is_alive() {
            return Err(RemoteError::new(
                "disconnected",
                "The connection to the remote machine was lost.",
            ));
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, tx);
        if self.send(Some(id), op, params).is_err() {
            self.pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id);
            return Err(RemoteError::new(
                "disconnected",
                "The connection to the remote machine was lost.",
            ));
        }
        let answer = waiting(|| match timeout {
            Some(t) => rx.recv_timeout(t).map_err(|_| ()),
            None => rx.recv().map_err(|_| ()),
        });
        match answer {
            Ok(reply) => reply,
            Err(()) => {
                self.pending
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&id);
                Err(RemoteError::new(
                    "timeout",
                    format!("The remote machine didn't answer `{op}` in time."),
                ))
            }
        }
    }

    /// Writes a request. Without an `id` nobody waits for its answer, and the helper gives none.
    fn send(&self, id: Option<u64>, op: &str, params: Value) -> std::io::Result<()> {
        let mut req = match params {
            Value::Object(m) => m,
            _ => serde_json::Map::new(),
        };
        if let Some(id) = id {
            req.insert("id".into(), json!(id));
        }
        req.insert("op".into(), json!(op));
        let line = Value::Object(req).to_string();
        let mut out = self.out.lock().unwrap_or_else(|e| e.into_inner());
        out.write_all(line.as_bytes())?;
        out.write_all(b"\n")?;
        out.flush()
    }

    /// Sends a request without waiting for it to be done: a key typed in a terminal, which
    /// would otherwise take a trip to the machine and back before the next one could go.
    pub fn tell(&self, op: &str, params: Value) {
        if self.is_alive() {
            let _ = self.send(None, op, params);
        }
    }

    /// Sends `proc_id`'s output to `handler`. With `keep`, a lost connection hands it on to
    /// the next one instead of ending it (see `start`).
    pub fn on_proc(&self, proc_id: &str, handler: ProcHandler, keep: bool) {
        self.adopt(
            proc_id,
            ProcEntry {
                handler,
                keep,
                seq: 0,
            },
        );
    }

    /// Takes over a kept process's handler from a lost connection.
    pub fn adopt(&self, proc_id: &str, entry: ProcEntry) {
        self.procs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(proc_id.to_string(), entry);
    }

    /// Gives back the handler of a process this connection couldn't attach to.
    pub fn take_proc(&self, proc_id: &str) -> Option<ProcEntry> {
        self.procs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(proc_id)
    }

    /// The kept processes this connection follows.
    pub fn kept_procs(&self) -> Vec<String> {
        self.procs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|(_, e)| e.keep)
            .map(|(id, _)| id.clone())
            .collect()
    }

    pub fn drop_proc(&self, proc_id: &str) {
        self.procs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(proc_id);
    }

    pub fn on_watch(&self, watch_id: &str, handler: WatchHandler) {
        self.watches
            .lock()
            .unwrap()
            .insert(watch_id.to_string(), handler);
    }

    pub fn drop_watch(&self, watch_id: &str) {
        self.watches
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(watch_id);
    }

    /// The connection drops as it would when the network goes: not closed on purpose.
    #[cfg(test)]
    pub fn drop_link(&self) {
        self.wire.close();
    }

    /// The user did something on the machine (see `super::user_acted`).
    pub fn user_active(&self) {
        self.wire.user_active();
    }

    /// Ends the connection on purpose: nothing it followed waits for another one.
    pub fn close(&self) {
        self.closing.store(true, Ordering::Release);
        self.wire.close();
    }
}

impl Drop for Conn {
    fn drop(&mut self) {
        self.close();
    }
}

fn read_loop<R: Read>(
    stdout: R,
    ready_tx: mpsc::Sender<Option<Value>>,
    pending: &Mutex<HashMap<u64, mpsc::Sender<Reply>>>,
    procs: &Mutex<HashMap<String, ProcEntry>>,
    watches: &Mutex<HashMap<String, WatchHandler>>,
) {
    let mut ready_tx = Some(ready_tx);
    let mut reader = BufReader::with_capacity(256 * 1024, stdout);
    let mut raw = Vec::new();
    loop {
        raw.clear();
        // Bytes, not text: a login script's greeting in another encoding is just a line to
        // skip, where `lines()` took it for the end of the connection.
        match reader.read_until(b'\n', &mut raw) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let line = String::from_utf8_lossy(&raw);
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        if let Some(id) = v.get("id").and_then(Value::as_u64) {
            let tx = pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id);
            if let Some(tx) = tx {
                let reply = match v.get("err").and_then(Value::as_str) {
                    Some(msg) => Err(RemoteError::new(
                        v.get("kind").and_then(Value::as_str).unwrap_or("error"),
                        msg,
                    )),
                    None => Ok(v.get("ok").cloned().unwrap_or(Value::Null)),
                };
                let _ = tx.send(reply);
            }
            continue;
        }
        match v.get("ev").and_then(Value::as_str) {
            Some("ready") => {
                if let Some(tx) = ready_tx.take() {
                    let _ = tx.send(Some(v));
                }
            }
            Some("out") => {
                let Some(id) = v.get("proc").and_then(Value::as_str) else {
                    continue;
                };
                let data = v
                    .get("data")
                    .and_then(Value::as_str)
                    .and_then(|d| base64::engine::general_purpose::STANDARD.decode(d).ok())
                    .unwrap_or_default();
                let stderr = v.get("stream").and_then(Value::as_str) == Some("stderr");
                if let Some(e) = procs.lock().unwrap_or_else(|e| e.into_inner()).get_mut(id) {
                    // A helper from before `seq` sends none: such a process is never kept.
                    if let Some(seq) = v.get("seq").and_then(Value::as_u64) {
                        e.seq = e.seq.max(seq);
                    }
                    (e.handler)(ProcEvent::Out { stderr, data });
                }
            }
            Some("exit") => {
                let Some(id) = v.get("proc").and_then(Value::as_str) else {
                    continue;
                };
                let code = v.get("code").and_then(Value::as_i64).map(|c| c as i32);
                let entry = procs.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
                if let Some(mut e) = entry {
                    (e.handler)(ProcEvent::Exit { code });
                }
            }
            Some("changed") => {
                let Some(id) = v.get("watch").and_then(Value::as_str) else {
                    continue;
                };
                let h = watches
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get(id)
                    .cloned();
                if let Some(h) = h {
                    h();
                }
            }
            _ => {}
        }
    }
    if let Some(tx) = ready_tx.take() {
        let _ = tx.send(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_that_isnt_utf8_doesnt_end_the_connection() {
        // A login script greeting in Latin-1 before the helper starts, then its answers.
        let mut wire = b"Bienvenido a la m\xe1quina\n".to_vec();
        wire.extend_from_slice(b"{\"ev\":\"ready\",\"protocol\":1}\n");
        wire.extend_from_slice(b"{\"id\":7,\"ok\":\"caf\xe9\"}\n");
        wire.extend_from_slice(b"{\"id\":8,\"ok\":42}\n");
        let (ready_tx, ready_rx) = mpsc::channel();
        let pending: Mutex<HashMap<u64, mpsc::Sender<Reply>>> = Default::default();
        let (tx7, rx7) = mpsc::channel();
        let (tx8, rx8) = mpsc::channel();
        pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(7, tx7);
        pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(8, tx8);
        read_loop(
            std::io::Cursor::new(wire),
            ready_tx,
            &pending,
            &Default::default(),
            &Default::default(),
        );
        assert!(ready_rx.recv().unwrap().is_some());
        // A reply with a stray byte still arrives, with the byte replaced.
        assert_eq!(rx7.recv().unwrap().unwrap(), json!("caf\u{fffd}"));
        assert_eq!(rx8.recv().unwrap().unwrap(), json!(42));
    }
}
