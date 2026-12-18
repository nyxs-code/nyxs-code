//! Ports of the cloud computer on this PC's `localhost`, for the built-in browser: what `ssh -L`
//! is for an SSH machine. Every port shares one connection to the computer (`cloud::tunnel`),
//! apart from the helper's, so a big download in a page never holds up a file or a key.
//!
//! The connection opens when a page needs it and opens again after a cut, with the ports still
//! there: a dev server outlives it, and so does the page that shows it. It never wakes the
//! computer, since pages ask for things by themselves.

use std::sync::OnceLock;
use std::time::{Duration, Instant};

use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;

use super::cloud::{self, Tunnel};
use super::conn::RemoteError;

/// After a dial that failed: a page that reloads by itself tries every second.
const FIRST_PAUSE: Duration = Duration::from_secs(1);
const LONGEST_PAUSE: Duration = Duration::from_secs(30);

#[derive(Default)]
struct Link {
    open: Option<Tunnel>,
    /// When the next dial may go, and how long the one after it would wait.
    retry: Option<(Instant, Duration)>,
}

fn link() -> &'static Mutex<Link> {
    static L: OnceLock<Mutex<Link>> = OnceLock::new();
    L.get_or_init(Default::default)
}

/// The open connection, or a new one. Whoever comes meanwhile waits for the same dial.
async fn client() -> Result<super::mux::Client, RemoteError> {
    let mut link = link().lock().await;
    if let Some(t) = link.open.as_ref().filter(|t| t.client.is_open()) {
        return Ok(t.client.clone());
    }
    link.open = None;
    let pause = match link.retry {
        Some((at, _)) if Instant::now() < at => {
            return Err(RemoteError::new(
                "disconnected",
                "The connection to your cloud computer was lost.",
            ))
        }
        Some((_, pause)) => (pause * 2).min(LONGEST_PAUSE),
        None => FIRST_PAUSE,
    };
    match cloud::tunnel(&super::tunnel::any_cloud).await {
        Ok(t) => {
            let client = t.client.clone();
            link.open = Some(t);
            link.retry = None;
            Ok(client)
        }
        Err(e) => {
            link.retry = Some((Instant::now() + pause, pause));
            Err(e)
        }
    }
}

/// Makes sure the computer can be reached, now even if it just failed: the user asked.
pub fn check() -> Result<(), RemoteError> {
    // On a thread of its own: this one may belong to a runtime, which can't be waited on there.
    let asked = std::thread::spawn(|| {
        cloud::runtime().block_on(async {
            link().lock().await.retry = None;
            client().await.map(|_| ())
        })
    });
    asked
        .join()
        .unwrap_or_else(|_| Err(RemoteError::new("io", "The tunnel couldn't be opened.")))
}

/// Takes connections to `listener` and carries them to `port` on the computer, until aborted.
pub fn listen(listener: std::net::TcpListener, port: u16) -> std::io::Result<JoinHandle<()>> {
    listener.set_nonblocking(true)?;
    Ok(cloud::runtime().spawn(async move {
        let listener = match TcpListener::from_std(listener) {
            Ok(l) => l,
            Err(e) => return log::warn!("cloud tunnel to port {port}: {e}"),
        };
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    tokio::spawn(carry(stream, port));
                }
                // Out of handles, or a connection that left before it was taken.
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        }
    }))
}

async fn carry(stream: TcpStream, port: u16) {
    match client().await {
        Ok(client) => client.forward(stream, port).await,
        // Broken, not an empty page.
        Err(_) => {
            let _ = stream.set_zero_linger();
        }
    }
}

/// Closes the connection once no port uses it.
pub fn hang_up_if_unused() {
    cloud::runtime().spawn(async {
        let mut link = link().lock().await;
        if !super::tunnel::any_cloud() {
            *link = Link::default();
        }
    });
}
