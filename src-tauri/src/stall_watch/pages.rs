//! How much the pages' processes ran, to tell a page that worked through a freeze from one that
//! waited: for its memory to come back from the disk, or for a core. The browser times what ran, not
//! what it did, so a timer of three lines was blamed for 13 s with the PC out of memory.
//! Windows only: the others don't say which processes are the pages'.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How far back a page's times are kept: the longest freeze told apart, a sample every 250 ms.
const KEEP: usize = 300;

struct Page {
    pid: u32,
    /// The CPU time it had used by then, in 100 ns units.
    times: VecDeque<(Instant, u64)>,
}

static PAGES: Mutex<Vec<Page>> = Mutex::new(Vec::new());

/// How often the pages' memory is looked at.
const MEMORY_EVERY: Duration = Duration::from_secs(20);
static MEMORY_AT: Mutex<Option<Instant>> = Mutex::new(None);
/// What the heaviest page held when last looked at, in MB; 0 when it isn't known.
static HEAVIEST_MB: AtomicU32 = AtomicU32::new(0);

/// What the heaviest page held a moment ago. Once a page has died it can't be asked, and one that ran
/// out of memory said nothing of how much it had taken (dashboard #536).
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn heaviest_mb() -> Option<u32> {
    Some(HEAVIEST_MB.load(Ordering::Relaxed)).filter(|mb| *mb > 0)
}

fn sample_memory(now: Instant) {
    let mut at = super::lock(&MEMORY_AT);
    if at.is_some_and(|t| now.duration_since(t) < MEMORY_EVERY) {
        return;
    }
    let most = super::lock(&PAGES)
        .iter()
        .filter_map(|p| memory_mb(p.pid))
        .max();
    if let Some(mb) = most {
        *at = Some(now);
        HEAVIEST_MB.store(mb, Ordering::Relaxed);
    }
}

/// Notes what each page has used so far.
pub(super) fn sample(now: Instant) {
    sample_memory(now);
    for page in super::lock(&PAGES).iter_mut() {
        if let Some(used) = cpu_time(page.pid) {
            page.times.push_back((now, used));
            if page.times.len() > KEEP {
                page.times.pop_front();
            }
        }
    }
}

/// How much of the last `window` the busiest page ran, 0–100.
pub(super) fn ran(window: Duration) -> Option<u32> {
    sample(Instant::now());
    super::lock(&PAGES)
        .iter()
        .filter_map(|p| ran_over(&p.times, window))
        .max()
}

fn ran_over(times: &VecDeque<(Instant, u64)>, window: Duration) -> Option<u32> {
    let (last, used) = times.back()?;
    let (first, before) = times
        .iter()
        .rev()
        .find(|(at, _)| last.duration_since(*at) >= window)?;
    let wall = last.duration_since(*first).as_nanos() / 100;
    Some(super::share(used.saturating_sub(*before), wall.max(1)))
}

#[cfg_attr(not(windows), allow(dead_code))]
fn set(pids: &[u32]) {
    let mut pages = super::lock(&PAGES);
    pages.retain(|p| pids.contains(&p.pid));
    for pid in pids {
        if !pages.iter().any(|p| p.pid == *pid) {
            pages.push(Page {
                pid: *pid,
                times: VecDeque::new(),
            });
        }
    }
}

#[cfg(windows)]
fn cpu_time(pid: u32) -> Option<u64> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let mut t: [windows_sys::Win32::Foundation::FILETIME; 4] = std::mem::zeroed();
        let [made, ended, kernel, user] = &mut t;
        let ok = GetProcessTimes(h, made, ended, kernel, user) != 0;
        CloseHandle(h);
        ok.then(|| super::filetime(*kernel) + super::filetime(*user))
    }
}

#[cfg(not(windows))]
fn cpu_time(_pid: u32) -> Option<u64> {
    None
}

#[cfg(windows)]
fn memory_mb(pid: u32) -> Option<u32> {
    super::process_usage(pid).map(|(_, bytes)| (bytes / 1_000_000) as u32)
}

#[cfg(not(windows))]
fn memory_mb(_pid: u32) -> Option<u32> {
    None
}

/// Keeps up with which processes draw pages: WebView2 says so, without a look at every process.
///
/// # Safety
/// On the main thread, which owns the page.
#[cfg(windows)]
pub(super) unsafe fn follow(core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment8, ICoreWebView2_2, COREWEBVIEW2_PROCESS_KIND,
        COREWEBVIEW2_PROCESS_KIND_RENDERER,
    };
    use webview2_com::ProcessInfosChangedEventHandler;
    use windows_core::Interface;

    unsafe fn look(env: &ICoreWebView2Environment8) -> windows_core::Result<()> {
        let all = env.GetProcessInfos()?;
        let mut count = 0u32;
        all.Count(&mut count)?;
        let mut pids = Vec::new();
        for i in 0..count {
            let one = all.GetValueAtIndex(i)?;
            let mut kind = COREWEBVIEW2_PROCESS_KIND::default();
            let mut pid = 0i32;
            one.Kind(&mut kind)?;
            one.ProcessId(&mut pid)?;
            if kind == COREWEBVIEW2_PROCESS_KIND_RENDERER {
                pids.push(pid as u32);
            }
        }
        set(&pids);
        Ok(())
    }

    let followed = (|| {
        let env = core
            .cast::<ICoreWebView2_2>()?
            .Environment()?
            .cast::<ICoreWebView2Environment8>()?;
        look(&env)?;
        let asked = env.clone();
        let handler =
            ProcessInfosChangedEventHandler::create(Box::new(move |_, _| unsafe { look(&asked) }));
        let mut token = 0i64;
        env.add_ProcessInfosChanged(&handler, &mut token)
    })();
    if let Err(e) = followed {
        log::warn!("how much the pages run isn't measured: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_waits_is_told_from_one_that_works() {
        let t = Instant::now();
        let at = |ms: u64, used_ms: u64| (t + Duration::from_millis(ms), used_ms * 10_000);
        let second = Duration::from_secs(1);
        // Worked for the first two seconds, then waited for the last one.
        let times = VecDeque::from([at(0, 0), at(1_000, 990), at(2_000, 1_980), at(3_000, 2_000)]);
        assert_eq!(ran_over(&times, second), Some(2));
        assert_eq!(ran_over(&times, second * 3), Some(66));
        // Nothing from before the freeze to compare with: it isn't known.
        assert_eq!(ran_over(&times, second * 4), None);
        assert_eq!(ran_over(&VecDeque::new(), second), None);
    }

    #[cfg(windows)]
    #[test]
    fn a_process_time_is_read() {
        let me = std::process::id();
        let before = cpu_time(me).unwrap();
        let started = Instant::now();
        while started.elapsed() < Duration::from_millis(120) {
            std::hint::spin_loop();
        }
        assert!(cpu_time(me).unwrap() > before);
        assert!(memory_mb(me).unwrap() > 0);
    }
}
