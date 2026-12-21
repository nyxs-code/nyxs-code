//! Nyxs Video: the video editor as an app of its own, in the same program as Nyxs. It is a second
//! window with its own page (`video.html`), opened by the button in Nyxs' title bar, by its own
//! shortcut (`--video`) or by opening it again while Nyxs runs (`single_instance`). On Windows it
//! takes its own button in the taskbar, with its name and icon, so it reads as another app.
//!
//! Both windows live in one process: Nyxs started for the video app keeps its main window hidden,
//! and closing one window leaves the other open. The process ends with the last one, unless the
//! tray icon keeps it, as it does for Nyxs alone.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::{oneshot, watch};

pub const VIDEO_LABEL: &str = "video";

/// The argument that opens Nyxs Video instead of Nyxs (the video app's shortcut).
pub const VIDEO_ARG: &str = "--video";

/// What it is called wherever the system shows it. A name, the same in every language.
const NAME: &str = "Nyxs Video";

/// Its own AppUserModelID on Windows: its taskbar button stays apart from Nyxs'.
#[cfg(windows)]
const AUMID: &str = "com.nyxs.desktop.video";

/// The event the main window gets when the video window closes and nothing else keeps Nyxs open:
/// it quits as its own Quit does, asking first when sessions are working.
const LAST_WINDOW_CLOSED: &str = "video-app:last-window-closed";

/// Whether this command line asks for Nyxs Video (the program's own path comes first).
pub fn wants_video<S: AsRef<str>>(args: &[S]) -> bool {
    args.iter().skip(1).any(|a| a.as_ref() == VIDEO_ARG)
}

/// Whether Nyxs was started to open Nyxs Video.
pub fn launched_for_video() -> bool {
    wants_video(&std::env::args().collect::<Vec<_>>())
}

fn build<R: Runtime>(app: &AppHandle<R>, focus: bool) -> tauri::Result<tauri::WebviewWindow<R>> {
    let _job = crate::stall_watch::doing("open-video-window");
    let builder = WebviewWindowBuilder::new(app, VIDEO_LABEL, WebviewUrl::App("video.html".into()))
        .title(NAME)
        .focused(focus)
        .inner_size(1408.0, 1054.0)
        .min_inner_size(800.0, 560.0)
        .resizable(true)
        .disable_drag_drop_handler()
        .background_color(tauri::window::Color(0x1f, 0x1e, 0x1d, 0xff))
        // Shown once it has its own taskbar identity: shown before, Windows files its button
        // under Nyxs'.
        .visible(false);
    // The frame as Nyxs' own (tauri.conf.json and tauri.macos.conf.json): drawn by the page, with
    // macOS' own buttons over it there.
    #[cfg(target_os = "macos")]
    let builder = builder
        .decorations(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 18.0));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false).shadow(false);
    let builder = match icon() {
        Ok(icon) => builder.icon(icon)?,
        Err(err) => {
            log::warn!("couldn't read Nyxs Video's icon: {err}");
            builder
        }
    };
    let w = builder.build()?;
    // Its page reads the clipboard as Nyxs' does (pasting a picture into the editor).
    crate::clipboard_permission::allow_clipboard_read_in(&w);
    log::info!("Nyxs Video's page may read the clipboard");
    Ok(w)
}

/// Its icon, in the window's corner and its taskbar button (Nyxs' own is the program's).
fn icon() -> Result<tauri::image::Image<'static>, String> {
    let mut decoder = png::Decoder::new(&include_bytes!("../icons/video/256x256.png")[..]);
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).map_err(|e| e.to_string())?;
    if info.color_type != png::ColorType::Rgba {
        return Err(format!("expected RGBA, got {:?}", info.color_type));
    }
    buf.truncate(info.buffer_size());
    Ok(tauri::image::Image::new_owned(buf, info.width, info.height))
}

/// Opens Nyxs Video, or brings it to the front when it is already open.
pub fn open<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    if let Some(w) = app.get_window(VIDEO_LABEL) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    open_new(app, true)
}

