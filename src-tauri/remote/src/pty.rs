//! Terminals: a process with a pseudo-terminal of its own, so a shell in it works as in any
//! terminal there (prompt, colors, job control, full-screen programs).

use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};

/// Keys waiting for a program that doesn't read. A long paste fits; past it, more are refused.
const MAX_INPUT: usize = 8 * 1024 * 1024;

pub struct Pty {
    master: File,
    /// What the user types, written by a thread of its own: a write to a program that doesn't
    /// read would hold up whoever makes it.
    input: mpsc::Sender<Vec<u8>>,
    waiting: Arc<AtomicUsize>,
    /// The process that leads the terminal's session: its shell.
    leader: libc::pid_t,
}

fn check(code: libc::c_int) -> io::Result<libc::c_int> {
    if code < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(code)
    }
}

/// Both ends of a new terminal. Neither is inherited by other processes the helper starts
/// meanwhile: one holding it would keep the terminal open after its shell ended.
fn open() -> io::Result<(OwnedFd, OwnedFd)> {
    let cloexec = |fd: &OwnedFd| unsafe {
        check(libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC))
    };
    // `ptsname` answers in memory of its own, shared by every caller.
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    unsafe {
        #[cfg(target_os = "linux")]
        let flags = libc::O_RDWR | libc::O_NOCTTY | libc::O_CLOEXEC;
        #[cfg(not(target_os = "linux"))]
        let flags = libc::O_RDWR | libc::O_NOCTTY;
        let master = OwnedFd::from_raw_fd(check(libc::posix_openpt(flags))?);
        cloexec(&master)?;
        check(libc::grantpt(master.as_raw_fd()))?;
        check(libc::unlockpt(master.as_raw_fd()))?;
        let name = libc::ptsname(master.as_raw_fd());
        if name.is_null() {
            return Err(io::Error::last_os_error());
        }
        let flags = libc::O_RDWR | libc::O_NOCTTY | libc::O_CLOEXEC;
        let slave = OwnedFd::from_raw_fd(check(libc::open(name, flags))?);
        Ok((master, slave))
    }
}

fn set_size(fd: &impl AsRawFd, rows: u16, cols: u16) -> io::Result<()> {
    let size = libc::winsize {
        ws_row: rows.max(1),
        ws_col: cols.max(1),
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    check(unsafe { libc::ioctl(fd.as_raw_fd(), libc::TIOCSWINSZ as _, &size) }).map(|_| ())
}

/// Starts `cmd` in a new terminal, as the leader of its session. `cmd` must not have a process
/// group of its own already.
pub fn spawn(mut cmd: Command, rows: u16, cols: u16) -> io::Result<(Child, Pty)> {
    let (master, slave) = open()?;
    set_size(&master, rows, cols)?;
    cmd.stdin(Stdio::from(slave.try_clone()?))
        .stdout(Stdio::from(slave.try_clone()?))
        .stderr(Stdio::from(slave));
    unsafe {
        cmd.pre_exec(|| {
            check(libc::setsid())?;
            // The terminal on its stdin becomes the session's: Ctrl+C and job control need it.
            check(libc::ioctl(0, libc::TIOCSCTTY as _, 0))?;
            Ok(())
        });
    }
    let child = cmd.spawn()?;
    // Its own copies of the terminal go with it: the reader only sees the end once the last
    // program in it is gone.
    drop(cmd);
    let master = File::from(master);
    let mut writer = master.try_clone()?;
    let (input, typed) = mpsc::channel::<Vec<u8>>();
    let waiting = Arc::new(AtomicUsize::new(0));
    let left = waiting.clone();
    std::thread::spawn(move || {
        for keys in typed {
            let sent = writer.write_all(&keys);
            left.fetch_sub(keys.len(), Ordering::AcqRel);
            if sent.is_err() {
                break;
            }
        }
    });
    let leader = child.id() as libc::pid_t;
    Ok((
        child,
        Pty {
            master,
            input,
            waiting,
            leader,
        },
    ))
}

impl Pty {
    pub fn reader(&self) -> io::Result<impl Read + Send + 'static> {
        self.master.try_clone()
    }

    /// Queues what the user typed, in the order of the calls.
    pub fn type_in(&self, keys: Vec<u8>) -> io::Result<()> {
        let full = self.waiting.fetch_add(keys.len(), Ordering::AcqRel) + keys.len() > MAX_INPUT;
        let len = keys.len();
        if full || self.input.send(keys).is_err() {
            self.waiting.fetch_sub(len, Ordering::AcqRel);
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "the terminal isn't reading",
            ));
        }
        Ok(())
    }

    pub fn resize(&self, rows: u16, cols: u16) -> io::Result<()> {
        set_size(&self.master, rows, cols)
    }

    /// Ends every process of the terminal's session. The shell gives each job a process group
    /// of its own, so ending the shell's would leave a dev server running with no terminal.
    pub fn kill_session(&self) {
        // Twice: one could start another between the list and its end.
        for _ in 0..2 {
            for p in processes() {
                if unsafe { libc::getsid(p.pid) } == self.leader {
                    unsafe { libc::kill(p.pid, libc::SIGKILL) };
                }
            }
        }
    }

    /// The program running in the terminal besides its shell, if any.
    pub fn busy(&self) -> Option<String> {
        processes()
            .into_iter()
            .find(|p| p.parent == self.leader)
            .map(|p| p.name)
    }
}

struct Process {
    pid: libc::pid_t,
    parent: libc::pid_t,
    name: String,
}

#[cfg(target_os = "linux")]
fn processes() -> Vec<Process> {
    let Ok(dir) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    dir.flatten()
        .filter_map(|e| {
            let pid: libc::pid_t = e.file_name().to_str()?.parse().ok()?;
            let stat = std::fs::read_to_string(e.path().join("stat")).ok()?;
            // `pid (name) state parent …`: the name can have spaces and parentheses.
            let (before, after) = stat.rsplit_once(')')?;
            let mut after = after.split_whitespace();
            // One that ended and waits for its parent to notice isn't running.
            if after.next()? == "Z" {
                return None;
            }
            Some(Process {
                pid,
                parent: after.next()?.parse().ok()?,
                name: before.split_once('(')?.1.to_string(),
            })
        })
        .collect()
}

#[cfg(not(target_os = "linux"))]
fn processes() -> Vec<Process> {
    let Ok(out) = Command::new("ps")
        .args(["-axo", "pid=,ppid=,state=,comm="])
        .output()
    else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let mut words = l.split_whitespace();
            let pid = words.next()?.parse().ok()?;
            let parent = words.next()?.parse().ok()?;
            if words.next()?.starts_with('Z') {
                return None;
            }
            let path = words.collect::<Vec<_>>().join(" ");
            Some(Process {
                pid,
                parent,
                name: path.rsplit('/').next()?.to_string(),
            })
        })
        .collect()
}
