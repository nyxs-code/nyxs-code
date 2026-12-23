//! How long the start-up takes, by stages. The backend notes when the process started and when
//! the app's setup finished; the interface adds its own stages (mounted, sidebar painted, ready
//! to type, `src/lib/perfWatch.ts`) and writes the `[startup]` line to the log.

use std::sync::OnceLock;
use std::time::{Duration, Instant};

static STARTED: OnceLock<Instant> = OnceLock::new();
static SETUP: OnceLock<Duration> = OnceLock::new();

fn started() -> Instant {
    *STARTED.get_or_init(Instant::now)
}

/// The first thing `run` does: start-up times count from here.
pub fn process_started() {
    started();
}

/// The end of the app's setup (plugins, log, paths, windows).
pub fn setup_done() {
    let took = started().elapsed();
    if SETUP.set(took).is_ok() {
        log::info!(
            "[startup] setup done {} ms after the process started",
            took.as_millis()
        );
    }
}

/// How long ago the user signed in to Windows. Not since the PC started: with Fast Startup, on by
/// default, Windows goes on counting from before it was turned off.
#[cfg(windows)]
fn since_sign_in() -> Option<Duration> {
    use windows_sys::Win32::System::RemoteDesktop::{
        WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfo, WTSINFOW,
        WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION,
    };
    let mut buffer: *mut u16 = std::ptr::null_mut();
    let mut bytes = 0u32;
    // SAFETY: Windows allocates the buffer, which is read only when it holds a whole WTSINFOW, and
    // is given back right after.
    let (now, signed_in) = unsafe {
        let ok = WTSQuerySessionInformationW(
            WTS_CURRENT_SERVER_HANDLE,
            WTS_CURRENT_SESSION,
            WTSSessionInfo,
            &mut buffer,
            &mut bytes,
        );
        if ok == 0 || buffer.is_null() {
            return None;
        }
        let whole = bytes as usize >= std::mem::size_of::<WTSINFOW>();
        let info = whole.then(|| std::ptr::read_unaligned(buffer.cast::<WTSINFOW>()));
        WTSFreeMemory(buffer.cast());
        info.map(|i| (i.CurrentTime, i.LogonTime))?
    };
    // Both in units of 100 ns; a session nobody signed in to says 0.
    let ticks = u64::try_from(now.checked_sub(signed_in)?).ok()?;
    (signed_in > 0).then(|| Duration::from_nanos(ticks.saturating_mul(100)))
}

#[cfg(not(windows))]
fn since_sign_in() -> Option<Duration> {
    None
}

/// When the setup finished and how long the process has been running, both in ms, so the
/// interface can place its own stages on the same clock, and how long after signing in to the PC
/// the process started, where the system tells: the first start of the day is a slow one.
#[tauri::command]
pub fn nyxs_startup_marks() -> serde_json::Value {
    let running = started().elapsed();
    serde_json::json!({
        "sinceStartMs": running.as_secs_f64() * 1000.0,
        "signedInMs": since_sign_in().map(|d| d.saturating_sub(running).as_millis() as u64),
        "setupMs": SETUP.get().map_or(0.0, |d| d.as_secs_f64() * 1000.0),
    })
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn windows_tells_when_the_user_signed_in() {
        // A service's session (a CI runner's) may have no sign-in: then there's nothing to tell.
        if let Some(d) = since_sign_in() {
            assert!(
                d > Duration::ZERO && d < Duration::from_secs(366 * 86_400),
                "{d:?}"
            );
        }
    }
}
