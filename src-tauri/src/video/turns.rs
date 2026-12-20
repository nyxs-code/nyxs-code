//! One turn in the whole app for the video work that moves a network or encodes behind the editor: taking
//! out a background, cleaning a voice, finding the beats, looking at the footage, the light copies. Each
//! used to wait only for its own kind, and three kinds at once left a small computer without processor or
//! memory for the player.
//!
//! Who waits less goes first (`Rank`). Who is working when something more urgent arrives is stopped where
//! it is: its process is suspended, so nothing is lost and the other starts at once, and it goes on
//! afterwards. Held long it would keep its memory for nothing, so one that keeps what it finishes gives way
//! instead: it is ended and starts again, from there, when its turn comes back.
//!
//! The renders have their own lock between processes (`nyxs/lib/heavyLock.mjs`) and don't wait for this
//! one; here they only say they are there (`rendering`). Nothing here waits for that lock either, and no one
//! asks for a turn while it has one, so neither can block the other. Probes, thumbnails and the rest of the
//! work of a moment stay out.

use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use super::tools;

/// The stage told of a job while it waits here (`inLine` in src/lib/video/toolJob.ts).
pub const STAGE: &str = "waiting in line";

/// How urgent a job is: the one that waits less, the last.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Rank {
    /// Minutes or hours, while the user goes on with something else.
    Long,
    /// A light copy of a project that isn't on screen. Like the next, not held by a render, which can last hours.
    Copy,
    /// A light copy of the project on screen: the player goes better once it's there.
    Shown,
    /// Asked for and there in about a minute.
    Short,
    /// What an export waits for.
    Export,
    /// The user looks at the screen waiting for it: a trial on one frame, a search.
    Now,
}

impl Rank {
    /// For work somebody asked for that takes about these seconds.
    pub fn for_work(secs: f64) -> Self {
        if secs > 60.0 {
            Self::Long
        } else {
            Self::Short
        }
    }
}

struct Times {
    /// Two long jobs take turns, so a short file doesn't wait for hours of another.
    slice: Duration,
    /// Past this, one that keeps what it finishes doesn't wait suspended.
    held: Duration,
}

const TIMES: Times = Times {
    slice: Duration::from_secs(120),
    held: Duration::from_secs(45),
};
const POLL: Duration = Duration::from_millis(100);

/// What a job says of itself to get its turn.
pub struct Ask<'a> {
    pub job: &'a str,
    pub rank: Rank,
    /// What it writes to, when another could write there too: the one that is stopped gives way, as two
    /// halfway in the same place would spoil it. Empty when nobody else does.
    pub place: String,
    /// Ended, it goes on from what it finished.
    pub resumes: bool,
    /// Its owner doesn't want it any more.
    pub stop: &'a AtomicBool,
    /// Told when it has to wait, at the start or in the middle.
    pub waits: Arc<dyn Fn() + Send + Sync>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum State {
    Waiting,
    Working(Instant),
    Held(Instant),
    /// Told to end; its place isn't free until it has.
    Leaving,
}

struct Entry {
    id: u64,
    job: String,
    rank: Rank,
    place: String,
    resumes: bool,
    state: State,
    /// Who came before, among equals.
    order: u64,
    child: Option<Arc<Mutex<Child>>>,
    pid: Option<u32>,
    waits: Arc<dyn Fn() + Send + Sync>,
}

#[derive(Default)]
struct Desk {
    entries: Vec<Entry>,
    renders: usize,
    ticking: bool,
}

/// What is left to do once the desk is let go: none of it may wait with it held.
#[derive(Default)]
struct After {
    end: Vec<Arc<Mutex<Child>>>,
    tell: Vec<Arc<dyn Fn() + Send + Sync>>,
}

impl After {
    fn run(self) {
        for tell in self.tell {
            tell();
        }
        for child in self.end {
            // Looked up and ended apart: it takes a moment, and the next one doesn't wait for it.
            std::thread::spawn(move || {
                let mut child = child.lock().unwrap_or_else(|e| e.into_inner());
                if matches!(child.try_wait(), Ok(None)) {
                    crate::agent::kill_tree(&mut child);
                }
            });
        }
    }
}

