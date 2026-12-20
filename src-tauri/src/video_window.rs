//! Nyxs Video: the video editor as an app of its own, in the same program as Nyxs. It is a second
//! window with its own page (`video.html`), opened by the button in Nyxs' title bar, by its own
//! shortcut (`--video`) or by opening it again while Nyxs runs (`single_instance`). On Windows it
//! takes its own button in the taskbar, with its name and icon, so it reads as another app.
//!
//! Both windows live in one process: Nyxs started for the video app keeps its main window hidden,
//! and closing one window leaves the other open. The process ends with the last one, unless the
//! tray icon keeps it, as it does for Nyxs alone.

use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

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

fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::WebviewWindow<R>> {
    let _job = crate::stall_watch::doing("open-video-window");
    let builder = WebviewWindowBuilder::new(app, VIDEO_LABEL, WebviewUrl::App("video.html".into()))
        .title(NAME)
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
    builder.build()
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
    let _w = build(app).map_err(|e| format!("couldn't open Nyxs Video: {e}"))?;
    #[cfg(windows)]
    if let Err(err) = taskbar::set_identity(&_w) {
        log::warn!("Nyxs Video keeps Nyxs' taskbar button: {err}");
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
    let _ = w.set_focus();
    Ok(())
}

/// When the video window closes: with the main window hidden (Nyxs was opened for the video app,
/// or closed while it was open) and no tray icon keeping Nyxs, there is nothing left on screen,
/// so Nyxs quits.
pub fn closed<R: Runtime>(app: &AppHandle<R>) {
    let main_shown = app
        .get_window(crate::MAIN_LABEL)
        .is_some_and(|w| w.is_visible().unwrap_or(true));
    if !main_shown && !crate::tray::is_on(app) {
        let _ = app.emit_to(crate::MAIN_LABEL, LAST_WINDOW_CLOSED, ());
    }
}

/// The button in Nyxs' title bar. Async: building a window from a command on the main thread can
/// deadlock on Windows.
#[tauri::command(async)]
pub fn video_app_open<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    open(&app)
}

/// Whether Nyxs Video is open: closing Nyxs then only hides it, so the video app keeps running.
#[tauri::command]
pub fn video_app_is_open<R: Runtime>(app: AppHandle<R>) -> bool {
    app.get_window(VIDEO_LABEL).is_some()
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

    fn set(store: &IPropertyStore, key: &PROPERTYKEY, value: &str) -> windows::core::Result<()> {
        let mut wide: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
        let mut var = PROPVARIANT::default();
        // The store copies the string: `wide` outlives the call and is freed here, not by COM.
        // No PropVariantClear on it: the string is ours.
        unsafe {
            let inner = &mut *var.Anonymous.Anonymous;
            inner.vt = VT_LPWSTR;
            inner.Anonymous.pwszVal = PWSTR(wide.as_mut_ptr());
            store.SetValue(key, &var)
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
        set(&store, &ID, super::AUMID).map_err(|e| e.to_string())?;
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
        unsafe { store.Commit() }.map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::wants_video;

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
