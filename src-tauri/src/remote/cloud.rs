//! The way to the account's cloud computer (docs/nube-spec.md): a WebSocket to the Nyxs server,
//! which joins it to one the computer opens from its side. Once joined, its binary frames are the
//! helper's protocol, as `ssh` would carry it; text frames are between the app and the server:
//!
//! - server -> app: `{"type":"state","state":…,"detail":…,"progress":…}` while the computer
//!   wakes, then `{"type":"ready"}`;
//! - app -> server: `{"type":"activity"}` when the user did something there.
//!
//! The built-in browser's connections to the computer's ports go over a second WebSocket
//! (`?kind=tunnel`), whose binary frames are `mux.rs`'s (see `cloud_tunnel.rs`).
//!
//! The computer sleeps when nobody uses it. Only what the user does wakes it (`wake=1`): the
//! app's own connections, after a cut or for a poll, leave one asleep as it is.

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, watch};
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::{Bytes, Error as WsError, Message};
use tokio_tungstenite::{
    connect_async_tls_with_config, Connector, MaybeTlsStream, WebSocketStream,
};

use super::conn::RemoteError;
use super::link::{too_slow, Link, StartError, Wire};
use super::mux;

/// The Nyxs server, as `AUTH_BASE` in `src/lib/auth.ts`. `NYXS_API_BASE` points a test or a local
/// server's developer somewhere else.
const API_BASE: &str = "https://api.nyxs.dev";
/// Where the interface keeps the account's session (`SESSION_ACCOUNT` in `src/lib/auth.ts`).
const SESSION_SECRET: &str = "auth:session";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
/// The server pings every 30 s: after three of them missed, the connection is dead (a laptop
/// that slept, a network that went).
const SILENCE: Duration = Duration::from_secs(95);
const SEND_TIMEOUT: Duration = Duration::from_secs(60);
/// The biggest frame sent, under what the server takes (1 MB).
const FRAME: usize = 256 * 1024;
/// What can wait to be sent before a writer is held back.
const MAX_QUEUED: usize = 4 * 1024 * 1024;
/// Frames received and not read yet, before the server is held back.
const MAX_UNREAD: usize = 64;
/// The server writes the activity down this often at most, so more of it is wasted.
const ACTIVITY_EVERY: Duration = Duration::from_secs(20);

/// Close codes of the server (`server-rs/src/cloud/link.rs`).
const SESSION_ENDED: u16 = 4401;
const ASLEEP: u16 = 4409;
const WAKE_FAILED: u16 = 4503;
const TOO_LONG: u16 = 4504;

/// `RemoteError::kind` of a computer that is asleep: nothing failed.
pub const KIND_ASLEEP: &str = "asleep";
/// There's no session to connect with: trying again changes nothing until the user signs in.
pub const KIND_SIGNED_OUT: &str = "signedOut";

/// Where a wake is, for the interface.
pub struct Step<'a> {
    /// `waking` or `restoring` (its disk comes back from the archive, which can take minutes).
    pub state: &'static str,
    /// Why it isn't awake yet, in the server's word (`box_full`).
    pub detail: Option<&'a str>,
    /// How much of the disk is back, 0 to 100.
    pub progress: Option<u64>,
}

/// Everything that reads or writes the cloud's connections runs here, apart from the app's own
/// runtime: its threads are blocked by the very commands that wait for an answer, and a window
/// with a few panels open has enough of them to leave nobody to read it.
pub fn runtime() -> &'static tokio::runtime::Runtime {
    static R: std::sync::OnceLock<tokio::runtime::Runtime> = std::sync::OnceLock::new();
    R.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("nyxs-cloud")
            .enable_all()
            .build()
            .expect("the cloud's runtime")
    })
}

type Socket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

#[derive(Clone)]
pub struct Target {
    /// `https://api.nyxs.dev`, or `http://` for a local server.
    pub base: String,
    pub token: String,
}

fn signed_out() -> RemoteError {
    RemoteError::new(
        KIND_SIGNED_OUT,
        "Sign in to Nyxs to use your cloud computer.",
    )
}

/// The account a session token is for (its `uid`), read without checking its signature: only to
/// tell one account's session from another's.
fn account_of(token: &str) -> Option<String> {
    use base64::Engine;
    let body = token.split('.').nth(1)?;
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(body.trim_end_matches('='))
        .ok()?;
    match serde_json::from_slice::<Value>(&raw).ok()?.get("uid")? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// The server and the session to reach the computer of the account in use. Read on each dial: the
/// interface renews the session meanwhile.
pub fn target() -> Result<Target, RemoteError> {
    #[cfg(test)]
    if let Some(t) = tests::target() {
        return Ok(t);
    }
    let app = super::app().ok_or_else(signed_out)?;
    let token = crate::agent::secret_get(app, SESSION_SECRET)
        .map_err(|e| RemoteError::new(KIND_SIGNED_OUT, e))?
        .filter(|t| !t.is_empty())
        .ok_or_else(signed_out)?;
    // Another window may have signed in to another account: its computer isn't this one's.
    if let (Some(uid), Some(current)) = (account_of(&token), crate::agent::current_account()) {
        if uid != current {
            return Err(signed_out());
        }
    }
    let base = std::env::var("NYXS_API_BASE")
        .ok()
        .filter(|b| !b.is_empty())
        .unwrap_or_else(|| API_BASE.to_string());
    Ok(Target { base, token })
}

/// `Step::state` for a state of the server's.
fn step_of(state: &str) -> &'static str {
    match state {
        "archived" | "archiving" | "restoring" => "restoring",
        _ => "waking",
    }
}

