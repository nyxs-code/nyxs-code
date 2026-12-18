//! `nyxs-remote daemon`: one per user and helper build, next to the helper's binary
//! (`daemon.sock`, `daemon.lock`, `daemon.log`). It owns the processes, so those started with
//! `keep` outlive a dropped SSH connection; each `serve` only relays its stdin and stdout to
//! the daemon's socket.
//!
//! It doesn't stay up for nothing: a kept process nobody attaches to again within
//! `NYXS_REMOTE_ORPHAN_SECS` (30 min) is stopped, and the daemon exits once it has had no
//! connection and nothing running for `NYXS_REMOTE_IDLE_SECS` (30 min).

use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, Read, Write};
use std::net::Shutdown;
use std::os::unix::io::AsRawFd;
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::{any_running, kill_all, reap_orphans, serve_peer, Peer, DAEMON};

const DEFAULT_IDLE: Duration = Duration::from_secs(30 * 60);
/// How long `serve` waits for a daemon it started to open its socket.
const START_WAIT: Duration = Duration::from_secs(3);
/// The daemon's log is started again once it grows past this.
const MAX_LOG: u64 = 1024 * 1024;

/// The daemon's folder: the helper's own (`~/.nyxs-remote/<version>-<hash>/`), so each build
/// has its own daemon. `NYXS_REMOTE_DAEMON_DIR` moves it, for tests.
fn dir() -> Option<PathBuf> {
    if let Some(d) = std::env::var_os("NYXS_REMOTE_DAEMON_DIR") {
        return Some(PathBuf::from(d));
    }
    std::env::current_exe().ok()?.parent().map(PathBuf::from)
}

fn secs(var: &str) -> Duration {
    std::env::var(var)
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .map(Duration::from_secs)
        .unwrap_or(DEFAULT_IDLE)
}

/// The daemon's socket, starting the daemon when none answers. None when it can't run here
/// (a socket path too long, a folder that can't be written): `serve` then does the work itself.
pub fn connect_or_start() -> Option<UnixStream> {
    let dir = dir()?;
    let sock = dir.join("daemon.sock");
    if let Ok(s) = UnixStream::connect(&sock) {
        return Some(s);
    }
    let exe = std::env::current_exe().ok()?;
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("daemon.log"))
        .map(Stdio::from)
        .unwrap_or_else(|_| Stdio::null());
    let mut cmd = Command::new(exe);
    cmd.arg("daemon")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(log);
    // Its own session: the SSH session ending (and its hangup) doesn't reach it.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = cmd.spawn().ok()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    let until = Instant::now() + START_WAIT;
    while Instant::now() < until {
        if let Ok(s) = UnixStream::connect(&sock) {
            return Some(s);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    None
}

/// `serve` under the daemon: the app's requests go to the socket and what comes back goes to
/// the app, until either side closes.
pub fn relay(stream: UnixStream) {
    if let Ok(mut up) = stream.try_clone() {
        std::thread::spawn(move || {
            let _ = std::io::copy(&mut std::io::stdin().lock(), &mut up);
            // The app closed the connection: the daemon ends what it started.
            let _ = up.shutdown(Shutdown::Write);
        });
    }
    // By hand, flushing each read: `io::copy` into stdout held the answers in its buffer until
    // the connection ended.
    let mut down = stream;
    let mut out = std::io::stdout().lock();
    let mut buf = [0u8; 64 * 1024];
    loop {
        match down.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if out.write_all(&buf[..n]).and_then(|_| out.flush()).is_err() {
                    break;
                }
            }
        }
    }
}

/// Takes the daemon's lock, or None when another daemon of this build already has it.
fn lock(dir: &std::path::Path) -> Option<File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("daemon.lock"))
        .ok()?;
    let taken = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0;
    taken.then_some(file)
}

/// `nyxs-remote daemon`. Exits 0 when another daemon of this build is already running.
pub fn run() -> i32 {
    let Some(dir) = dir() else {
        eprintln!("nyxs-remote: no folder for the daemon");
        return 1;
    };
    let Some(_lock) = lock(&dir) else {
        return 0;
    };
    let log = dir.join("daemon.log");
    if fs::metadata(&log).is_ok_and(|m| m.len() > MAX_LOG) {
        let _ = fs::write(&log, b"");
    }
    let sock = dir.join("daemon.sock");
    // A socket left by a daemon that died: the lock says none is running.
    let _ = fs::remove_file(&sock);
    // Only this user can connect: the socket is created without access for anyone else.
    let old_mask = unsafe { libc::umask(0o077) };
    let listener = UnixListener::bind(&sock);
    unsafe { libc::umask(old_mask) };
    let listener = match listener {
        Ok(l) => l,
        Err(e) => {
            eprintln!(
                "nyxs-remote: the daemon couldn't open {}: {e}",
                sock.display()
            );
            return 1;
        }
    };
    DAEMON.store(true, Ordering::Relaxed);
    let peers = Arc::new(AtomicUsize::new(0));
    {
        let peers = peers.clone();
        let sock = sock.clone();
        std::thread::spawn(move || keep_or_exit(&peers, &sock));
    }
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        let Ok(writer) = stream.try_clone() else {
            continue;
        };
        peers.fetch_add(1, Ordering::AcqRel);
        let peers = peers.clone();
        std::thread::spawn(move || {
            let peer = Peer::stream(Box::new(writer));
            serve_peer(&peer, BufReader::new(&stream));
            // Closes the relay's side too, even while a process still holds the peer.
            let _ = stream.shutdown(Shutdown::Both);
            peers.fetch_sub(1, Ordering::AcqRel);
        });
    }
    0
}

/// Every few seconds: stops the kept processes nobody came back for, and ends the daemon once
/// it has had nothing to do for the idle time.
fn keep_or_exit(peers: &AtomicUsize, sock: &std::path::Path) {
    let idle = secs("NYXS_REMOTE_IDLE_SECS");
    let orphan = secs("NYXS_REMOTE_ORPHAN_SECS");
    let tick = (idle.min(orphan) / 6).clamp(Duration::from_millis(200), Duration::from_secs(30));
    let mut last_busy = Instant::now();
    loop {
        std::thread::sleep(tick);
        reap_orphans(orphan);
        if peers.load(Ordering::Acquire) > 0 || any_running() {
            last_busy = Instant::now();
            continue;
        }
        if last_busy.elapsed() >= idle {
            // The socket goes first, so a `serve` arriving now starts a new daemon.
            let _ = fs::remove_file(sock);
            if peers.load(Ordering::Acquire) == 0 {
                kill_all();
                std::process::exit(0);
            }
        }
    }
}
