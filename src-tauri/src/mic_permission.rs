//! The microphone's permission. WebView2 asks the user once and keeps the answer, a refusal too:
//! from then on it refuses by itself, and it has no page where the user could change it. So the app
//! forgets a refusal before it asks for the microphone again.
//!
//! The system has a switch of its own. On Windows it is one for all desktop apps (only Store apps
//! get one each), and the microphone shows there as used by "Microsoft Edge WebView2".

/// Where Windows keeps its microphone switches.
#[cfg(windows)]
const CONSENT: &str =
    r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";

/// The profile `webview` keeps its permissions in.
#[cfg(windows)]
unsafe fn permissions_of(
    pw: &tauri::webview::PlatformWebview,
) -> windows_core::Result<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Profile4> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_13;
    use windows_core::Interface;
    pw.controller()
        .CoreWebView2()?
        .cast::<ICoreWebView2_13>()?
        .Profile()?
        .cast()
}

/// Forgets that the user refused the microphone to `origin` in `webview`'s profile, so it is asked
/// about again. A permission that was given stays. Not for the main thread: it waits for WebView2.
#[cfg(windows)]
pub fn forget_refusal(webview: &tauri::Webview, origin: &str) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2PermissionSettingCollectionView, COREWEBVIEW2_PERMISSION_KIND,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE,
        COREWEBVIEW2_PERMISSION_STATE_DEFAULT, COREWEBVIEW2_PERMISSION_STATE_DENY,
    };
    use webview2_com::{
        GetNonDefaultPermissionSettingsCompletedHandler, SetPermissionStateCompletedHandler,
    };
    use windows_core::{HSTRING, PWSTR};

    /// The origins refused, written as WebView2 keeps them.
    unsafe fn refused(
        all: &ICoreWebView2PermissionSettingCollectionView,
        origin: &str,
    ) -> windows_core::Result<Vec<String>> {
        let mut count = 0;
        all.Count(&mut count)?;
        let mut found = Vec::new();
        for i in 0..count {
            let setting = all.GetValueAtIndex(i)?;
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            setting.PermissionKind(&mut kind)?;
            let mut state = COREWEBVIEW2_PERMISSION_STATE::default();
            setting.PermissionState(&mut state)?;
            let mut at = PWSTR::null();
            setting.PermissionOrigin(&mut at)?;
            let at = webview2_com::take_pwstr(at);
            if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                && state == COREWEBVIEW2_PERMISSION_STATE_DENY
                && same_origin(&at, origin)
            {
                found.push(at);
            }
        }
        Ok(found)
    }

    const NO_ANSWER: &str = "WebView2 didn't answer about the microphone's permission";
    let wait = std::time::Duration::from_secs(5);

    let origin = origin.to_string();
    let (tx, rx) = std::sync::mpsc::channel::<Result<Vec<String>, String>>();
    webview
        .with_webview(move |pw| unsafe {
            let done = tx.clone();
            let handler = GetNonDefaultPermissionSettingsCompletedHandler::create(Box::new(
                move |result, all| {
                    let found = result.and_then(|()| match &all {
                        Some(all) => refused(all, &origin),
                        None => Ok(Vec::new()),
                    });
                    let _ = done.send(found.map_err(|e| e.to_string()));
                    Ok(())
                },
            ));
            let started =
                permissions_of(&pw).and_then(|p| p.GetNonDefaultPermissionSettings(&handler));
            if let Err(e) = started {
                let _ = tx.send(Err(e.to_string()));
            }
        })
        .map_err(|e| e.to_string())?;
    let found = rx.recv_timeout(wait).map_err(|_| NO_ANSWER.to_string())??;

    for at in found {
        let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
        webview
            .with_webview(move |pw| unsafe {
                let done = tx.clone();
                let handler = SetPermissionStateCompletedHandler::create(Box::new(move |result| {
                    let _ = done.send(result.map_err(|e| e.to_string()));
                    Ok(())
                }));
                let started = permissions_of(&pw).and_then(|p| {
                    p.SetPermissionState(
                        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                        &HSTRING::from(at),
                        COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
                        &handler,
                    )
                });
                if let Err(e) = started {
                    let _ = tx.send(Err(e.to_string()));
                }
            })
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(wait).map_err(|_| NO_ANSWER.to_string())??;
    }
    Ok(())
}