/// Builds and shows the window; without `focus` it stays behind what the user is working in (an
/// agent's tool call opened it, not the user).
fn open_new<R: Runtime>(app: &AppHandle<R>, focus: bool) -> Result<(), String> {
    let _w = build(app, focus).map_err(|e| format!("couldn't open Nyxs Video: {e}"))?;
    log::info!("Nyxs Video's window is built");
    // On the window's own thread, where COM is set up (a command runs on another).
    #[cfg(windows)]
    {
        // Already there when Nyxs starts for the video app (`start_window::open`, in setup):
        // waiting on the queue from it would wait on itself.
        let done = if std::thread::current().name() == Some("main") {
            Ok(taskbar::set_identity(&_w))
        } else {
            let (tx, rx) = std::sync::mpsc::channel();
            let win = _w.clone();
            _w.run_on_main_thread(move || {
                let _ = tx.send(taskbar::set_identity(&win));
            })
            .map_err(|e| e.to_string())
            .and_then(|()| {
                rx.recv_timeout(std::time::Duration::from_secs(5))
                    .map_err(|e| e.to_string())
            })
        };
        match done {
            Ok(Ok(())) => log::info!("Nyxs Video has its own taskbar button"),
            Ok(Err(err)) | Err(err) => log::warn!("Nyxs Video keeps Nyxs' taskbar button: {err}"),
        }
    }
    let w = app
        .get_window(VIDEO_LABEL)
        .ok_or_else(|| "Nyxs Video's window closed as it opened".to_string())?;
    // The strips that resize a window without a frame (see `start_window::open`).
    #[cfg(windows)]
    let _ = w.set_resizable(true);
    // On the display Nyxs is on: the button that opens it is there.
    let display = app
        .get_window(crate::MAIN_LABEL)
        .and_then(|m| m.current_monitor().ok().flatten());
    crate::start_window::place(&w, display);
    let _ = w.show();
    if focus {
        let _ = w.set_focus();
    }
    Ok(())
}

/// Whether the user has had Nyxs' own window on screen in this run. Started from Nyxs Video's
/// shortcut, Nyxs never showed: the video app is all the user opened.
static MAIN_EVER_SHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Nyxs' window was shown (at start, from the tray, opening Nyxs again).
pub fn main_shown() {
    MAIN_EVER_SHOWN.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// Whether closing the video window quits: nothing else is on screen, and nothing the user
/// opened keeps running (the tray keeps Nyxs only once Nyxs itself was opened).
fn quits_on_close(main_visible: bool, tray_on: bool, main_ever_shown: bool) -> bool {
    !main_visible && (!tray_on || !main_ever_shown)
}

/// When the video window closes: with the main window hidden (Nyxs was opened for the video app,
/// or closed while it was open) and nothing keeping Nyxs, Nyxs quits.
pub fn closed<R: Runtime>(app: &AppHandle<R>) {
    page_gone();
    let main_visible = app
        .get_window(crate::MAIN_LABEL)
        .is_some_and(|w| w.is_visible().unwrap_or(true));
    if quits_on_close(
        main_visible,
        crate::tray::is_on(app),
        MAIN_EVER_SHOWN.load(std::sync::atomic::Ordering::SeqCst),
    ) {
        let _ = app.emit_to(crate::MAIN_LABEL, LAST_WINDOW_CLOSED, ());
    }
}

// The agent's video tools. Agents run in the main window, but the editor's document has one
// owner, the video window: each call goes there, is run against the live editor, and its answer
// comes back. A call made while the window is closed opens it and waits for its page.

const TOOL_CALL_EVENT: &str = "video-relay-call";
const TOOL_CANCEL_EVENT: &str = "video-relay-cancel";
const OPEN_EVENT: &str = "video-app-open";
/// What the main window hears when the video page is listening again (opened or reloaded).
const READY_EVENT: &str = "video-app-ready";

/// How long a call waits for a closed or reloading window's page, as the tools wait for the
/// editor (LIVE_WAIT_MS in videoControl.ts).
const READY_WAIT: Duration = Duration::from_secs(20);
/// A render can take long, but a page that never answers mustn't hold the agent forever.
const REPLY_TIMEOUT: Duration = Duration::from_secs(60 * 60);

type Reply = oneshot::Sender<serde_json::Value>;

/// Whether the video page has said it runs the tools (`video_app_ready`).
fn ready() -> &'static watch::Sender<bool> {
    static READY: OnceLock<watch::Sender<bool>> = OnceLock::new();
    READY.get_or_init(|| watch::Sender::new(false))
}