/// Why the server closed before joining the two ends. `detail` is the last one it gave.
fn refused(code: Option<u16>, wake: bool, detail: Option<&str>) -> RemoteError {
    match code {
        // Without asking to wake it, one that sleeps after a failed wake is just asleep.
        Some(ASLEEP) => asleep(),
        Some(SESSION_ENDED) => signed_out(),
        Some(WAKE_FAILED) if !wake => asleep(),
        Some(WAKE_FAILED) => RemoteError::new(
            if detail == Some("disk_missing") {
                "diskMissing"
            } else {
                "wakeFailed"
            },
            format!(
                "Your cloud computer couldn't start ({}).",
                detail.unwrap_or("no reason given")
            ),
        ),
        Some(TOO_LONG) => {
            RemoteError::new("timeout", "Your cloud computer took too long to start.")
        }
        _ => RemoteError::new(
            "disconnected",
            "The connection to your cloud computer was lost while it opened.",
        ),
    }
}

pub fn asleep() -> RemoteError {
    RemoteError::new(KIND_ASLEEP, "Your cloud computer is asleep.")
}

fn not_connected(e: WsError) -> RemoteError {
    let WsError::Http(res) = e else {
        return RemoteError::new("unreachable", format!("Couldn't reach the Nyxs cloud: {e}"));
    };
    match res.status().as_u16() {
        401 => signed_out(),
        403 | 404 => RemoteError::new(
            "unavailable",
            "This account has no cloud computer available.",
        ),
        429 => RemoteError::new(
            "busy",
            "Too many connections to your cloud computer at once. Try again in a moment.",
        ),
        status => RemoteError::new(
            "unreachable",
            format!("The Nyxs cloud answered {status}. Try again in a moment."),
        ),
    }
}

/// None is the library's own TLS, with the web's certificate authorities.
fn connector() -> Option<Connector> {
    #[cfg(test)]
    return tests::connector();
    #[cfg(not(test))]
    None
}

/// What the computer puts at its end of a connection.
#[derive(Clone, Copy, PartialEq)]
enum End {
    Helper,
    Tunnel,
}

/// Connects and waits until the server has joined both ends, which takes as long as the computer
/// needs to wake (minutes when its disk is restored). `on_state` gets each step; the wait ends
/// when `wanted` says nobody wants the connection any more.
async fn join(
    target: &Target,
    end: End,
    wake: bool,
    on_state: &(dyn Fn(Step) + Send + Sync),
    wanted: &(dyn Fn() -> bool + Send + Sync),
) -> Result<Socket, RemoteError> {
    let url = format!(
        "{}/api/cloud/machine/connect{}",
        target.base.trim_end_matches('/').replacen("http", "ws", 1),
        match (end, wake) {
            (End::Helper, true) => "?wake=1",
            (End::Helper, false) => "",
            (End::Tunnel, _) => "?kind=tunnel",
        }
    );
    let mut request = url
        .into_client_request()
        .map_err(|e| RemoteError::new("unreachable", e.to_string()))?;
    request.headers_mut().insert(
        "Authorization",
        HeaderValue::from_str(&format!("Bearer {}", target.token)).map_err(|_| signed_out())?,
    );
    let (mut socket, _) = timeout(
        CONNECT_TIMEOUT,
        connect_async_tls_with_config(request, None, true, connector()),
    )
    .await
    .map_err(|_| RemoteError::new("unreachable", "The Nyxs cloud didn't answer in time."))?
    .map_err(not_connected)?;

    let mut heard = Instant::now();
    let mut detail: Option<String> = None;
    loop {
        let msg = match timeout(Duration::from_secs(1), socket.next()).await {
            Err(_) if !wanted() => return Err(refused(None, wake, None)),
            Err(_) if heard.elapsed() > SILENCE => return Err(refused(None, wake, None)),
            Err(_) => continue,
            Ok(Some(Ok(msg))) => msg,
            Ok(Some(Err(_)) | None) => return Err(refused(None, wake, None)),
        };
        heard = Instant::now();
        match msg {
            Message::Text(t) => {
                let v: Value = serde_json::from_str(&t).unwrap_or_default();
                match v["type"].as_str() {
                    Some("ready") => return Ok(socket),
                    Some("state") => {
                        detail = v["detail"].as_str().map(str::to_string);
                        on_state(Step {
                            state: step_of(v["state"].as_str().unwrap_or("")),
                            detail: detail.as_deref(),
                            progress: v["progress"].as_u64(),
                        });
                    }
                    _ => {}
                }
            }
            Message::Close(frame) => {
                let code = frame.map(|f| u16::from(f.code));
                return Err(refused(code, wake, detail.as_deref()));
            }
            _ => {}
        }
    }
}

enum Out {
    Bytes(Vec<u8>),
    Text(&'static str),
}

/// What both ends of an open connection share with its two tasks.
struct CloudWire {
    out: mpsc::UnboundedSender<Out>,
    /// Bytes given to `out` and not sent yet.
    queued: Mutex<usize>,
    sent: Condvar,
    open: AtomicBool,
    stop: watch::Sender<bool>,
    /// The code the server closed with, 0 until it does.
    closed_with: AtomicU16,
    active_at: Mutex<Option<Instant>>,
}

impl CloudWire {
    /// Nothing more goes out: a writer waiting for room fails instead.
    fn ended(&self) {
        // Under the lock, so a writer about to wait can't miss it.
        let _queued = self.queued.lock().unwrap_or_else(|e| e.into_inner());
        self.open.store(false, Ordering::Release);
        self.sent.notify_all();
    }

    fn send(&self, chunk: Vec<u8>) -> std::io::Result<()> {
        let gone = || std::io::Error::from(std::io::ErrorKind::BrokenPipe);
        let mut queued = self.queued.lock().unwrap_or_else(|e| e.into_inner());
        while *queued >= MAX_QUEUED && self.open.load(Ordering::Acquire) {
            queued = self.sent.wait(queued).unwrap_or_else(|e| e.into_inner());
        }
        if !self.open.load(Ordering::Acquire) {
            return Err(gone());
        }
        *queued += chunk.len();
        self.out.send(Out::Bytes(chunk)).map_err(|_| gone())
    }
}

impl Wire for CloudWire {
    fn close(&self) {
        self.stop.send_replace(true);
        self.ended();
    }