fn next() -> u64 {
    static N: AtomicU64 = AtomicU64::new(1);
    N.fetch_add(1, Ordering::Relaxed)
}

impl Desk {
    fn allowed(&self, e: &Entry) -> bool {
        self.renders == 0 || e.rank >= Rank::Export || matches!(e.rank, Rank::Copy | Rank::Shown)
    }

    /// Who should be working now.
    fn best(&self) -> Option<usize> {
        (0..self.entries.len())
            .filter(|&i| self.entries[i].state != State::Leaving && self.allowed(&self.entries[i]))
            .max_by(|&a, &b| {
                let key = |i: usize| {
                    let e = &self.entries[i];
                    let working = matches!(e.state, State::Working(_));
                    (e.rank, working, std::cmp::Reverse(e.order))
                };
                key(a).cmp(&key(b))
            })
    }

    fn end(&mut self, i: usize, after: &mut After) {
        let e = &mut self.entries[i];
        e.state = State::Leaving;
        if let Some(child) = &e.child {
            after.end.push(child.clone());
        }
        after.tell.push(e.waits.clone());
    }

    /// Puts to work who should be, and stops who shouldn't.
    fn arrange(&mut self, now: Instant, times: &Times) -> After {
        let mut after = After::default();
        // A long one that has had its time goes behind the other long ones that wait.
        for i in 0..self.entries.len() {
            let e = &self.entries[i];
            let State::Working(since) = e.state else {
                continue;
            };
            let others = || {
                self.entries.iter().any(|o| {
                    o.id != e.id
                        && o.rank == Rank::Long
                        && o.state != State::Leaving
                        && self.allowed(o)
                })
            };
            if e.rank == Rank::Long && now.duration_since(since) > times.slice && others() {
                self.entries[i].order = next();
                if self.entries[i].resumes {
                    self.end(i, &mut after);
                } else {
                    self.hold(i, now, &mut after);
                }
            }
        }
        let best = self.best();
        for i in 0..self.entries.len() {
            if Some(i) == best {
                continue;
            }
            let same_place = best.is_some_and(|b| {
                !self.entries[i].place.is_empty() && self.entries[b].place == self.entries[i].place
            });
            match self.entries[i].state {
                State::Working(_) if same_place => self.end(i, &mut after),
                State::Working(_) => self.hold(i, now, &mut after),
                State::Held(since) => {
                    let long = now.duration_since(since) > times.held && self.entries[i].resumes;
                    if same_place || long {
                        self.end(i, &mut after);
                    }
                }
                _ => {}
            }
        }
        if let Some(b) = best {
            let taken = self.entries.iter().any(|e| {
                e.state == State::Leaving && !e.place.is_empty() && e.place == self.entries[b].place
            });
            let e = &mut self.entries[b];
            match e.state {
                State::Waiting if !taken => e.state = State::Working(now),
                State::Held(_) if !taken => {
                    if let Some(pid) = e.pid {
                        suspended(pid, false);
                    }
                    e.state = State::Working(now);
                }
                _ => {}
            }
        }
        after
    }

    fn hold(&mut self, i: usize, now: Instant, after: &mut After) {
        let e = &mut self.entries[i];
        if let Some(pid) = e.pid {
            suspended(pid, true);
        }
        e.state = State::Held(now);
        after.tell.push(e.waits.clone());
    }

    fn of(&mut self, job: &str) -> Option<&mut Entry> {
        self.entries.iter_mut().find(|e| e.job == job)
    }
}

/// A desk of its own in the tests, which would otherwise wait for one another.
struct Room {
    desk: Mutex<Desk>,
    moved: Condvar,
    times: Times,
}

impl Room {
    fn new(times: Times) -> Self {
        Self {
            desk: Mutex::default(),
            moved: Condvar::new(),
            times,
        }
    }