/// The calls the video page hasn't answered yet, by the id the main window gave them.
fn waiting() -> &'static Mutex<HashMap<String, Reply>> {
    static WAITING: OnceLock<Mutex<HashMap<String, Reply>>> = OnceLock::new();
    WAITING.get_or_init(Default::default)
}

/// What Nyxs asks the video window to open, kept until its page takes it.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VideoAppOpen {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slug: Option<String>,
}

fn pending_open() -> &'static Mutex<Option<VideoAppOpen>> {
    static OPEN: OnceLock<Mutex<Option<VideoAppOpen>>> = OnceLock::new();
    OPEN.get_or_init(Default::default)
}

/// The video page started loading again or its window closed: the calls it had were lost with
/// it. Dropping their replies fails each at once, so the agent calls again instead of waiting.
pub fn page_gone() {
    ready().send_replace(false);
    waiting().lock().unwrap_or_else(|e| e.into_inner()).clear();
}

/// The video page started loading (opened or Ctrl+R): its calls are gone and its players with
/// them (see `player::mark_all_idle`).
pub fn page_started() {
    page_gone();
    crate::video::player_mark_all_idle();
}

/// Waits until the video page runs the tools, opening its window (behind the user's) if needed.
async fn wait_ready<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    if *ready().borrow() {
        return Ok(());
    }
    let mut rx = ready().subscribe();
    if app.get_window(VIDEO_LABEL).is_none() {
        open_new(app, false)?;
    }
    let opened = matches!(
        tokio::time::timeout(READY_WAIT, rx.wait_for(|r| *r)).await,
        Ok(Ok(_))
    );
    if opened {
        Ok(())
    } else {
        Err("Nyxs Video didn't open in time. Call the tool again.".into())
    }
}

#[derive(Clone, Serialize)]
struct ToolCall {
    id: String,
    request: serde_json::Value,
}

/// The answer, or the error the agent gets when the page went away or never answered.
async fn reply_or_error(
    rx: oneshot::Receiver<serde_json::Value>,
    id: &str,
    timeout: Duration,
) -> Result<serde_json::Value, String> {
    match tokio::time::timeout(timeout, rx).await {
        Ok(Ok(reply)) => Ok(reply),
        Ok(Err(_)) => Err(
            "Nyxs Video reloaded or closed before answering this call. Call the tool again.".into(),
        ),
        Err(_) => {
            waiting()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(id);
            Err("Nyxs Video didn't answer in time.".into())
        }
    }
}

/// Runs one video tool call in the video window and answers with what its page replied. `id` is
/// the caller's, so it can cancel the call (`video_relay_cancel`) while it runs.
#[tauri::command(async)]
pub async fn video_relay_call<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    wait_ready(&app).await?;
    let (tx, rx) = oneshot::channel();
    waiting()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id.clone(), tx);
    // The page went away between the wait and the insert: its reload cleared the map before.
    if !*ready().borrow() {
        waiting()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
        return Err("Nyxs Video reloaded before this call reached it. Call the tool again.".into());
    }
    let call = ToolCall {
        id: id.clone(),
        request,
    };
    if let Err(e) = app.emit_to(VIDEO_LABEL, TOOL_CALL_EVENT, call) {
        waiting()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
        return Err(format!("couldn't reach Nyxs Video: {e}"));
    }
    reply_or_error(rx, &id, REPLY_TIMEOUT).await
}

/// The video page's answer to a `video-tool-call` event.
#[tauri::command]
pub fn video_relay_reply(id: String, response: serde_json::Value) {
    if let Some(tx) = waiting()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id)
    {
        let _ = tx.send(response);
    }
}

/// The agent's turn ended while the call ran: the video page stops it.
#[tauri::command]
pub fn video_relay_cancel<R: Runtime>(app: AppHandle<R>, id: String) {
    if waiting()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains_key(&id)
    {
        let _ = app.emit_to(VIDEO_LABEL, TOOL_CANCEL_EVENT, id);
    }
}

/// The video page listens for tool calls. Only that page counts: another window saying so would
/// send the calls nowhere.
#[tauri::command]
pub fn video_app_ready<R: Runtime>(app: AppHandle<R>, webview: tauri::Webview<R>) {
    if webview.label() != VIDEO_LABEL {
        return;
    }
    ready().send_replace(true);
    // Main tells the page again what its chats are doing (a reload forgot it).
    let _ = app.emit_to(crate::MAIN_LABEL, READY_EVENT, ());
}

