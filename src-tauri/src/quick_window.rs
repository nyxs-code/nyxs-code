use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, Runtime, Webview, WebviewUrl, WebviewWindowBuilder};

pub const QUICK_LABEL: &str = "quick";
const MAIN_LABEL: &str = "main";

/// Builds the window, hidden. The main thread waits while WebView2 starts the page's process: 70 ms
/// on an idle PC, 2 to 16 s in the reports of slow ones with their CPU full.
fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let _job = crate::stall_watch::doing("open-quick-window");
    // Its own page (quick.html), not the app's: only the prompt box loads.
    WebviewWindowBuilder::new(app, QUICK_LABEL, WebviewUrl::App("quick.html".into()))
        .title("Nyxs")
        .inner_size(680.0, 168.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .center()
        .visible(false)
        // Built hidden ahead of time: taking focus here made this invisible window the
        // foreground one, so the main window lost the keyboard. `reveal` focuses it.
        .focused(false)
        .build()?;
    Ok(())
}

/// Hides the window and asks its page for little memory until it shows again.
fn hide<R: Runtime>(w: &tauri::WebviewWindow<R>) {
    let _ = w.hide();
    crate::webview_idle::set_memory_low(w.as_ref(), true);
}

fn reveal<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window(QUICK_LABEL) {
        crate::webview_idle::set_memory_low(w.as_ref(), false);
        let _ = w.center();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = AsRef::<Webview<R>>::as_ref(&w).set_focus();
        let _ = w.emit_to(QUICK_LABEL, "quick:shown", ());
    }
}

fn prewarm<R: Runtime>(app: &AppHandle<R>) {
    if app.get_webview_window(QUICK_LABEL).is_some() {
        return;
    }
    match build(app) {
        Ok(()) => {
            if let Some(w) = app.get_webview_window(QUICK_LABEL) {
                crate::webview_idle::set_memory_low(w.as_ref(), true);
            }
        }
        Err(err) => log::error!("couldn't create the quick window: {err}"),
    }
}

fn toggle<R: Runtime>(app: &AppHandle<R>) {
    note_used(app);
    match app.get_webview_window(QUICK_LABEL) {
        Some(w) if w.is_visible().unwrap_or(false) => hide(&w),
        Some(_) => reveal(app),
        None => {
            prewarm(app);
            reveal(app);
        }
    }
}

/// Exists once the shortcut has opened the quick window on this computer.
fn used_mark<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    Some(app.path().app_data_dir().ok()?.join("quick-window-used"))
}

fn note_used<R: Runtime>(app: &AppHandle<R>) {
    static NOTED: AtomicBool = AtomicBool::new(false);
    if NOTED.swap(true, Ordering::Relaxed) {
        return;
    }
    let Some(mark) = used_mark(app) else { return };
    tauri::async_runtime::spawn_blocking(move || {
        // Nothing else may have made the folder yet.
        let made = mark.parent().map_or(Ok(()), std::fs::create_dir_all);
        if let Err(e) = made.and_then(|()| std::fs::write(&mark, "")) {
            log::warn!("couldn't note that the quick window is used: {e}");
        }
    });
}

/// Whether a shortcut opens the quick window: without one nothing does.
fn has_shortcut() -> bool {
    #[cfg(desktop)]
    {
        CURRENT.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }
    #[cfg(not(desktop))]
    {
        false
    }
}

/// The PC's CPU below which it has room to build a window nobody asked for yet.
const ROOM_CPU: u32 = 50;
/// Over how long that is looked at, and how often.
const LOOK: Duration = Duration::from_secs(3);
/// How long it waits for that. Past this the window is left for the shortcut to build.
const PATIENCE: Duration = Duration::from_secs(300);

/// Waits until `cpu` says the PC has room. True at once where the CPU can't be read (macOS), and
/// false when `patience` runs out.
async fn has_room(cpu: impl Fn() -> Option<u32>, every: Duration, patience: Duration) -> bool {
    let waited = async {
        loop {
            tokio::time::sleep(every).await;
            if cpu().is_none_or(|c| c < ROOM_CPU) {
                return;
            }
        }
    };
    tokio::time::timeout(patience, waited).await.is_ok()
}

/// Builds the hidden quick window ahead of its next use, so the shortcut opens it at once. The
/// main window asks once it's drawn. Building it holds the main thread, so it is done only where
/// the shortcut has been used before, and once the PC isn't busy: every start of every user froze
/// for seconds on slow PCs for a window most never open. A test run (NYXS_DATA_DIR) has no quick
/// window: its shortcut isn't registered either. Nyxs Video has none. Async: building a window from
/// a command on the main thread can deadlock on Windows.
#[tauri::command]
pub async fn quick_prewarm<R: Runtime>(app: AppHandle<R>) {
    if crate::test_data_dir::active()
        || crate::app_kind::is_video()
        || !used_mark(&app).is_some_and(|mark| mark.exists())
    {
        return;
    }
    let cpu = || crate::stall_watch::cpu_lately(LOOK);
    // The shortcut is looked at last: the app sends the user's choice after it starts.
    if has_room(cpu, LOOK, PATIENCE).await && has_shortcut() {
        prewarm(&app);
    }
}

#[tauri::command]
pub fn quick_hide<R: Runtime>(app: AppHandle<R>) {
    if let Some(w) = app.get_webview_window(QUICK_LABEL) {
        hide(&w);
    }
}

