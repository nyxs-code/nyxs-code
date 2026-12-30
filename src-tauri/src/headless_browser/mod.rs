//! The browser of the agents of a cloud computer (`nyxs --host`), where there is no window to show
//! one in: a Chromium without a window that Nyxs runs and drives through the DevTools protocol.
//!
//! The agent's tools are the built-in browser's own (src/lib/browserTools.ts), and so is what
//! answers them: the page's bridge (agent/preview_agent.js) and preview_webview/agent.rs,
//! preview_tools.rs, preview_devtools.rs and preview_frames.rs, which work on a `Page`
//! (preview_page.rs). Here is only what the app's window does for the others: opening a page in a
//! tab, its picture and closing it. `src/host/browser.ts` calls these.

#[cfg(target_os = "linux")]
pub mod chromium;

use serde::Serialize;

/// Where a tab is once it opened an address.
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub url: String,
    pub title: String,
    /// Whether it finished loading.
    pub complete: bool,
}

/// A picture of a page: a JPEG (base64) of `width`x`height`, from an area of `source_width`x
/// `source_height` CSS pixels, also saved at `path`, for the agent to show it in its reply.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Shot {
    pub data: String,
    pub width: u32,
    pub height: u32,
    pub source_width: u32,
    pub source_height: u32,
    pub path: Option<String>,
}

/// Runs what talks to the browser off the async threads, and only in a cloud computer: elsewhere the
/// browser is the app's own.
async fn in_host<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    if !cfg!(target_os = "linux") || !crate::host::active() {
        return Err("Not a cloud computer".into());
    }
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|e| e.to_string())?
}

/// Opens `url` in the tab `tab` of the chat `chat`, a new one if there is none, or loads what the
/// tab shows again without it; waits for the page to load.
#[tauri::command]
pub async fn headless_browser_open(
    chat: String,
    tab: String,
    url: Option<String>,
) -> Result<Opened, String> {
    in_host(move || {
        #[cfg(target_os = "linux")]
        return chromium::navigate(&chat, &tab, url.as_deref());
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (chat, tab, url);
            Ok(Opened::default())
        }
    })
    .await
}

/// A picture of what the tab shows, or of `crop` (x, y, width and height in CSS pixels from the
/// corner of what it shows), of at most `max` pixels on its longer side.
#[tauri::command]
pub async fn headless_browser_shot(
    chat: String,
    tab: String,
    max: u32,
    crop: Option<[f64; 4]>,
) -> Result<Shot, String> {
    in_host(move || {
        #[cfg(target_os = "linux")]
        return chromium::shot(&chat, &tab, max, crop);
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (chat, tab, max, crop);
            Err("Not a cloud computer".into())
        }
    })
    .await
}

/// Closes the browser of a chat, with its cookies and storage.
#[tauri::command]
pub async fn headless_browser_close(chat: String) -> Result<(), String> {
    in_host(move || {
        #[cfg(target_os = "linux")]
        chromium::close_chat(&chat);
        #[cfg(not(target_os = "linux"))]
        let _ = chat;
        Ok(())
    })
    .await
}