    fn start_error(&self, timed_out: bool) -> StartError {
        StartError::Failed(match self.closed_with.load(Ordering::Acquire) {
            ASLEEP => asleep(),
            SESSION_ENDED => signed_out(),
            _ if timed_out => too_slow(""),
            _ => refused(None, false, None),
        })
    }

    fn fell_asleep(&self) -> bool {
        self.closed_with.load(Ordering::Acquire) == ASLEEP
    }

    fn user_active(&self) {
        let mut at = self.active_at.lock().unwrap_or_else(|e| e.into_inner());
        if at.is_none_or(|at| at.elapsed() >= ACTIVITY_EVERY) {
            *at = Some(Instant::now());
            let _ = self.out.send(Out::Text(r#"{"type":"activity"}"#));
        }
    }
}

struct FrameReader {
    frames: mpsc::Receiver<Bytes>,
    buf: Bytes,
}

impl Read for FrameReader {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        while self.buf.is_empty() {
            match self.frames.blocking_recv() {
                Some(frame) => self.buf = frame,
                None => return Ok(0),
            }
        }
        let n = out.len().min(self.buf.len());
        out[..n].copy_from_slice(&self.buf.split_to(n));
        Ok(n)
    }
}

struct FrameWriter {
    wire: Arc<CloudWire>,
    buf: Vec<u8>,
}

impl Write for FrameWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        let n = data.len().min(FRAME - self.buf.len());
        self.buf.extend_from_slice(&data[..n]);
        if self.buf.len() == FRAME {
            self.flush()?;
        }
        Ok(n)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        if self.buf.is_empty() {
            return Ok(());
        }
        self.wire.send(std::mem::take(&mut self.buf))
    }
}

async fn receive(
    mut socket: SplitStream<Socket>,
    frames: mpsc::Sender<Bytes>,
    wire: Arc<CloudWire>,
    mut stop: watch::Receiver<bool>,
) {
    let read = async {
        loop {
            match timeout(SILENCE, socket.next()).await {
                Ok(Some(Ok(Message::Binary(b)))) => {
                    if frames.send(b).await.is_err() {
                        break;
                    }
                }
                Ok(Some(Ok(Message::Close(frame)))) => {
                    let code = frame.map_or(0, |f| u16::from(f.code));
                    wire.closed_with.store(code, Ordering::Release);
                    break;
                }
                // Pings are answered by the library as it reads on.
                Ok(Some(Ok(_))) => {}
                Ok(Some(Err(_)) | None) | Err(_) => break,
            }
        }
    };
    tokio::select! {
        _ = read => {}
        _ = stop.wait_for(|s| *s) => {}
    }
    wire.stop.send_replace(true);
    wire.ended();
}

async fn transmit(
    mut socket: SplitSink<Socket, Message>,
    mut out: mpsc::UnboundedReceiver<Out>,
    wire: Arc<CloudWire>,
    mut stop: watch::Receiver<bool>,
) {
    let write = async {
        while let Some(next) = out.recv().await {
            let (msg, len) = match next {
                Out::Bytes(b) => {
                    let len = b.len();
                    (Message::Binary(b.into()), len)
                }
                Out::Text(t) => (Message::text(t), 0),
            };
            if !matches!(timeout(SEND_TIMEOUT, socket.send(msg)).await, Ok(Ok(()))) {
                break;
            }
            *wire.queued.lock().unwrap_or_else(|e| e.into_inner()) -= len;
            wire.sent.notify_all();
        }
    };
    tokio::select! {
        _ = write => {}
        _ = stop.wait_for(|s| *s) => {}
    }
    wire.stop.send_replace(true);
    wire.ended();
    let _ = timeout(Duration::from_secs(2), socket.close()).await;
}

/// The connection to the account's computer, joined and ready for `Conn`. Blocks while it wakes,
/// so it has a thread of its own (`super::connect`).
pub fn open(
    wake: bool,
    on_state: &(dyn Fn(Step) + Send + Sync),
    wanted: &(dyn Fn() -> bool + Send + Sync),
) -> Result<Link, RemoteError> {
    let target = target()?;
    let socket = runtime().block_on(join(&target, End::Helper, wake, on_state, wanted))?;
    let (sink, stream) = socket.split();
    let (out, outgoing) = mpsc::unbounded_channel();
    let (frames, received) = mpsc::channel(MAX_UNREAD);
    let (stop, stopped) = watch::channel(false);
    let wire = Arc::new(CloudWire {
        out,
        queued: Mutex::new(0),
        sent: Condvar::new(),
        open: AtomicBool::new(true),
        stop,
        closed_with: AtomicU16::new(0),
        // Waking it counted as activity already.
        active_at: Mutex::new(wake.then(Instant::now)),
    });
    runtime().spawn(receive(stream, frames, wire.clone(), stopped.clone()));
    runtime().spawn(transmit(sink, outgoing, wire.clone(), stopped));
    Ok(Link {
        reader: Box::new(FrameReader {
            frames: received,
            buf: Bytes::new(),
        }),
        writer: Box::new(FrameWriter {
            wire: wire.clone(),
            buf: Vec::new(),
        }),
        wire,
    })
}

/// The second connection, for the browser's. It closes when dropped.
pub struct Tunnel {
    pub client: mux::Client,
    running: tokio::task::AbortHandle,
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        self.running.abort();
    }
}

/// Opens the connection for the computer's ports, on `runtime`. It leaves an asleep computer
/// asleep.
pub async fn tunnel(wanted: &(dyn Fn() -> bool + Send + Sync)) -> Result<Tunnel, RemoteError> {
    // The keychain can take its time.
    let target = tokio::task::spawn_blocking(target)
        .await
        .map_err(|e| RemoteError::new("unreachable", e.to_string()))??;
    let socket = join(&target, End::Tunnel, false, &|_| {}, wanted).await?;
    let (ours, theirs) = tokio::io::duplex(FRAME);
    tokio::spawn(carry(socket, theirs));
    let (input, output) = tokio::io::split(ours);
    let (client, run) = timeout(CONNECT_TIMEOUT, mux::Client::start(input, output))
        .await
        .map_err(|_| too_slow(""))?
        .map_err(|e| {
            RemoteError::new(
                "unsupported",
                format!(
                    "Your cloud computer can't open its ports here ({e}). Restart it to update it."
                ),
            )
        })?;
    let running = tokio::spawn(run).abort_handle();
    Ok(Tunnel { client, running })
}

