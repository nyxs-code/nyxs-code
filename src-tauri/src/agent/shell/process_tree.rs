//! The processes a command started, and how much they work.

use std::time::Duration;

/// `root` and every process under it but those in `skip` and what they started; None without
/// `root`.
#[cfg(any(target_os = "windows", target_os = "linux"))]
pub(super) fn tree_of(root: u32, skip: &[u32]) -> Option<Vec<u32>> {
    let procs = processes();
    if !procs.iter().any(|&(pid, _)| pid == root) {
        return None;
    }
    let mut tree = vec![root];
    let mut i = 0;
    while i < tree.len() {
        let parent = tree[i];
        for &(pid, ppid) in &procs {
            if ppid == parent && pid != parent && !tree.contains(&pid) && !skip.contains(&pid) {
                tree.push(pid);
            }
        }
        i += 1;
    }
    Some(tree)
}

#[cfg(target_os = "windows")]
fn processes() -> Vec<(u32, u32)> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    let mut out = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return out;
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snap, &mut e) != 0;
        while more {
            out.push((e.th32ProcessID, e.th32ParentProcessID));
            more = Process32NextW(snap, &mut e) != 0;
        }
        CloseHandle(snap);
    }
    out
}

/// On macOS each process's children are asked for: no snapshot of the whole system is needed.
#[cfg(target_os = "macos")]
pub(super) fn tree_of(root: u32, skip: &[u32]) -> Option<Vec<u32>> {
    fn children(pid: u32) -> Vec<u32> {
        let mut buf = vec![0 as libc::pid_t; 4096];
        let n = unsafe {
            libc::proc_listchildpids(
                pid as libc::pid_t,
                buf.as_mut_ptr() as *mut libc::c_void,
                (buf.len() * std::mem::size_of::<libc::pid_t>()) as libc::c_int,
            )
        };
        if n <= 0 {
            return Vec::new();
        }
        // A count of pids; the unused part of the buffer stays 0 and is dropped either way.
        buf.truncate((n as usize).min(4096));
        buf.into_iter()
            .filter(|&p| p > 0)
            .map(|p| p as u32)
            .collect()
    }
    cpu_time(root)?;
    let mut tree = vec![root];
    let mut i = 0;
    while i < tree.len() {
        for child in children(tree[i]) {
            if !tree.contains(&child) && !skip.contains(&child) {
                tree.push(child);
            }
        }
        i += 1;
    }
    Some(tree)
}

#[cfg(target_os = "linux")]
fn processes() -> Vec<(u32, u32)> {
    let Ok(dir) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    dir.filter_map(|e| {
        let pid: u32 = e.ok()?.file_name().to_str()?.parse().ok()?;
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        // The name sits in parentheses and may hold spaces: the fields after it are safe.
        let rest = &stat[stat.rfind(')')? + 1..];
        let ppid = rest.split_whitespace().nth(1)?.parse().ok()?;
        Some((pid, ppid))
    })
    .collect()
}

/// The processor time a process has used since it started; None once it is gone.
#[cfg(target_os = "windows")]
pub(super) fn cpu_time(pid: u32) -> Option<Duration> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME};
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let mut t: [FILETIME; 4] = std::mem::zeroed();
        let [created, ended, kernel, user] = &mut t;
        let ok = GetProcessTimes(h, created, ended, kernel, user) != 0;
        CloseHandle(h);
        // In units of 100 ns.
        let units = |f: &FILETIME| (u64::from(f.dwHighDateTime) << 32) | u64::from(f.dwLowDateTime);
        ok.then(|| Duration::from_nanos((units(&t[2]) + units(&t[3])) * 100))
    }
}

#[cfg(target_os = "macos")]
pub(super) fn cpu_time(pid: u32) -> Option<Duration> {
    let mut info: libc::rusage_info_v2 = unsafe { std::mem::zeroed() };
    let r = unsafe {
        libc::proc_pid_rusage(
            pid as libc::c_int,
            libc::RUSAGE_INFO_V2,
            &mut info as *mut libc::rusage_info_v2 as *mut libc::rusage_info_t,
        )
    };
    if r != 0 {
        return None;
    }
    // In the machine's own ticks: a nanosecond on Intel, about 42 on Apple's chips.
    extern "C" {
        fn mach_timebase_info(info: *mut [u32; 2]) -> libc::c_int;
    }
    let mut base = [0u32; 2];
    let known = unsafe { mach_timebase_info(&mut base) } == 0 && base[1] != 0;
    let (numer, denom) = if known {
        (u128::from(base[0]), u128::from(base[1]))
    } else {
        (1, 1)
    };
    let ticks = u128::from(info.ri_user_time) + u128::from(info.ri_system_time);
    Some(Duration::from_nanos((ticks * numer / denom) as u64))
}

#[cfg(target_os = "linux")]
pub(super) fn cpu_time(pid: u32) -> Option<Duration> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let fields: Vec<&str> = stat[stat.rfind(')')? + 1..].split_whitespace().collect();
    // utime and stime, the 14th and 15th fields of the whole line.
    let ticks: u64 = fields.get(11)?.parse::<u64>().ok()? + fields.get(12)?.parse::<u64>().ok()?;
    let per_second = unsafe { libc::sysconf(libc::_SC_CLK_TCK) }.max(1) as u64;
    Some(Duration::from_millis(ticks * 1000 / per_second))
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
pub(super) fn tree_of(_root: u32, _skip: &[u32]) -> Option<Vec<u32>> {
    None
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
pub(super) fn cpu_time(_pid: u32) -> Option<Duration> {
    None
}