/// The button in Nyxs' title bar, and Nyxs asking it to open a project or a file (`request`):
/// kept until the page takes it with `video_app_take_open`, after a `video-app-open` event. Async:
/// building a window from a command on the main thread can deadlock on Windows.
#[tauri::command(async)]
pub fn video_app_open<R: Runtime>(
    app: AppHandle<R>,
    request: Option<VideoAppOpen>,
) -> Result<(), String> {
    let asked = request.is_some();
    if let Some(request) = request {
        *pending_open().lock().unwrap_or_else(|e| e.into_inner()) = Some(request);
    }
    open(&app)?;
    // A page still loading takes it once it listens; this only wakes a page that already does.
    if asked {
        let _ = app.emit_to(VIDEO_LABEL, OPEN_EVENT, ());
    }
    Ok(())
}

/// What Nyxs last asked the video window to open, once: a second call gets None.
#[tauri::command]
pub fn video_app_take_open() -> Option<VideoAppOpen> {
    pending_open()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
}

/// Whether Nyxs Video is open: closing Nyxs then only hides it, so the video app keeps running.
#[tauri::command]
pub fn video_app_is_open<R: Runtime>(app: AppHandle<R>) -> bool {
    app.get_window(VIDEO_LABEL).is_some()
}

/// The account menu's "Open Nyxs Code": Nyxs' own window to the front, as from the tray.
#[tauri::command]
pub fn video_app_show_main<R: Runtime>(app: AppHandle<R>) {
    crate::tray::show_main(&app);
}

/// The account was signed out from Nyxs Video: Nyxs starts again on its sign-in page, on screen,
/// and the video window goes, since nothing in it works without an account.
#[tauri::command]
pub fn video_app_signed_out<R: Runtime>(app: AppHandle<R>) {
    crate::tray::show_main(&app);
    if let Some(main) = app.get_webview("main") {
        let _ = main.reload();
    }
    if let Some(w) = app.get_window(VIDEO_LABEL) {
        let _ = w.close();
    }
}

#[cfg(windows)]
mod taskbar {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::{HWND, PROPERTYKEY};
    use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
    use windows::Win32::System::Variant::VT_LPWSTR;
    use windows::Win32::UI::Shell::PropertiesSystem::{
        IPropertyStore, SHGetPropertyStoreForWindow,
    };