/// Whether two addresses have the same origin, however each is written (with its port or not).
#[cfg_attr(not(windows), allow(dead_code))]
fn same_origin(a: &str, b: &str) -> bool {
    match (tauri::Url::parse(a), tauri::Url::parse(b)) {
        (Ok(a), Ok(b)) => a.origin() == b.origin(),
        _ => false,
    }
}

/// Forgets that the user refused the calling page the microphone, so it is asked for again.
#[cfg(windows)]
#[tauri::command(async)]
pub fn mic_permission_forget(webview: tauri::Webview) -> Result<(), String> {
    let page = webview.url().map_err(|e| e.to_string())?;
    forget_refusal(&webview, page.as_str())
}

/// Elsewhere the webview keeps no answer of its own.
#[cfg(not(windows))]
#[tauri::command(async)]
pub fn mic_permission_forget(_webview: tauri::Webview) -> Result<(), String> {
    Ok(())
}

/// Whether any of the system's switches (the computer's, the user's, the desktop apps') is off.
#[cfg_attr(not(windows), allow(dead_code))]
fn any_denied(switches: &[Option<String>]) -> bool {
    switches
        .iter()
        .flatten()
        .any(|value| value.eq_ignore_ascii_case("deny"))
}

/// Whether it is the system that keeps the microphone from the app, so asking again can't help.
/// Read after the microphone failed to open: on macOS the webview always lets the app through, so
/// a refusal there is the system's.
#[tauri::command(async)]
pub fn mic_blocked_by_system() -> bool {
    #[cfg(windows)]
    {
        use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        use winreg::RegKey;
        let read = |root, path: &str| {
            RegKey::predef(root)
                .open_subkey(path)
                .and_then(|k| k.get_value::<String, _>("Value"))
                .ok()
        };
        any_denied(&[
            read(HKEY_LOCAL_MACHINE, CONSENT),
            read(HKEY_CURRENT_USER, CONSENT),
            read(HKEY_CURRENT_USER, &format!(r"{CONSENT}\NonPackaged")),
        ])
    }
    #[cfg(not(windows))]
    {
        cfg!(target_os = "macos")
    }
}

/// Opens the system's microphone privacy page.
#[tauri::command(async)]
pub fn mic_open_system_settings() -> Result<(), String> {
    #[cfg(windows)]
    let command = Some(("explorer.exe", "ms-settings:privacy-microphone"));
    #[cfg(target_os = "macos")]
    let command = Some((
        "open",
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    ));
    #[cfg(not(any(windows, target_os = "macos")))]
    let command: Option<(&str, &str)> = None;
    let Some((program, page)) = command else {
        return Ok(());
    };
    std::process::Command::new(program)
        .arg(page)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Couldn't open the microphone settings: {e}"))
}

#[cfg(test)]
mod tests {
    use super::{any_denied, same_origin};

    #[test]
    fn one_switch_off_blocks_the_microphone() {
        let on = || Some("Allow".to_string());
        assert!(!any_denied(&[on(), on(), on()]));
        assert!(any_denied(&[on(), on(), Some("Deny".to_string())]));
        assert!(any_denied(&[Some("deny".to_string()), on(), on()]));
    }

    #[test]
    fn a_switch_windows_does_not_have_blocks_nothing() {
        assert!(!any_denied(&[None, None, None]));
    }

    #[test]
    fn an_origin_is_the_same_with_its_port_or_a_path() {
        assert!(same_origin(
            "https://claude.ai:443",
            "https://claude.ai/new"
        ));
        assert!(same_origin(
            "http://tauri.localhost/",
            "http://tauri.localhost"
        ));
        assert!(!same_origin(
            "https://claude.ai.example.com",
            "https://claude.ai"
        ));
        assert!(!same_origin("*", "https://claude.ai"));
    }
}
