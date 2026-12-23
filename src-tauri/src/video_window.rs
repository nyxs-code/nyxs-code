//! Nyxs Video's window: the main one of its process, as Nyxs Code's is of its own. Both come from
//! the same configuration (`tauri.conf.json`), changed here before the app is built: another
//! identifier, page, title and icon. The identifier alone sets apart the data folders, the browser
//! profile, the keychain service, the logs and the single instance.

use tauri::utils::config::Config;
use tauri::{Runtime, WebviewUrl};

use crate::app_kind::{self, AppKind};

/// Its page's storage on macOS, where WebKit names it after the bundle, the same for both apps: a
/// profile of its own (macOS 14 and later; before, the two share it). Never changes: another value
/// would open an empty one.
pub const PROFILE: [u8; 16] = *b"nyxs-video-app-1";

/// Turns the program's configuration into Nyxs Video's. Before the Tauri builder: its plugins and
/// the window read it as they start.
pub fn configure<R: Runtime>(context: &mut tauri::Context<R>) {
    let config = context.config_mut();
    configure_app(config);
    #[cfg(windows)]
    taskbar::name_process(&config.identifier);
    #[cfg(target_os = "linux")]
    name_program();
    match icon() {
        Ok(icon) => context.set_default_window_icon(Some(icon)),
        Err(err) => eprintln!("[nyxs] couldn't read Nyxs Video's icon: {err}"),
    }
}

fn configure_app(config: &mut Config) {
    config.identifier = app_kind::video_identifier(&config.identifier);
    for window in &mut config.app.windows {
        window.url = WebviewUrl::App("video.html".into());
        window.title = AppKind::Video.name().into();
        // On Windows a profile would move it inside the data folder, which is already its own.
        if cfg!(target_os = "macos") {
            window.profile_identifier = Some(PROFILE);
        }
    }
}

/// Its icon, in the window's corner and its taskbar button (Nyxs Code's is the program's).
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

/// What the system still needs once the window is there. Called from `setup`, on the main thread.
pub fn dress<R: Runtime>(app: &tauri::AppHandle<R>) {
    #[cfg(windows)]
    {
        use tauri::Manager;
        let Some(w) = app.get_window(crate::MAIN_LABEL) else {
            return;
        };
        if let Err(err) = taskbar::set_relaunch(&w, &app.config().identifier) {
            log::warn!("pinning Nyxs Video to the taskbar would start Nyxs Code: {err}");
        }
    }
    #[cfg(target_os = "macos")]
    set_dock_icon();
    #[cfg(not(windows))]
    let _ = app;
}

/// The Dock draws the bundle's icon, Nyxs Code's: while it runs, its own.
#[cfg(target_os = "macos")]
fn set_dock_icon() {
    use objc2::{AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let data = NSData::with_bytes(include_bytes!("../icons/video/512x512.png"));
    let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) else {
        log::warn!("couldn't read Nyxs Video's Dock icon");
        return;
    };
    // SAFETY: on the main thread, with an image that was just read.
    unsafe { NSApplication::sharedApplication(mtm).setApplicationIconImage(Some(&image)) };
}

/// The desktop groups windows, and finds their entry and icon, by the program's name, the same for
/// both apps. This one is what `nyxs-video.desktop` names (StartupWMClass). Before GTK starts.
#[cfg(target_os = "linux")]
fn name_program() {
    extern "C" {
        // GLib's, which GTK already links.
        fn g_set_prgname(name: *const std::ffi::c_char);
    }
    // SAFETY: a NUL-terminated string GLib copies.
    unsafe { g_set_prgname(c"nyxs-video".as_ptr()) };
}

/// The icon the installer puts next to the program (`windows/installer-hooks.nsh`).
#[cfg(windows)]
pub(crate) const ICON_FILE: &str = "nyxs-video.ico";
/// Puts an app's identifier on a shortcut, as its window carries it.
#[cfg(windows)]
pub(crate) use taskbar::set_app_id;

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

    pub fn set_app_id(store: &IPropertyStore, id: &str) -> windows::core::Result<()> {
        set(store, &ID, id)
    }

    /// Every window of the process goes under this ID from the start: set later, Windows would file
    /// the first one's button under Nyxs Code's.
    pub fn name_process(id: &str) {
        use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
        let id = windows::core::HSTRING::from(id);
        if let Err(e) = unsafe { SetCurrentProcessExplicitAppUserModelID(&id) } {
            eprintln!("[nyxs] Nyxs Video keeps Nyxs Code's taskbar button: {e}");
        }
    }

    /// What pinning the window's button starts again: this program with `--video`, under its name
    /// and icon. Without it Windows would pin the program alone, which is Nyxs Code.
    pub fn set_relaunch<R: tauri::Runtime>(w: &tauri::Window<R>, id: &str) -> Result<(), String> {
        let hwnd = w.hwnd().map_err(|e| e.to_string())?;
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe = exe.to_string_lossy();
        let store: IPropertyStore =
            unsafe { SHGetPropertyStoreForWindow(HWND(hwnd.0 as _)) }.map_err(|e| e.to_string())?;
        let command = format!("\"{exe}\" {}", crate::app_kind::VIDEO_ARG);
        // What pinning relaunches first, the ID last (Microsoft's order for these properties).
        set(&store, &RELAUNCH_COMMAND, &command).map_err(|e| e.to_string())?;
        set(
            &store,
            &RELAUNCH_NAME,
            crate::app_kind::AppKind::Video.name(),
        )
        .map_err(|e| e.to_string())?;
        // The installer puts the icon file next to the program; without it Windows draws the
        // window's own.
        let icon = std::path::Path::new(&*exe).with_file_name(super::ICON_FILE);
        if icon.exists() {
            set(
                &store,
                &RELAUNCH_ICON,
                &format!("{},0", icon.to_string_lossy()),
            )
            .map_err(|e| e.to_string())?;
        }
        set_app_id(&store, id).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> Config {
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
    }

    #[test]
    fn its_window_is_nyxs_codes_with_another_page_name_and_identifier() {
        let (code, mut video) = (config(), config());
        configure_app(&mut video);
        assert_eq!(video.identifier, format!("{}.video", code.identifier));
        let (from, to) = (&code.app.windows[0], &video.app.windows[0]);
        assert_eq!(to.url, WebviewUrl::App("video.html".into()));
        assert_eq!(to.title, "Nyxs Video");
        // The same window otherwise: what looks for the main one finds it in both.
        assert_eq!(to.label, crate::MAIN_LABEL);
        assert_eq!((to.width, to.height), (from.width, from.height));
        assert_eq!(to.decorations, from.decorations);
        assert_eq!(video.app.windows.len(), 1);
    }

    #[test]
    fn its_icon_can_be_read() {
        let icon = icon().unwrap();
        assert_eq!((icon.width(), icon.height()), (256, 256));
        assert_eq!(icon.rgba().len(), 256 * 256 * 4);
    }

    #[test]
    fn the_linux_entry_names_the_program_the_window_has() {
        let entry = include_str!("../linux/nyxs-video.desktop");
        assert!(entry.lines().any(|l| l == "StartupWMClass=nyxs-video"));
    }
}