    /// The shell's System.AppUserModel properties: {9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}.
    const FMTID: windows::core::GUID =
        windows::core::GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3);
    const ID: PROPERTYKEY = PROPERTYKEY {
        fmtid: FMTID,
        pid: 5,
    };
    const RELAUNCH_COMMAND: PROPERTYKEY = PROPERTYKEY {
        fmtid: FMTID,
        pid: 2,
    };
    const RELAUNCH_ICON: PROPERTYKEY = PROPERTYKEY {
        fmtid: FMTID,
        pid: 3,
    };
    const RELAUNCH_NAME: PROPERTYKEY = PROPERTYKEY {
        fmtid: FMTID,
        pid: 4,
    };

    /// As `InitPropVariantFromString` (an inline helper, not exported): the string in COM's own
    /// memory, freed by `PropVariantClear` after the store copied it.
    fn set(store: &IPropertyStore, key: &PROPERTYKEY, value: &str) -> windows::core::Result<()> {
        use windows::Win32::System::Com::CoTaskMemAlloc;
        use windows::Win32::System::Com::StructuredStorage::PropVariantClear;
        let wide: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            let ptr = CoTaskMemAlloc(wide.len() * 2) as *mut u16;
            if ptr.is_null() {
                return Err(windows::core::Error::from(
                    windows::Win32::Foundation::E_OUTOFMEMORY,
                ));
            }
            std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
            let mut var = PROPVARIANT::default();
            let inner = &mut *var.Anonymous.Anonymous;
            inner.vt = VT_LPWSTR;
            inner.Anonymous.pwszVal = PWSTR(ptr);
            let result = store.SetValue(key, &var);
            let _ = PropVariantClear(&mut var);
            result
        }
    }

    /// Gives the window its own taskbar button: its ID, and what pinning it starts again (this
    /// program with `--video`), under its name and icon.
    pub fn set_identity<R: tauri::Runtime>(w: &tauri::WebviewWindow<R>) -> Result<(), String> {
        let hwnd = w.hwnd().map_err(|e| e.to_string())?;
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe = exe.to_string_lossy();
        let store: IPropertyStore =
            unsafe { SHGetPropertyStoreForWindow(HWND(hwnd.0 as _)) }.map_err(|e| e.to_string())?;
        let command = format!("\"{exe}\" {}", super::VIDEO_ARG);
        // What pinning relaunches first, the ID last (Microsoft's order for these properties).
        set(&store, &RELAUNCH_COMMAND, &command).map_err(|e| e.to_string())?;
        set(&store, &RELAUNCH_NAME, super::NAME).map_err(|e| e.to_string())?;
        // The installer puts the icon file next to the program; without it Windows draws the
        // window's own.
        let icon = std::path::Path::new(&*exe).with_file_name("nyxs-video.ico");
        if icon.exists() {
            set(
                &store,
                &RELAUNCH_ICON,
                &format!("{},0", icon.to_string_lossy()),
            )
            .map_err(|e| e.to_string())?;
        }
        set(&store, &ID, super::AUMID).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One test for the relay's state: it is global, and tests run in parallel.
    #[test]
    fn a_call_gets_its_reply_or_fails_when_the_page_goes() {
        tauri::async_runtime::block_on(async {
            let (tx, rx) = oneshot::channel();
            waiting().lock().unwrap().insert("a".into(), tx);
            video_relay_reply("a".into(), serde_json::json!({ "text": "done" }));
            let reply = reply_or_error(rx, "a", Duration::from_secs(5)).await;
            assert_eq!(reply.unwrap()["text"], "done");
            // An answer for a call nobody waits for is dropped.
            video_relay_reply("gone".into(), serde_json::json!({}));

            let (tx, rx) = oneshot::channel();
            waiting().lock().unwrap().insert("b".into(), tx);
            ready().send_replace(true);
            page_gone();
            assert!(!*ready().borrow());
            let err = reply_or_error(rx, "b", Duration::from_secs(5))
                .await
                .unwrap_err();
            assert!(err.contains("Call the tool again"), "{err}");

            let (tx, rx) = oneshot::channel::<serde_json::Value>();
            waiting().lock().unwrap().insert("c".into(), tx);
            let err = reply_or_error(rx, "c", Duration::from_millis(10))
                .await
                .unwrap_err();
            assert!(err.contains("in time"), "{err}");
            assert!(!waiting().lock().unwrap().contains_key("c"));
        });
    }

    #[test]
    fn an_open_request_is_taken_once() {
        let request = VideoAppOpen {
            file: Some("C:/clips/a.mp4".into()),
            ..Default::default()
        };
        *pending_open().lock().unwrap() = Some(request.clone());
        assert_eq!(video_app_take_open(), Some(request));
        assert_eq!(video_app_take_open(), None);
        let parsed: VideoAppOpen = serde_json::from_str(r#"{"slug":"intro"}"#).unwrap();
        assert_eq!(parsed.slug.as_deref(), Some("intro"));
        assert_eq!(
            serde_json::to_string(&parsed).unwrap(),
            r#"{"slug":"intro"}"#
        );
    }

    #[test]
    fn closing_it_quits_only_with_nothing_else_the_user_opened() {
        // Opened alone from its shortcut: closing it quits, tray or not.
        assert!(quits_on_close(false, true, false));
        assert!(quits_on_close(false, false, false));
        // Nyxs was opened and then closed to the tray: the tray keeps it.
        assert!(!quits_on_close(false, true, true));
        // Nyxs closed with no tray while the video app was open: nothing left, it quits.
        assert!(quits_on_close(false, false, true));
        // Nyxs is on screen: only the video window goes.
        assert!(!quits_on_close(true, false, true));
    }

    #[test]
    fn only_its_argument_opens_the_video_app() {
        assert!(wants_video(&["nyxs.exe", "--video"]));
        assert!(wants_video(&["nyxs.exe", "nyxs://open", "--video"]));
        assert!(!wants_video(&["nyxs.exe"]));
        assert!(!wants_video(&["nyxs.exe", "--videos"]));
        // The program's own path never counts, whatever it is called.
        assert!(!wants_video(&["--video"]));
    }
}
