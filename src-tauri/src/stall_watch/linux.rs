//! What Linux tells of a freeze, from `/proc`: whether the main thread worked or waited for a page of
//! its memory, what Nyxs' own processes used, and how much of what had been dropped for lack of
//! memory the PC was reading back.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

use super::{Process, Usage};

/// A thread's folder, to be read from any other of the same process.
pub struct Thread(PathBuf);

impl Thread {
    /// The calling thread.
    pub fn current() -> Option<Thread> {
        // Points to `<pid>/task/<tid>`.
        let own = std::fs::read_link("/proc/thread-self").ok()?;
        Some(Thread(Path::new("/proc").join(own)))
    }

    pub fn usage(&self) -> Option<Usage> {
        let stat = std::fs::read_to_string(self.0.join("stat")).ok()?;
        let stat = Stat::of(&stat)?;
        Some(Usage {
            cpu: stat.cpu,
            faults: Some(stat.major_faults),
        })
    }

    /// Whether it is stopped now at a page of its memory that has to come from the disk.
    pub fn is_starved(&self) -> bool {
        let read = |file| std::fs::read_to_string(self.0.join(file)).unwrap_or_default();
        starved(&read("stat"), &read("syscall"))
    }
}

/// Waiting for the disk without having asked the kernel for anything: a program that reads a file
/// is in a call, with its number there instead of the -1.
fn starved(stat: &str, syscall: &str) -> bool {
    Stat::of(stat).is_some_and(|s| s.state == "D")
        && syscall.split_whitespace().next() == Some("-1")
}

/// The `stat` line of a process or of a thread.
struct Stat<'a> {
    name: &'a str,
    state: &'a str,
    parent: u32,
    major_faults: u64,
    /// CPU time used, in 100 ns units.
    cpu: u64,
}

impl Stat<'_> {
    fn of(line: &str) -> Option<Stat<'_>> {
        // The name may have spaces and parentheses of its own.
        let (start, rest) = line.rsplit_once(')')?;
        let (_, name) = start.split_once('(')?;
        let fields: Vec<&str> = rest.split_whitespace().collect();
        // As `man proc_pid_stat` numbers them; `rest` starts at the third.
        let field = |n: usize| fields.get(n - 3)?.parse::<u64>().ok();
        let ticks = u64::try_from(unsafe { libc::sysconf(libc::_SC_CLK_TCK) }).ok()?;
        Some(Stat {
            name,
            state: fields.first()?,
            parent: u32::try_from(field(4)?).ok()?,
            major_faults: field(12)?,
            cpu: (field(14)? + field(15)?) * 10_000_000 / ticks.max(1),
        })
    }
}

pub fn processes() -> Vec<Process> {
    let Ok(all) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    all.flatten()
        .filter_map(|entry| {
            let pid = entry.file_name().to_str()?.parse().ok()?;
            let line = std::fs::read_to_string(entry.path().join("stat")).ok()?;
            let stat = Stat::of(&line)?;
            Some(Process {
                pid,
                parent: stat.parent,
                name: stat.name.to_string(),
            })
        })
        .collect()
}

/// The CPU time a process has used, in 100 ns units, and the memory only it uses, in bytes.
pub fn process_usage(pid: u32) -> Option<(u64, u64)> {
    let read = |file| std::fs::read_to_string(format!("/proc/{pid}/{file}")).ok();
    let cpu = Stat::of(&read("stat")?)?.cpu;
    Some((cpu, own_memory(&read("status")?)))
}

/// What is in memory and what went to the swap: on a PC short of it, most is there.
fn own_memory(status: &str) -> u64 {
    status
        .lines()
        .filter_map(|l| l.strip_prefix("RssAnon:").or(l.strip_prefix("VmSwap:")))
        .filter_map(|kb| kb.trim().trim_end_matches("kB").trim().parse::<u64>().ok())
        .sum::<u64>()
        * 1024
}

/// MB a second read back since the last time this was called.
pub fn read_since_last() -> Option<f64> {
    static LAST: Mutex<Option<(Instant, u64)>> = Mutex::new(None);
    let now = (Instant::now(), read_back()?);
    let (then, before) = super::lock(&LAST).replace(now)?;
    let seconds = now.0.duration_since(then).as_secs_f64();
    (seconds > 0.0).then(|| now.1.saturating_sub(before) as f64 / 1e6 / seconds)
}