#[tauri::command]
pub fn quick_submit<R: Runtime>(app: AppHandle<R>, prompt: String) -> Result<(), String> {
    let prompt = prompt.trim().to_string();
    if prompt.is_empty() {
        return Ok(());
    }
    quick_hide(app.clone());
    // `get_window`, not `get_webview_window`: the latter is `None` while the built-in browser's
    // child webview is open in the main window.
    app.get_window(MAIN_LABEL)
        .ok_or_else(|| "the main window isn't available".to_string())?;
    crate::tray::show_main(&app);
    app.emit_to(MAIN_LABEL, "quick:prompt", prompt)
        .map_err(|e| e.to_string())
}

/// The shortcut that opens the quick window now (None: the user chose none, or it couldn't be
/// registered).
#[cfg(desktop)]
static CURRENT: std::sync::Mutex<Option<tauri_plugin_global_shortcut::Shortcut>> =
    std::sync::Mutex::new(None);

/// Whether the global shortcuts plugin is running (a test run and Nyxs Video don't start it).
#[cfg(desktop)]
static PLUGIN_READY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The shortcut before the user changes it. A development build adds Alt, so it doesn't fight
/// an installed Nyxs open at the same time for Ctrl+Shift+Space (the second one to start
/// couldn't register it). The app shows the same default (`desktopSettings.ts`).
#[cfg(desktop)]
fn default_shortcut() -> tauri_plugin_global_shortcut::Shortcut {
    use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};
    let modifiers = if cfg!(debug_assertions) {
        Modifiers::CONTROL | Modifiers::SHIFT | Modifiers::ALT
    } else {
        Modifiers::CONTROL | Modifiers::SHIFT
    };
    Shortcut::new(Some(modifiers), Code::Space)
}

#[cfg(desktop)]
pub fn register_shortcut<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

    let plugin = tauri_plugin_global_shortcut::Builder::new()
        .with_handler(move |app, pressed, event| {
            let current = *CURRENT.lock().unwrap_or_else(|e| e.into_inner());
            if current.as_ref() == Some(pressed) && event.state() == ShortcutState::Pressed {
                toggle(app);
            }
        })
        .build();
    if let Err(err) = app.plugin(plugin) {
        log::error!("couldn't start the global shortcuts plugin: {err}");
        return;
    }
    PLUGIN_READY.store(true, std::sync::atomic::Ordering::SeqCst);
    // The default until the app sends the user's choice (`quick_shortcut_set`).
    let shortcut = default_shortcut();
    match app.global_shortcut().register(shortcut) {
        Ok(()) => *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = Some(shortcut),
        Err(err) => log::warn!("{shortcut} is already in use by another app: {err}"),
    }
}

/// Changes the shortcut that opens the quick window: an accelerator ("Ctrl+Alt+K"), an empty
/// string for the default, or None for no shortcut. A shortcut another app holds is refused and
/// the previous one stays.
#[cfg(desktop)]
#[tauri::command]
pub fn quick_shortcut_set<R: Runtime>(
    app: AppHandle<R>,
    accelerator: Option<String>,
) -> Result<(), String> {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

    if !PLUGIN_READY.load(std::sync::atomic::Ordering::SeqCst) {
        return Ok(());
    }
    let wanted: Option<Shortcut> = match accelerator.as_deref().map(str::trim) {
        None => None,
        Some("") => Some(default_shortcut()),
        Some(text) => Some(
            text.parse::<Shortcut>()
                .map_err(|e| format!("\"{text}\" isn't a shortcut: {e}"))?,
        ),
    };
    let mut current = CURRENT.lock().unwrap_or_else(|e| e.into_inner());
    if *current == wanted {
        return Ok(());
    }
    let gs = app.global_shortcut();
    let old = current.take();
    if let Some(old) = old {
        let _ = gs.unregister(old);
    }
    let Some(new) = wanted else {
        return Ok(());
    };
    match gs.register(new) {
        Ok(()) => {
            *current = Some(new);
            Ok(())
        }
        Err(err) => {
            log::warn!("{new} is already in use by another app: {err}");
            if let Some(old) = old {
                if gs.register(old).is_ok() {
                    *current = Some(old);
                }
            }
            Err(format!("{new} is already in use by another app"))
        }
    }
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;
    use std::cell::Cell;
    use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};

    const SOON: Duration = Duration::from_millis(1);
    const LONG: Duration = Duration::from_secs(60);

    #[tokio::test]
    async fn the_window_waits_for_a_busy_pc_to_have_room() {
        let looks = Cell::new(0);
        let cpu = || {
            looks.set(looks.get() + 1);
            Some(if looks.get() < 4 { 100 } else { 20 })
        };
        assert!(has_room(cpu, SOON, LONG).await);
        assert_eq!(looks.get(), 4);
    }

    #[tokio::test]
    async fn a_pc_that_is_always_busy_never_builds_it_ahead() {
        assert!(!has_room(|| Some(100), SOON, Duration::from_millis(30)).await);
    }

    #[tokio::test]
    async fn a_cpu_that_cant_be_read_doesnt_hold_it() {
        assert!(has_room(|| None, SOON, LONG).await);
    }

    #[test]
    fn accelerators_from_the_settings_parse() {
        let s: Shortcut = "Ctrl+Alt+K".parse().unwrap();
        assert_eq!(
            s,
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyK)
        );
        let s: Shortcut = "Ctrl+Shift+Space".parse().unwrap();
        assert_eq!(
            s,
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space)
        );
        assert!("Ctrl+".parse::<Shortcut>().is_err());
    }
}
