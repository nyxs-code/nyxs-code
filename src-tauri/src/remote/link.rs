//! How the bytes of a connection travel: over the pipes of an `ssh` (or `wsl`, or the user's
//! own command) here, or over a WebSocket for the cloud computer (`cloud.rs`). `Conn` speaks
//! the helper's protocol on top without knowing which.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::conn::RemoteError;
use super::ssh;

/// Why a start failed: the helper isn't there (install it and try again) or the connection
/// itself failed (tell the user).
#[derive(Debug)]
pub enum StartError {
    NoHelper(String),
    Failed(RemoteError),
}

/// The two ends of an open connection and what carries them.
pub struct Link {
    pub reader: Box<dyn Read + Send>,
    /// Sends what it was given on `flush`.
    pub writer: Box<dyn Write + Send>,
    pub wire: Arc<dyn Wire>,
}

/// What a connection runs over.
pub trait Wire: Send + Sync {
    /// Ends it, also for whoever is reading from it. More than once does nothing.
    fn close(&self);

    /// Waiting for the user to answer something (a password): not the machine being slow.
    fn waits_for_user(&self) -> bool {
        false
    }

    /// Why the helper never said it was ready, in words for the user. The link is closed.
    fn start_error(&self, timed_out: bool) -> StartError;

    /// It ended because the machine went to sleep: what ran there ended too, and dialing again
    /// would only find it asleep.
    fn fell_asleep(&self) -> bool {
        false
    }

    /// The user did something there.
    fn user_active(&self) {}
}

pub fn too_slow(detail: &str) -> RemoteError {
    let mut text = "The machine took too long to answer.".to_string();
    if !detail.is_empty() {
        text = format!("{text}\n{detail}");
    }
    RemoteError::new("ssh", text)
}

struct SshWire {
    host: String,
    child: Mutex<Child>,
    /// The last lines ssh wrote to stderr, for the error if the connection fails.
    err_tail: Arc<Mutex<VecDeque<String>>>,
}

/// Starts `helper serve` on `host` over ssh.
pub fn ssh_link(host: &str, helper_command: &str) -> Result<Link, StartError> {
    let mut child = ssh::command(host, helper_command)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| StartError::Failed(RemoteError::new("ssh", ssh::start_error(host, &e))))?;
    let stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();

    let err_tail: Arc<Mutex<VecDeque<String>>> = Default::default();
    {
        let tail = err_tail.clone();
        let host = host.to_string();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                // The helper's own notes (a watch that fell back to polling); the rest is
                // ssh's, kept only for the error if the connection fails.
                if line.starts_with("nyxs-remote:") {
                    log::warn!("{host}: {line}");
                }
                if let Ok(mut t) = tail.lock() {
                    t.push_back(line);
                    if t.len() > 30 {
                        t.pop_front();
                    }
                }
            }
        });
    }
    Ok(Link {
        reader: Box::new(stdout),
        writer: Box::new(stdin),
        wire: Arc::new(SshWire {
            host: host.to_string(),
            child: Mutex::new(child),
            err_tail,
        }),
    })
}

impl Wire for SshWire {
    fn close(&self) {
        if let Ok(mut c) = self.child.lock() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }

    fn waits_for_user(&self) -> bool {
        super::askpass::busy(&self.host)
    }

    fn start_error(&self, timed_out: bool) -> StartError {
        // Give the stderr reader a moment to catch ssh's last words.
        std::thread::sleep(Duration::from_millis(150));
        let err = self
            .err_tail
            .lock()
            .map(|b| b.iter().cloned().collect::<Vec<_>>().join("\n"))
            .unwrap_or_default();
        if let Some(why) = ssh::explain(&self.host, &err) {
            return StartError::Failed(RemoteError::new("ssh", why));
        }
        if timed_out {
            return StartError::Failed(too_slow(&err));
        }
        StartError::NoHelper(err)
    }
}
