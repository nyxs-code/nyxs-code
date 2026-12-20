//! Loads a cookie profile in WebView2 before its first webview needs it.
//!
//! Making a webview runs a message loop of its own on the main thread until WebView2 has the
//! controller (wry's `create_controller`), and the app's event loop waits all that time. The first
//! webview of a profile is the slow one: WebView2 reads the profile from the disk, and with the disk
//! or the CPU busy that took 1-2 s (reports of `open-browser-page`). Asking WebView2 for a hidden
//! controller of that profile without waiting for it on the main thread loads the profile while the
//! app goes on. The webview made next finds it ready, and holds the main thread about half as long:
//! starting the page's own process is still waited for there.
//!
//! Every webview of a named profile waits for that (`ready`) before it is made. A tab that still
//! waits for its server asks even earlier (`preview_warm`).

use tauri::AppHandle;

use super::profiles::profile_key;

/// Loads the profile a tab is about to open a page with. Nothing to do on macOS and Linux, whose
/// webviews are made without such a wait.
#[tauri::command]
pub async fn preview_warm(app: AppHandle, profile: Option<String>) -> Result<(), String> {
    let profile = profile_key(profile);
    #[cfg(windows)]
    imp::warm(&app, &profile).await;
    #[cfg(not(windows))]
    let _ = (app, profile);
    Ok(())
}

/// Waits, off the main thread, until WebView2 has `profile` loaded. It returns anyway when that
/// fails or takes too long: the webview is then made as if nothing had been loaded.
pub(super) async fn ready(app: &AppHandle, profile: &str) {
    #[cfg(windows)]
    if imp::warm(app, profile).await {
        imp::wait(&crate::browser_profiles::profile_id(profile)).await;
    }
    #[cfg(not(windows))]
    let _ = (app, profile);
}

/// `ready`, for a profile already in the app's WebView2 folder, by its identifier.
#[cfg(windows)]
pub(super) async fn ready_id(app: &AppHandle, id: [u8; 16]) {
    imp::load(app, id);
    imp::wait(&id).await;
}

/// `profile` has a webview of its own now, which keeps it loaded.
pub(super) fn opened(app: &AppHandle, profile: &str) {
    #[cfg(windows)]
    opened_id(app, crate::browser_profiles::profile_id(profile));
    #[cfg(not(windows))]
    let _ = (app, profile);
}

#[cfg(windows)]
pub(super) fn opened_id(app: &AppHandle, id: [u8; 16]) {
    imp::release(app, &id, None);
}

#[cfg(windows)]
mod imp {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Mutex;
    use std::time::Duration;