    fn desk(&self) -> MutexGuard<'_, Desk> {
        self.desk.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Changes the desk and puts everyone where they should be.
    fn change<T>(&self, f: impl FnOnce(&mut Desk) -> T) -> T {
        let (out, after) = {
            let mut desk = self.desk();
            let out = f(&mut desk);
            (out, desk.arrange(Instant::now(), &self.times))
        };
        self.moved.notify_all();
        after.run();
        out
    }

    fn run<T>(
        &'static self,
        ask: Ask,
        mut work: impl FnMut() -> Result<T, String>,
    ) -> Result<T, String> {
        /// Leaves also if the work panics: nobody else would ever have a turn.
        struct Gone(&'static Room, u64);
        impl Drop for Gone {
            fn drop(&mut self) {
                self.0.change(|d| d.entries.retain(|e| e.id != self.1));
            }
        }
        let id = next();
        self.change(|d| {
            d.entries.push(Entry {
                id,
                job: ask.job.to_string(),
                rank: ask.rank,
                place: ask.place.clone(),
                resumes: ask.resumes,
                state: State::Waiting,
                order: id,
                child: None,
                pid: None,
                waits: ask.waits.clone(),
            })
        });
        let _gone = Gone(self, id);
        self.keep_looking();
        let state = |d: &Desk| d.entries.iter().find(|e| e.id == id).map(|e| e.state);
        loop {
            let mut told = false;
            while !matches!(state(&self.desk()), Some(State::Working(_))) {
                if ask.stop.load(Ordering::SeqCst) {
                    return Err("Cancelled.".into());
                }
                if !std::mem::replace(&mut told, true) {
                    (ask.waits)();
                }
                let desk = self.desk();
                if !matches!(state(&desk), Some(State::Working(_))) {
                    drop(self.moved.wait_timeout(desk, POLL));
                }
            }
            let result = work();
            let left = state(&self.desk()) == Some(State::Leaving);
            if !left || ask.stop.load(Ordering::SeqCst) || result.is_ok() {
                return result;
            }
            self.change(|d| {
                if let Some(e) = d.entries.iter_mut().find(|e| e.id == id) {
                    e.state = State::Waiting;
                }
            });
        }
    }

    /// Looks at the desk now and then while there is somebody at it: time passing also moves turns.
    fn keep_looking(&'static self) {
        if std::mem::replace(&mut self.desk().ticking, true) {
            return;
        }
        std::thread::spawn(move || loop {
            std::thread::sleep(POLL * 5);
            {
                let mut desk = self.desk();
                if desk.entries.is_empty() {
                    desk.ticking = false;
                    return;
                }
            }
            self.change(|_| ());
        });
    }

    fn started(&self, job: &str, child: &Arc<Mutex<Child>>) {
        let pid = child.lock().unwrap_or_else(|e| e.into_inner()).id();
        let late = {
            let mut desk = self.desk();
            let Some(e) = desk.of(job) else { return };
            e.child = Some(child.clone());
            e.pid = Some(pid);
            if matches!(e.state, State::Held(_)) {
                suspended(pid, true);
            }
            e.state == State::Leaving
        };
        if late {
            crate::agent::kill_tree(&mut child.lock().unwrap_or_else(|e| e.into_inner()));
        }
    }

    fn ended(&self, job: &str) {
        let mut desk = self.desk();
        let Some(e) = desk.of(job) else { return };
        e.child = None;
        if let Some(pid) = e.pid.take() {
            if matches!(e.state, State::Held(_)) {
                // It had said its last word: let it close.
                suspended(pid, false);
            }
        }
    }

    fn held(&self, job: &str) -> bool {
        self.desk()
            .of(job)
            .is_some_and(|e| matches!(e.state, State::Held(_)))
    }
}

fn room() -> &'static Room {
    static R: OnceLock<Room> = OnceLock::new();
    R.get_or_init(|| Room::new(TIMES))
}

/// Does `work` when its turn comes. It may be called more than once: ended halfway to let another go first,
/// it starts again from what it had finished.
pub fn run<T>(ask: Ask, work: impl FnMut() -> Result<T, String>) -> Result<T, String> {
    room().run(ask, work)
}

