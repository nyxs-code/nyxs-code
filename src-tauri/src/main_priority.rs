//! The main thread's place in the queue for the CPU.
//!
//! Every window message, and every answer to the page, goes through the main thread, which works
//! about 1% of the time. WebView2's GPU process runs above normal priority: on a PC with two slow
//! cores drawing took both, and the main thread, at normal, waited for its turn for seconds
//! (dashboard #85).

/// Called on the main thread as the app starts. Only that thread: the others of this process, which
/// do the heavy work, stay as they were. macOS already favours it, and Linux asks for a privilege.
pub fn raise() {
    #[cfg(windows)]
    if !imp::raise_this_thread() {
        log::warn!("the main thread keeps its normal priority");
    }
}

#[cfg(windows)]
mod imp {
    use windows_sys::Win32::System::Threading::{
        GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_HIGHEST,
    };

    /// To what a thread of WebView2's GPU process has: they take turns.
    pub fn raise_this_thread() -> bool {
        unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST) != 0 }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::{mpsc, Arc};
        use std::time::{Duration, Instant};
        use windows_sys::Win32::System::Threading::SetThreadAffinityMask;

        /// The longest a thread took to answer while two others, at the priority of WebView2's GPU
        /// process, kept the only core it may use. `limit` at most.
        fn longest_wait(raised: bool, limit: Duration) -> Duration {
            let (ask, asked) = mpsc::channel::<Instant>();
            let (tell, told) = mpsc::channel::<Duration>();
            std::thread::spawn(move || {
                unsafe { SetThreadAffinityMask(GetCurrentThread(), 1) };
                if raised {
                    assert!(raise_this_thread());
                }
                for at in asked {
                    let _ = tell.send(at.elapsed());
                }
            });
            // Running, and at its priority, before the others take the core.
            ask.send(Instant::now()).unwrap();
            told.recv().unwrap();
            let stop = Arc::new(AtomicBool::new(false));
            for _ in 0..2 {
                let stop = stop.clone();
                std::thread::spawn(move || {
                    unsafe { SetThreadAffinityMask(GetCurrentThread(), 1) };
                    raise_this_thread();
                    while !stop.load(Ordering::Relaxed) {
                        std::hint::spin_loop();
                    }
                });
            }
            let mut longest = Duration::ZERO;
            for _ in 0..12 {
                std::thread::sleep(Duration::from_millis(50));
                ask.send(Instant::now()).unwrap();
                match told.recv_timeout(limit) {
                    Ok(took) => longest = longest.max(took),
                    Err(_) => {
                        longest = limit;
                        break;
                    }
                }
            }
            stop.store(true, Ordering::Relaxed);
            longest
        }

        #[test]
        fn a_full_cpu_doesnt_leave_the_main_thread_waiting() {
            let limit = Duration::from_millis(1500);
            let normal = longest_wait(false, limit);
            let raised = longest_wait(true, limit);
            println!("normal {normal:?}, raised {raised:?}");
            assert!(raised < Duration::from_millis(1000), "{raised:?}");
        }
    }
}