/// Passes a connection's bytes between its WebSocket and `pipe`, until either ends.
async fn carry<S>(socket: WebSocketStream<S>, pipe: tokio::io::DuplexStream)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let (mut sink, mut stream) = socket.split();
    let (mut from, mut to) = tokio::io::split(pipe);
    let down = async {
        while let Ok(Some(Ok(msg))) = timeout(SILENCE, stream.next()).await {
            match msg {
                Message::Binary(b) => {
                    if to.write_all(&b).await.is_err() {
                        break;
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
    };
    let up = async {
        let mut buf = vec![0u8; FRAME];
        while let Ok(n @ 1..) = from.read(&mut buf).await {
            let msg = Message::binary(buf[..n].to_vec());
            if !matches!(timeout(SEND_TIMEOUT, sink.send(msg)).await, Ok(Ok(()))) {
                break;
            }
        }
    };
    tokio::select! {
        _ = down => {}
        _ = up => {}
    }
    let _ = timeout(Duration::from_secs(2), sink.close()).await;
}

#[cfg(test)]
pub(super) mod tests {
    use std::net::{TcpListener, TcpStream};
    use std::sync::MutexGuard;

    use base64::Engine;
    use serde_json::json;
    use tungstenite::handshake::server::{ErrorResponse, Request, Response};
    use tungstenite::protocol::CloseFrame;

    use super::super::uri::CLOUD_HOST;
    use super::super::{conn, disconnect, existing, procs, tunnel, user_acted, wake, Conn};
    use super::*;

    static TARGET: Mutex<Option<Target>> = Mutex::new(None);
    static TLS: Mutex<Option<Connector>> = Mutex::new(None);

    pub fn connector() -> Option<Connector> {
        TLS.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn target() -> Option<Target> {
        TARGET.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// What the server and the computer behind it do, and what the app asked of them.
    #[derive(Default)]
    struct World {
        awake: bool,
        /// The wake fails with this detail.
        broken: Option<&'static str>,
        /// The wake doesn't end while this is set.
        stuck: bool,
        /// Connections the app left while `stuck`.
        left: usize,
        /// Refuses the connection with this status.
        http: Option<u16>,
        /// Ends the open connections: with this close code, or by cutting the line with 0.
        end: Option<u16>,
        /// Whether each dial asked to wake it.
        dials: Vec<bool>,
        activity: usize,
        /// The `after` of each `procAttach`.
        attached: Vec<u64>,
        killed: usize,
        /// How many times the connection for its ports was asked for.
        tunnels: usize,
        /// What cuts each of them.
        cut: Vec<tokio::task::AbortHandle>,
        /// Its image is from before tunnels: it starts the helper whatever it's asked.
        old: bool,
        biggest_frame: usize,
    }

    /// A Nyxs server with one cloud computer, whose helper knows a handful of requests.
    struct Server {
        world: Arc<Mutex<World>>,
        _one_at_a_time: MutexGuard<'static, ()>,
    }

    impl Server {
        fn start(world: World) -> Server {
            static ONE: Mutex<()> = Mutex::new(());
            let one = ONE.lock().unwrap_or_else(|e| e.into_inner());
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            *TARGET.lock().unwrap_or_else(|e| e.into_inner()) = Some(Target {
                base,
                token: "session".into(),
            });
            disconnect(CLOUD_HOST);
            let world = Arc::new(Mutex::new(world));
            let shared = world.clone();
            std::thread::spawn(move || {
                for stream in listener.incoming().map_while(Result::ok) {
                    let world = shared.clone();
                    std::thread::spawn(move || serve(stream, world));
                }
            });
            Server {
                world,
                _one_at_a_time: one,
            }
        }

        fn world(&self) -> MutexGuard<'_, World> {
            self.world.lock().unwrap_or_else(|e| e.into_inner())
        }

        fn dials(&self) -> Vec<bool> {
            self.world().dials.clone()
        }
    }

    impl Drop for Server {
        fn drop(&mut self) {
            disconnect(CLOUD_HOST);
            *TARGET.lock().unwrap_or_else(|e| e.into_inner()) = None;
            *TLS.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
    }

    /// For the live tests too: the server and the session the environment names, for the rest of
    /// the run. Never the keychain's, which is the user's.
    pub fn real_server() {
        *TARGET.lock().unwrap_or_else(|e| e.into_inner()) = Some(Target {
            base: std::env::var("NYXS_API_BASE").expect("NYXS_API_BASE"),
            token: std::env::var("NYXS_CLOUD_TEST_TOKEN").expect("NYXS_CLOUD_TEST_TOKEN"),
        });
    }

    /// For the live tests (`remote::live`): an awake cloud computer whose helper is the real one
    /// of `ssh_host`, so they run over this connection instead of ssh. For the rest of the run.
    pub fn bridge_to(ssh_host: &str) {
        super::super::info(ssh_host).expect("the bridge's own machine");
        let target = super::super::install::known_target(ssh_host).unwrap();
        let command = super::super::install::helper_command(&target).unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        *TARGET.lock().unwrap_or_else(|e| e.into_inner()) = Some(Target {
            base: format!("http://{}", listener.local_addr().unwrap()),
            token: "session".into(),
        });
        let host = ssh_host.to_string();
        std::thread::spawn(move || {
            for stream in listener.incoming().map_while(Result::ok) {
                let (host, command) = (host.clone(), command.clone());
                std::thread::spawn(move || bridge(stream, &host, &command));
            }
        });
    }

    // The type tungstenite's callback asks for.
    #[allow(clippy::result_large_err)]
    fn bridge(stream: TcpStream, host: &str, command: &str) {
        let mut command = command.to_string();
        let mut ws = tungstenite::accept_hdr(stream, |req: &Request, res: Response| {
            if req.uri().query() == Some("kind=tunnel") {
                command = command.replace(" serve", " tunnel");
            }
            Ok(res)
        })
        .unwrap();
        let Link {
            mut reader,
            mut writer,
            wire,
        } = super::super::link::ssh_link(host, &command).unwrap();
        ws.send(Message::text(r#"{"type":"ready"}"#)).unwrap();
        ws.get_ref()
            .set_read_timeout(Some(Duration::from_millis(5)))
            .unwrap();
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            let mut buf = vec![0u8; FRAME];
            while let Ok(n @ 1..) = reader.read(&mut buf) {
                if tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        loop {
            while let Ok(out) = rx.try_recv() {
                if ws.send(Message::binary(out)).is_err() {
                    return wire.close();
                }
            }
            match ws.read() {
                Ok(Message::Binary(b)) => {
                    let sent = writer.write_all(&b).and_then(|_| writer.flush());
                    if sent.is_err() {
                        return wire.close();
                    }
                }
                Ok(_) => {}
                Err(tungstenite::Error::Io(e)) if quiet(&e) => {}
                Err(_) => return wire.close(),
            }
        }
    }

    fn until(what: &str, done: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(20);
        while !done() {
            assert!(Instant::now() < deadline, "{what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    type Ws = tungstenite::WebSocket<TcpStream>;

    fn close(ws: &mut Ws, code: u16) {
        let _ = ws.close(Some(CloseFrame {
            code: code.into(),
            reason: "".into(),
        }));
        // Until the app answers the close, so the line isn't reset before it reads it.
        while match ws.read() {
            Err(tungstenite::Error::Io(e)) => quiet(&e),
            read => read.is_ok(),
        } {}
    }

    /// Nothing came in before the read's timeout.
    fn quiet(e: &std::io::Error) -> bool {
        use std::io::ErrorKind::{TimedOut, WouldBlock};
        matches!(e.kind(), WouldBlock | TimedOut)
    }

    // The type tungstenite's callback asks for.
    #[allow(clippy::result_large_err)]
    fn serve(stream: TcpStream, world: Arc<Mutex<World>>) {
        let w = || world.lock().unwrap();
        let query = std::cell::RefCell::new(String::new());
        let accepted = tungstenite::accept_hdr(stream, |req: &Request, res: Response| {
            assert_eq!(req.uri().path(), "/api/cloud/machine/connect");
            assert_eq!(req.headers()["authorization"], "Bearer session");
            *query.borrow_mut() = req.uri().query().unwrap_or("").to_string();
            match w().http {
                None => Ok(res),
                Some(status) => {
                    let mut refused = ErrorResponse::new(None);
                    *refused.status_mut() = status.try_into().unwrap();
                    Err(refused)
                }
            }
        });
        let (asked_to_wake, for_ports) = match query.borrow().as_str() {
            "" => (false, false),
            "wake=1" => (true, false),
            "kind=tunnel" => (false, true),
            other => panic!("unexpected query {other}"),
        };
        if for_ports {
            w().tunnels += 1;
        } else {
            w().dials.push(asked_to_wake);
        }
        let Ok(mut ws) = accepted else { return };
        ws.get_ref()
            .set_read_timeout(Some(Duration::from_millis(10)))
            .unwrap();
        let state = |ws: &mut Ws, state: &str, detail: Option<&str>| {
            let msg = json!({ "type": "state", "state": state, "detail": detail });
            ws.send(Message::text(msg.to_string())).unwrap();
        };
        if !w().awake {
            if let Some(detail) = w().broken {
                state(&mut ws, "asleep", Some(detail));
                return close(&mut ws, WAKE_FAILED);
            }
            if !asked_to_wake {
                return close(&mut ws, ASLEEP);
            }
            state(&mut ws, "waking", None);
            while w().stuck {
                if !matches!(ws.read(), Err(tungstenite::Error::Io(e)) if quiet(&e)) {
                    w().left += 1;
                    return;
                }
            }
            w().awake = true;
        }
        ws.send(Message::text(r#"{"type":"ready"}"#)).unwrap();
        if for_ports && !w().old {
            return serve_ports(ws, &world);
        }
        // The protocol doesn't respect frames: a line comes in two.
        ws.send(Message::binary(&br#"{"ev":"ready","#[..])).unwrap();
        ws.send(Message::binary(&b"\"protocol\":1}\n"[..])).unwrap();
        let mut line = Vec::new();
        loop {
            match w().end {
                Some(0) => return,
                Some(code) => return close(&mut ws, code),
                None => {}
            }
            match ws.read() {
                Ok(Message::Text(t)) => {
                    assert_eq!(t.as_str(), r#"{"type":"activity"}"#);
                    w().activity += 1;
                }
                Ok(Message::Binary(b)) => {
                    let mut seen = w();
                    seen.biggest_frame = seen.biggest_frame.max(b.len());
                    drop(seen);
                    line.extend_from_slice(&b);
                    while let Some(end) = line.iter().position(|c| *c == b'\n') {
                        let rest = line.split_off(end + 1);
                        let req: Value = serde_json::from_slice(&line).unwrap();
                        line = rest;
                        for answer in helper(&req, &world) {
                            let text = format!("{answer}\n");
                            for chunk in text.as_bytes().chunks(FRAME) {
                                ws.send(Message::binary(chunk.to_vec())).unwrap();
                            }
                        }
                    }
                }
                Ok(_) => {}
                Err(tungstenite::Error::Io(e)) if quiet(&e) => {}
                Err(_) => return,
            }
        }
    }

    /// The computer's ports: this PC's.
    fn serve_ports(ws: Ws, world: &Mutex<World>) {
        let stream = ws.get_ref().try_clone().unwrap();
        stream.set_nonblocking(true).unwrap();
        let task = tauri::async_runtime::spawn(async move {
            let stream = tokio::net::TcpStream::from_std(stream).unwrap();
            let role = tungstenite::protocol::Role::Server;
            let ws = WebSocketStream::from_raw_socket(stream, role, None).await;
            let (ours, theirs) = tokio::io::duplex(FRAME);
            let (r, w) = tokio::io::split(ours);
            tokio::join!(carry(ws, theirs), mux::serve(r, w));
        });
        world.lock().unwrap().cut.push(task.inner().abort_handle());
    }

    fn helper(req: &Value, world: &Mutex<World>) -> Vec<Value> {
        let out = |seq: u64, text: &str| {
            let data = base64::engine::general_purpose::STANDARD.encode(text);
            json!({ "ev": "out", "proc": req["proc"], "stream": "stdout", "seq": seq, "data": data })
        };
        let ok = |v: Value| json!({ "id": req["id"], "ok": v });
        match req["op"].as_str().unwrap() {
            "hello" => vec![ok(json!({
                "version": "1", "protocol": 1, "os": "linux", "arch": "x86_64",
                "home": "/home/nyxs", "shell": "bash", "hostname": "pc", "user": "nyxs",
                "daemon": true,
            }))],
            "echo" => vec![ok(req["text"].clone())],
            "spawn" => vec![ok(Value::Null), out(1, "one\n")],
            "procAttach" => {
                world
                    .lock()
                    .unwrap()
                    .attached
                    .push(req["after"].as_u64().unwrap());
                let exit = json!({ "ev": "exit", "proc": req["proc"], "code": 0 });
                vec![out(2, "two\n"), ok(json!({})), exit]
            }
            "kill" => {
                world.lock().unwrap().killed += 1;
                vec![ok(Value::Null)]
            }
            other => panic!("unexpected request {other}"),
        }
    }

    fn connected() -> Arc<Conn> {
        conn(CLOUD_HOST).expect("connect")
    }

    fn kept_process() -> (procs::RemoteChild, Arc<Mutex<String>>) {
        let mut child = procs::spawn(
            CLOUD_HOST,
            procs::Spawn {
                command: Some("npm run dev"),
                argv: None,
                cwd: None,
                env: None,
                stdin: false,
                interactive: false,
                keep: true,
            },
        )
        .unwrap();
        let printed = Arc::new(Mutex::new(String::new()));
        let (text, mut out) = (printed.clone(), child.stdout.take().unwrap());
        std::thread::spawn(move || {
            let mut buf = [0u8; 64];
            while let Ok(n @ 1..) = out.read(&mut buf) {
                text.lock()
                    .unwrap()
                    .push_str(&String::from_utf8_lossy(&buf[..n]));
            }
        });
        until("no output", || *printed.lock().unwrap() == "one\n");
        (child, printed)
    }

    #[test]
    fn only_the_user_wakes_it() {
        let server = Server::start(World::default());
        for _ in 0..3 {
            assert_eq!(conn(CLOUD_HOST).err().unwrap().kind, KIND_ASLEEP);
        }
        assert_eq!(server.dials(), [false], "the polls asked again");

        user_acted(CLOUD_HOST);
        // What the action asks for next waits for that dial instead of the answer from before.
        assert_eq!(connected().info.home, "/home/nyxs");
        assert_eq!(server.dials(), [false, true]);
        assert_eq!(server.world().activity, 0, "waking it counted already");
    }

    #[test]
    fn a_folder_that_cant_be_read_while_it_sleeps_isnt_gone() {
        use crate::agent::{agent_fh_backup, path_is_dir, set_scope_roots_for_tests};
        let server = Server::start(World::default());
        let folder = "cloud://home/nyxs/asleep".to_string();
        assert!(path_is_dir(folder.clone()).is_err());
        set_scope_roots_for_tests("cloud-asleep", std::slice::from_ref(&folder));
        let file = format!("{folder}/a.txt");
        assert!(agent_fh_backup(folder, "s".into(), file, 1).is_err());
        assert_eq!(server.dials(), [false], "looking woke it");
    }

    #[test]
    fn picking_the_machine_wakes_it() {
        let server = Server::start(World::default());
        assert!(wake(CLOUD_HOST).is_ok());
        assert_eq!(server.dials(), [true]);
        // Asking for the open connection again leaves nothing to wake later.
        assert!(wake(CLOUD_HOST).is_ok());
        server.world().awake = false;
        server.world().end = Some(0);
        until("still open", || existing(CLOUD_HOST).is_none());
        assert_eq!(conn(CLOUD_HOST).err().unwrap().kind, KIND_ASLEEP);
        assert_eq!(server.dials(), [true, false]);
    }

    #[test]
    fn only_what_the_user_does_is_activity() {
        let server = Server::start(World {
            awake: true,
            ..Default::default()
        });
        let c = connected();
        // Not how many: a call from the test before may still be on its way.
        assert!(!server.dials().contains(&true), "connecting woke it");
        let echo = |text: &str| {
            c.call(
                "echo",
                json!({ "text": text }),
                Some(Duration::from_secs(30)),
            )
            .unwrap()
        };
        echo("a poll");
        assert_eq!(server.world().activity, 0);
        for _ in 0..5 {
            user_acted(CLOUD_HOST);
        }
        // Sent in order, so it has arrived once this one is answered.
        echo("after it");
        assert_eq!(server.world().activity, 1, "once for a burst of keys");
    }

    /// The app's commands block the runtime's threads while they wait for an answer. With as many
    /// at once as threads, what reads the answers must have one of its own, or they all wait for
    /// the timeout: a window with its panels open took a minute to read a folder.
    #[test]
    fn many_commands_waiting_at_once_dont_hold_up_their_answers() {
        let _server = Server::start(World {
            awake: true,
            ..Default::default()
        });
        connected();
        let started = Instant::now();
        let all: Vec<_> = (0..200)
            .map(|i| {
                tauri::async_runtime::spawn(async move {
                    connected()
                        .call("echo", json!({ "text": i }), Some(Duration::from_secs(60)))
                        .unwrap()
                })
            })
            .collect();
        for (i, one) in all.into_iter().enumerate() {
            assert_eq!(tauri::async_runtime::block_on(one).unwrap(), json!(i));
        }
        let took = started.elapsed();
        assert!(took < Duration::from_secs(20), "{took:?}");
    }

    #[test]
    fn the_rest_of_the_app_works_while_it_wakes() {
        let server = Server::start(World {
            stuck: true,
            ..Default::default()
        });
        user_acted(CLOUD_HOST);
        until("no dial", || server.dials() == [true]);
        let waiting: Vec<_> = (0..100)
            .map(|_| tauri::async_runtime::spawn(async { conn(CLOUD_HOST).is_ok() }))
            .collect();
        let (tx, rx) = std::sync::mpsc::channel();
        for _ in 0..100 {
            let tx = tx.clone();
            tauri::async_runtime::spawn(async move { tx.send(()).unwrap() });
        }
        for _ in 0..100 {
            rx.recv_timeout(Duration::from_secs(10))
                .expect("a local command waited for the cloud");
        }
        server.world().stuck = false;
        for one in waiting {
            assert!(tauri::async_runtime::block_on(one).unwrap());
        }
    }

    #[test]
    fn big_messages_go_in_frames_the_server_takes() {
        let server = Server::start(World {
            awake: true,
            ..Default::default()
        });
        let text = "ñandú ".repeat(2_000_000);
        let back = connected().call(
            "echo",
            json!({ "text": text }),
            Some(Duration::from_secs(60)),
        );
        assert!(back.unwrap() == json!(text), "it came back changed");
        assert_eq!(server.world().biggest_frame, FRAME);
    }

    #[test]
    fn a_kept_process_goes_on_through_a_cut() {
        let server = Server::start(World {
            awake: true,
            ..Default::default()
        });
        let (child, printed) = kept_process();
        server.world().end = Some(0);
        until("still open", || existing(CLOUD_HOST).is_none());
        server.world().end = None;
        assert_eq!(child.wait_timeout(Duration::from_secs(20)), Some(Some(0)));
        until("the rest is missing", || {
            *printed.lock().unwrap() == "one\ntwo\n"
        });
        assert_eq!(server.world().attached, [1]);
        assert!(
            server.dials().iter().all(|wake| !wake),
            "reconnecting isn't the user: it can't wake it"
        );
    }

    #[test]
    fn going_to_sleep_ends_its_processes_and_nobody_dials_again() {
        let server = Server::start(World {
            awake: true,
            ..Default::default()
        });
        let (child, _) = kept_process();
        {
            let mut w = server.world();
            w.awake = false;
            w.end = Some(ASLEEP);
        }
        assert_eq!(child.wait_timeout(Duration::from_secs(20)), Some(None));
        assert_eq!(conn(CLOUD_HOST).err().unwrap().kind, KIND_ASLEEP);
        assert_eq!(server.dials(), [false], "it was asked again");
    }

    #[test]
    fn asleep_when_the_app_connects_again() {
        let server = Server::start(World {
            awake: true,
            ..Default::default()
        });
        let (child, _) = kept_process();
        {
            // The line was cut first, and it went to sleep before the app was back.
            let mut w = server.world();
            w.awake = false;
            w.end = Some(0);
        }
        assert_eq!(child.wait_timeout(Duration::from_secs(20)), Some(None));
        assert_eq!(server.dials(), [false, false]);
    }

    #[test]
    fn disconnecting_stops_what_ran_there() {
        let server = Server::start(World {
            awake: true,
            ..Default::default()
        });
        let (child, _) = kept_process();
        disconnect(CLOUD_HOST);
        assert_eq!(child.wait_timeout(Duration::from_secs(20)), Some(None));
        assert_eq!(server.world().killed, 1);
        assert_eq!(server.dials(), [false]);
    }

    #[test]
    fn a_wake_that_fails_says_why() {
        let server = Server::start(World {
            broken: Some("disk_missing"),
            ..Default::default()
        });
        // A poll doesn't care why: it is asleep.
        assert_eq!(conn(CLOUD_HOST).err().unwrap().kind, KIND_ASLEEP);
        let e = wake(CLOUD_HOST).err().unwrap();
        assert_eq!(e.kind, "diskMissing");
        let said = super::super::cloud_status().unwrap();
        assert_eq!(
            (said.state.as_str(), said.kind.as_deref()),
            ("error", Some("diskMissing")),
            "what a page that just loaded is told"
        );
        assert!(e.message.contains("disk_missing"), "{}", e.message);
        assert_eq!(server.dials(), [false, true]);
    }

    #[test]
    fn a_wake_can_be_given_up() {
        let server = Server::start(World {
            stuck: true,
            ..Default::default()
        });
        let waiting = std::thread::spawn(|| wake(CLOUD_HOST).err().map(|e| e.kind));
        until("no dial", || server.dials() == [true]);
        disconnect(CLOUD_HOST);
        assert_eq!(waiting.join().unwrap().as_deref(), Some("disconnected"));

        // A dial given up is slow to notice: it doesn't take the next one down with it.
        let again = std::thread::spawn(|| wake(CLOUD_HOST).is_ok());
        until("no second dial", || server.dials() == [true, true]);
        until("the first one stayed", || server.world().left == 1);
        server.world().stuck = false;
        assert!(again.join().unwrap());
        assert_eq!(server.dials(), [true, true]);
    }

    #[test]
    fn a_session_closed_meanwhile_isnt_tried_again() {
        let server = Server::start(World {
            awake: true,
            ..Default::default()
        });
        let (child, _) = kept_process();
        {
            let mut w = server.world();
            w.http = Some(401);
            w.end = Some(SESSION_ENDED);
        }
        assert_eq!(child.wait_timeout(Duration::from_secs(20)), Some(None));
        assert_eq!(conn(CLOUD_HOST).err().unwrap().kind, KIND_SIGNED_OUT);
        assert_eq!(server.dials(), [false, false]);
    }

    /// A web server on "the computer" (this PC): its port.
    fn web_server() -> u16 {
        let l = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for mut s in l.incoming().map_while(Result::ok) {
                let mut asked = [0u8; 5];
                if s.read_exact(&mut asked).is_ok() {
                    let _ = s.write_all(b"page for ").and_then(|_| s.write_all(&asked));
                }
            }
        });
        port
    }

    /// What a page gets from `localhost:<port>`.
    fn visit(port: u16) -> std::io::Result<String> {
        let mut s = TcpStream::connect(("127.0.0.1", port))?;
        s.set_read_timeout(Some(Duration::from_secs(20)))?;
        s.write_all(b"hello")?;
        let mut page = String::new();
        s.read_to_string(&mut page)?;
        Ok(page)
    }

    #[test]
    fn its_ports_open_here_and_outlive_a_cut() {
        let server = Server::start(World {
            awake: true,
            ..Default::default()
        });
        let port = web_server();
        let here = tunnel::forward(CLOUD_HOST, port).unwrap();
        assert_ne!(here, port, "taken by the server itself");
        assert_eq!(
            tunnel::remote_port_for(here),
            Some((CLOUD_HOST.into(), port))
        );
        let pages: Vec<_> = (0..20)
            .map(|_| std::thread::spawn(move || visit(here).unwrap()))
            .collect();
        for page in pages {
            assert_eq!(page.join().unwrap(), "page for hello");
        }
        // Another port, and the same one again: one connection for all.
        let other = tunnel::forward(CLOUD_HOST, web_server()).unwrap();
        assert_eq!(visit(other).unwrap(), "page for hello");
        assert_eq!(tunnel::forward(CLOUD_HOST, port).unwrap(), here);
        assert_eq!(server.world().tunnels, 1);
        assert!(server.dials().is_empty(), "the helper wasn't needed");

        // Cut: the address stays, and works again by itself.
        for cut in server.world().cut.drain(..) {
            cut.abort();
        }
        until("it never came back", || visit(here).is_ok());
        assert_eq!(server.world().tunnels, 2);

        tunnel::close_host(CLOUD_HOST);
        until("the port is still taken", || visit(here).is_err());
    }

    #[test]
    fn its_ports_close_when_it_sleeps_and_never_wake_it() {
        let server = Server::start(World {
            awake: true,
            ..Default::default()
        });
        let _c = connected();
        let here = tunnel::forward(CLOUD_HOST, web_server()).unwrap();
        assert!(visit(here).is_ok());
        {
            let mut w = server.world();
            w.awake = false;
            w.end = Some(ASLEEP);
        }
        until("the port is still open", || {
            tunnel::remote_port_for(here).is_none()
        });
        let e = tunnel::forward(CLOUD_HOST, web_server()).unwrap_err();
        assert_eq!(e.kind, KIND_ASLEEP);
        assert!(server.dials().iter().all(|wake| !wake));
        assert!(!tunnel::any_cloud());
    }

    #[test]
    fn a_computer_from_before_tunnels_says_so() {
        let _server = Server::start(World {
            awake: true,
            old: true,
            ..Default::default()
        });
        let e = tunnel::forward(CLOUD_HOST, web_server()).unwrap_err();
        assert_eq!(e.kind, "unsupported");
        assert!(!tunnel::any_cloud());
    }

    /// The whole way with TLS, as the real server is reached: `https` becomes `wss`, the
    /// certificate is checked, and the protocol goes through.
    #[test]
    fn it_connects_over_tls() {
        use std::sync::Arc;
        let _server = Server::start(World::default());
        let cert = rcgen::generate_simple_self_signed(["localhost".to_string()]).unwrap();
        let der = cert.cert.der().clone();
        let key = rustls::pki_types::PrivateKeyDer::try_from(cert.signing_key.serialize_der());
        let config = rustls::ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(vec![der.clone()], key.unwrap())
            .unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let config = Arc::new(config);
            for stream in listener.incoming().map_while(Result::ok) {
                let tls = rustls::ServerConnection::new(config.clone()).unwrap();
                let stream = rustls::StreamOwned::new(tls, stream);
                // One that doesn't trust the certificate leaves in the middle.
                let Ok(mut ws) = tungstenite::accept(stream) else {
                    continue;
                };
                ws.send(Message::text(r#"{"type":"ready"}"#)).unwrap();
                ws.send(Message::binary(&b"{\"ev\":\"ready\",\"protocol\":1}\n"[..]))
                    .unwrap();
                while let Ok(msg) = ws.read() {
                    if let Message::Binary(b) = msg {
                        let req: Value = serde_json::from_slice(&b).unwrap();
                        for answer in helper(&req, &Mutex::new(World::default())) {
                            ws.send(Message::binary(format!("{answer}\n").into_bytes()))
                                .unwrap();
                        }
                    }
                }
            }
        });
        *TARGET.lock().unwrap() = Some(Target {
            base: format!("https://localhost:{port}"),
            token: "session".into(),
        });
        // Nobody vouches for it yet: the session isn't sent to whoever answers.
        assert_eq!(wake(CLOUD_HOST).err().unwrap().kind, "unreachable");
        let mut roots = rustls::RootCertStore::empty();
        roots.add(der).unwrap();
        let client = rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        *TLS.lock().unwrap() = Some(Connector::Rustls(Arc::new(client)));
        assert_eq!(wake(CLOUD_HOST).unwrap().info.home, "/home/nyxs");
    }

    #[test]
    fn a_refused_connection_says_what_to_do() {
        let server = Server::start(World::default());
        for (status, kind) in [(401, "signedOut"), (429, "busy"), (503, "unreachable")] {
            server.world().http = Some(status);
            assert_eq!(wake(CLOUD_HOST).err().unwrap().kind, kind, "{status}");
        }
    }

    #[test]
    fn reads_the_account_of_a_session() {
        let token = |body: &str| {
            let b = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(body);
            format!("head.{b}.signature")
        };
        assert_eq!(account_of(&token(r#"{"uid":42}"#)).as_deref(), Some("42"));
        assert_eq!(account_of(&token(r#"{"uid":"7"}"#)).as_deref(), Some("7"));
        assert_eq!(account_of(&token("{}")), None);
        assert_eq!(account_of("not-a-token"), None);
    }
}