    use tauri::{AppHandle, Manager};
    use tokio::sync::watch;
    use webview2_com::CreateCoreWebView2ControllerCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, ICoreWebView2Environment10, ICoreWebView2_2,
    };
    use windows::Win32::Foundation::HWND;
    use windows_core::{Interface, HSTRING};

    use super::super::pages::with_pages;
    use super::super::profiles::{app_web_dir, has_cookie_keeper, profiles_dir, PRIVATE};

    /// A profile's identifier (`browser_profiles::profile_id`).
    type Id = [u8; 16];

    /// How long a loaded profile waits for its tab: a server that never came up shouldn't keep
    /// it in memory.
    const UNUSED: Duration = Duration::from_secs(120);
    /// How long a webview waits for its profile. Past this it's made all the same, with the main
    /// thread waiting: late is better than a page that never opens.
    const PATIENCE: Duration = Duration::from_secs(10);

    /// A profile asked for and not let go yet.
    struct Asked {
        /// So a timer of an earlier turn never lets go of a later one.
        turn: u64,
        /// True once WebView2 has the profile. Dropped when it fails or is let go, which ends the
        /// wait of whoever is at it.
        loaded: watch::Sender<bool>,
    }

    static ASKED: Mutex<Option<HashMap<Id, Asked>>> = Mutex::new(None);
    static TURN: AtomicU64 = AtomicU64::new(0);

    thread_local! {
        /// The hidden controllers, on the main thread that made them (WebView2 is single-threaded).
        static WARM: RefCell<HashMap<Id, ICoreWebView2Controller>> = RefCell::new(HashMap::new());
    }

    fn asked<R>(f: impl FnOnce(&mut HashMap<Id, Asked>) -> R) -> R {
        f(ASKED
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_or_insert_with(HashMap::new))
    }

    /// Notes that the profile is asked for, and gives its turn; None when it already was.
    fn ask(id: Id) -> Option<u64> {
        asked(|a| {
            if a.contains_key(&id) {
                return None;
            }
            let turn = TURN.fetch_add(1, Ordering::Relaxed) + 1;
            let loaded = watch::Sender::new(false);
            a.insert(id, Asked { turn, loaded });
            Some(turn)
        })
    }

    /// Tells those waiting that WebView2 has the profile. False when it was let go already.
    fn loaded(id: &Id) -> bool {
        asked(|a| {
            a.get(id).is_some_and(|asked| {
                asked.loaded.send_replace(true);
                true
            })
        })
    }

    /// Forgets the profile; with `turn`, only if it is still that turn's. False when it wasn't there.
    fn forget(id: &Id, turn: Option<u64>) -> bool {
        asked(|a| match (a.get(id), turn) {
            (None, _) => false,
            (Some(asked), Some(turn)) if asked.turn != turn => false,
            _ => a.remove(id).is_some(),
        })
    }

    /// Starts loading a profile by its key, unless a webview has it loaded already. False when
    /// there's nothing to wait for.
    pub(super) async fn warm(app: &AppHandle, profile: &str) -> bool {
        if profile == PRIVATE
            || has_cookie_keeper(app, profile)
            || with_pages(|pages| pages.values().any(|p| p.profile == profile))
        {
            return false;
        }
        // A profile still in its old folder moves first, as `with_profile` does; that copies
        // files, so never on the main thread. One that couldn't move isn't loaded: WebView2 would
        // make an empty profile in its place, and the old folder would pass for a leftover.
        let (Ok(dir), Ok(web)) = (profiles_dir(app), app_web_dir(app)) else {
            return false;
        };
        let dir = dir.join(profile);
        let id = crate::browser_profiles::profile_id(profile);
        let moved = tauri::async_runtime::spawn_blocking(move || {
            crate::browser_profiles::migrate(&dir, &web, &id)
        })
        .await;
        if !matches!(moved, Ok(Ok(()))) {
            return false;
        }
        load(app, id);
        true
    }

    /// Asks for the profile, once, and lets go of it if nobody uses it.
    pub(super) fn load(app: &AppHandle, id: Id) {
        let Some(turn) = ask(id) else {
            return;
        };
        let started = app.get_webview("main").is_some_and(|main| {
            main.with_webview(move |pw| {
                if let Err(e) = unsafe { start(&pw.controller(), id) } {
                    log::warn!("couldn't load the browser profile ahead: {e}");
                    forget(&id, Some(turn));
                }
            })
            .is_ok()
        });
        if !started {
            forget(&id, Some(turn));
            return;
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(UNUSED).await;
            release(&app, &id, Some(turn));
        });
    }

    /// Waits until the profile is loaded, couldn't be, or `PATIENCE` is up.
    pub(super) async fn wait(id: &Id) {
        wait_for(id, PATIENCE).await;
    }

    async fn wait_for(id: &Id, patience: Duration) {
        let Some(mut loaded) = asked(|a| a.get(id).map(|asked| asked.loaded.subscribe())) else {
            return;
        };
        let waited = tokio::time::timeout(patience, async {
            let _ = loaded.wait_for(|loaded| *loaded).await;
        });
        if waited.await.is_err() {
            log::warn!("the browser profile took over {patience:?} to load; not waiting any more");
        }
    }

    /// Asks WebView2 for a hidden controller of the profile, without waiting for it.
    unsafe fn start(main: &ICoreWebView2Controller, id: Id) -> windows_core::Result<()> {
        let mut parent = HWND::default();
        main.ParentWindow(&mut parent)?;
        let env = main
            .CoreWebView2()?
            .cast::<ICoreWebView2_2>()?
            .Environment()?
            .cast::<ICoreWebView2Environment10>()?;
        let options = env.CreateCoreWebView2ControllerOptions()?;
        // The name Tauri gives a profile identifier (tauri-runtime-wry's `profile_name`).
        let name: String = id.iter().map(|b| format!("{b:02x}")).collect();
        options.SetProfileName(&HSTRING::from(name))?;
        let handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
            move |result, controller| {
                match (result, controller) {
                    (Ok(()), Some(controller)) => {
                        let _ = controller.SetIsVisible(false);
                        // One let go of already, by a tab that came first or by the timer, closes.
                        let extra = if loaded(&id) {
                            WARM.with(|w| w.borrow_mut().insert(id, controller))
                        } else {
                            Some(controller)
                        };
                        if let Some(extra) = extra {
                            let _ = extra.Close();
                        }
                    }
                    (result, _) => {
                        log::warn!("couldn't load the browser profile ahead: {result:?}");
                        forget(&id, None);
                    }
                }
                Ok(())
            },
        ));
        env.CreateCoreWebView2ControllerWithOptions(parent, &options, &handler)
    }

    /// Closes the profile's hidden controller; with `turn`, only if it is still that turn's.
    pub(super) fn release(app: &AppHandle, id: &Id, turn: Option<u64>) {
        if !forget(id, turn) {
            return;
        }
        let id = *id;
        let _ = app.run_on_main_thread(move || {
            if let Some(controller) = WARM.with(|w| w.borrow_mut().remove(&id)) {
                let _ = unsafe { controller.Close() };
            }
        });
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        const LONG: Duration = Duration::from_secs(60);

        /// Whether a wait for the profile is over, after giving it every chance to end.
        async fn ends(waiting: &mut tokio::task::JoinHandle<()>) -> bool {
            for _ in 0..20 {
                tokio::task::yield_now().await;
            }
            waiting.is_finished()
        }

        #[tokio::test]
        async fn a_page_waits_for_a_load_already_under_way() {
            let id = [1; 16];
            let turn = ask(id).expect("nobody asked for it yet");
            assert!(ask(id).is_none(), "it is asked for once");
            let mut waiting = tokio::spawn(async move { wait_for(&id, LONG).await });
            assert!(!ends(&mut waiting).await);
            assert!(loaded(&id));
            assert!(ends(&mut waiting).await);
            // And one that comes later doesn't wait.
            wait_for(&id, LONG).await;
            assert!(forget(&id, Some(turn)));
        }

        #[tokio::test]
        async fn a_load_that_fails_lets_the_page_open() {
            let id = [2; 16];
            ask(id);
            let mut waiting = tokio::spawn(async move { wait_for(&id, LONG).await });
            assert!(!ends(&mut waiting).await);
            assert!(forget(&id, None));
            assert!(ends(&mut waiting).await);
            assert!(!loaded(&id), "what arrives now is closed, not kept");
        }

        #[tokio::test]
        async fn a_load_that_never_ends_lets_the_page_open() {
            let id = [3; 16];
            ask(id);
            wait_for(&id, Duration::from_millis(1)).await;
            assert!(forget(&id, None));
        }

        #[test]
        fn an_old_timer_leaves_a_later_load_alone() {
            let id = [4; 16];
            let first = ask(id).unwrap();
            assert!(forget(&id, None));
            let second = ask(id).unwrap();
            assert!(!forget(&id, Some(first)));
            assert!(forget(&id, Some(second)));
        }
    }
}