/// A job became more or less urgent: the turns are given again.
pub(super) fn rerank(job: &str, rank: Rank) {
    room().change(|d| {
        if let Some(e) = d.of(job) {
            e.rank = rank;
        }
    });
}

/// The process a job works with: what is suspended or ended when another goes first. A job that has no turn
/// isn't touched.
pub(super) fn started(job: &str, child: &Arc<Mutex<Child>>) {
    room().started(job, child);
}

/// Its process has said all it had to; called before waiting for it to close.
pub(super) fn ended(job: &str) {
    room().ended(job);
}

/// Whether a job is stopped in the middle: a time limit doesn't count then.
pub(super) fn held(job: &str) -> bool {
    room().held(job)
}

/// A render is being made while this lives: the work nobody waits for stops, but for the light copies.
pub struct Rendering(());

pub fn rendering() -> Rendering {
    room().change(|d| d.renders += 1);
    Rendering(())
}

impl Drop for Rendering {
    fn drop(&mut self) {
        room().change(|d| d.renders = d.renders.saturating_sub(1));
    }
}

/// How far a job is across the times it starts again, so it never goes back, and the message that it waits.
pub struct Steps {
    job: String,
    emit: Box<dyn Fn(tools::ToolProgress) + Send + Sync>,
    /// Where this time started, and where it is.
    at: Mutex<(f64, f64)>,
    /// The stages that count from 0 to 1 over the whole job.
    stage: &'static str,
}

impl Steps {
    pub fn new(
        job: &str,
        stage: &'static str,
        emit: impl Fn(tools::ToolProgress) + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            job: job.into(),
            emit: Box::new(emit),
            at: Mutex::new((0.0, 0.0)),
            stage,
        })
    }

    fn at(&self) -> MutexGuard<'_, (f64, f64)> {
        self.at.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The work starts, for the first time or again.
    pub fn start(&self) {
        let mut at = self.at();
        at.0 = at.1;
    }

    pub fn tell(&self, mut p: tools::ToolProgress) {
        if p.stage == self.stage || tools::is_waiting(&p.stage) {
            let mut at = self.at();
            let now = at.0 + (1.0 - at.0) * p.progress.unwrap_or(0.0);
            at.1 = at.1.max(now);
            p.progress = p.progress.map(|_| at.1);
        }
        (self.emit)(p);
    }

    /// For `Ask::waits`.
    pub fn waits(self: &Arc<Self>) -> Arc<dyn Fn() + Send + Sync> {
        let me = self.clone();
        Arc::new(move || {
            let at = me.at().1;
            (me.emit)(tools::ToolProgress {
                job_id: me.job.clone(),
                stage: STAGE.into(),
                progress: (at > 0.0).then_some(at),
                ..Default::default()
            });
        })
    }
}

/// Stops a process where it is, or lets it go on. What it started stops by itself, waiting for it at their
/// pipes; on Unix the whole group is.
#[cfg(windows)]
fn suspended(pid: u32, stop: bool) {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SUSPEND_RESUME};
    #[link(name = "ntdll")]
    extern "system" {
        fn NtSuspendProcess(process: HANDLE) -> i32;
        fn NtResumeProcess(process: HANDLE) -> i32;
    }
    unsafe {
        let process = OpenProcess(PROCESS_SUSPEND_RESUME, 0, pid);
        if process.is_null() {
            return;
        }
        if stop {
            NtSuspendProcess(process);
        } else {
            NtResumeProcess(process);
        }
        CloseHandle(process);
    }
}

#[cfg(unix)]
fn suspended(pid: u32, stop: bool) {
    let signal = if stop { libc::SIGSTOP } else { libc::SIGCONT };
    unsafe {
        if libc::kill(-(pid as i32), signal) != 0 {
            libc::kill(pid as i32, signal);
        }
    }
}

#[cfg(test)]
#[path = "turns_tests.rs"]
mod tests;