/// Bytes read back since the PC started, of memory and files dropped to make room.
fn read_back() -> Option<u64> {
    let page = u64::try_from(unsafe { libc::sysconf(libc::_SC_PAGESIZE) }).ok()?;
    Some(refaults_of(&std::fs::read_to_string("/proc/vmstat").ok()?)? * page)
}

/// One count for programs' memory and another for files (`_anon`, `_file`); one for both before
/// Linux 5.9.
fn refaults_of(vmstat: &str) -> Option<u64> {
    vmstat
        .lines()
        .filter_map(|l| l.strip_prefix("workingset_refault")?.split_once(' '))
        .filter_map(|(_, pages)| pages.trim().parse::<u64>().ok())
        .reduce(|a, b| a + b)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn a_thread_s_line_is_read_whatever_its_name() {
        let stat = "812 (nyxs (main) 1) S 1 812 812 0 -1 4194560 90210 11 347 2 150 50 7 3 20 0 41";
        let got = Stat::of(stat).unwrap();
        assert_eq!((got.name, got.state, got.parent), ("nyxs (main) 1", "S", 1));
        assert_eq!(got.major_faults, 347);
        // 200 ticks, of 10 ms on every PC the app runs on, in units of 100 ns.
        assert_eq!(got.cpu, 20_000_000);
        assert!(Stat::of("812 (nyxs) S 1").is_none());
        assert!(Stat::of("").is_none());
    }

    #[test]
    fn waiting_for_memory_is_told_from_reading_a_file() {
        let stat = |state| format!("812 (app) {state} 1 812 812 0 -1 0 1 0 3 0 5 5 0 0");
        assert!(starved(&stat("D"), "-1 0x7ffd1c0 0x7f3a2b\n"));
        // In `read`, for the disk too: that one is the app's.
        assert!(!starved(
            &stat("D"),
            "0 0x1b 0x55d0 0x2000 0x0 0x0 0x0 0x7ffd1c0 0x7f3a2b\n"
        ));
        assert!(!starved(
            &stat("S"),
            "271 0x55d0 0x4 0x0 0x0 0x8 0x0 0x7ffd1c0 0x7f3a2b\n"
        ));
        assert!(!starved(&stat("R"), "running\n"));
        assert!(!starved("", ""));
    }

    #[test]
    fn a_process_s_memory_counts_what_went_to_the_swap() {
        let status = "Name:\tapp\nVmRSS:\t  90000 kB\nRssAnon:\t   3000 kB\nRssFile:\t  87000 kB\nVmSwap:\t  81000 kB\n";
        assert_eq!(own_memory(status), 84_000 * 1024);
        assert_eq!(own_memory("Name:\tkthreadd\n"), 0);
    }

    #[test]
    fn what_was_read_back_adds_memory_and_files() {
        let new = "pgmajfault 9\nworkingset_refault_anon 40\nworkingset_refault_file 2\nworkingset_activate_anon 5\n";
        assert_eq!(refaults_of(new), Some(42));
        assert_eq!(refaults_of("workingset_refault 7\n"), Some(7));
        assert_eq!(refaults_of("pgmajfault 9\n"), None);
    }

    #[test]
    fn this_thread_is_read_from_another() {
        let (tell, told) = std::sync::mpsc::channel();
        let (end, ended) = std::sync::mpsc::channel::<()>();
        let busy = std::thread::spawn(move || {
            let me = Thread::current().unwrap();
            let before = me.usage().unwrap().cpu;
            let started = Instant::now();
            // Until the kernel has counted some: how long that takes depends on what else runs.
            while me.usage().unwrap().cpu == before && started.elapsed() < Duration::from_secs(20) {
                std::hint::spin_loop();
            }
            tell.send((me, before)).unwrap();
            let _ = ended.recv();
        });
        let (thread, before) = told.recv().unwrap();
        let now = thread.usage().unwrap();
        assert!(now.cpu > before && now.faults.is_some());
        drop(end);
        busy.join().unwrap();
    }
}
