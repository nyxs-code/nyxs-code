//! A page the agent drives, whichever browser it is in: a website's webview in the app's window, or
//! a tab of the browser with no window of a cloud computer (headless_browser). The browser tools
//! (preview_webview/agent.rs, preview_tools.rs, preview_devtools.rs, preview_frames.rs) work on it
//! and don't tell one from the other.

use std::time::Duration;

use serde_json::Value;
use tauri::AppHandle;

#[cfg(target_os = "linux")]
use crate::headless_browser::chromium;

// One at a time, for as long as a command.
#[allow(clippy::large_enum_variant)]
#[derive(Clone)]
pub enum Page {
    Webview(tauri::Webview),
    #[cfg(target_os = "linux")]
    Headless(chromium::Page),
}

/// A frame of a page: its id, the frame it is in and its `<iframe>`'s name.
pub type FrameEntry = (u32, Option<u32>, String);

/// Held while a command runs in a page, which isn't put to sleep or closed meanwhile.
pub struct InUse {
    _webview: Option<crate::preview_memory::InUse>,
    #[cfg(target_os = "linux")]
    _headless: Option<chromium::InUse>,
}

impl Page {
    /// The page the tab `tab` shows now.
    pub fn open(app: &AppHandle, tab: &str) -> Result<Self, String> {
        #[cfg(target_os = "linux")]
        if crate::host::active() {
            return chromium::find(tab).map(Self::Headless).ok_or_else(|| {
                "The browser has no page open here: it closes one that isn't used for a while. Use navigate to open it.".to_string()
            });
        }
        crate::preview_webview::find(app, tab)
            .map(Self::Webview)
            .ok_or_else(|| "This tab has no website open.".to_string())
    }

    /// Its name in the logs kept by page (requests, console, frames).
    pub fn label(&self) -> &str {
        match self {
            Self::Webview(wv) => wv.label(),
            #[cfg(target_os = "linux")]
            Self::Headless(page) => page.label(),
        }
    }

    /// Whether it is driven through the DevTools protocol: real input, requests and console
    /// followed from the browser, frames of other sites.
    pub fn has_devtools(&self) -> bool {
        match self {
            Self::Webview(_) => crate::preview_cdp::AVAILABLE,
            #[cfg(target_os = "linux")]
            Self::Headless(_) => true,
        }
    }

    pub fn in_use(&self) -> InUse {
        match self {
            Self::Webview(wv) => InUse {
                _webview: Some(crate::preview_memory::in_use(wv)),
                #[cfg(target_os = "linux")]
                _headless: None,
            },
            #[cfg(target_os = "linux")]
            Self::Headless(page) => InUse {
                _webview: None,
                _headless: Some(page.in_use()),
            },
        }
    }

    /// Runs `js` in the page and returns its value: null when it throws, a syntax error included.
    pub fn eval(&self, js: String, wait: Duration) -> Result<Value, String> {
        match self {
            Self::Webview(wv) => {
                let _awake = crate::preview_memory::in_use(wv);
                let (tx, rx) = std::sync::mpsc::channel();
                wv.eval_with_callback(js, move |out| {
                    let _ = tx.send(out);
                })
                .map_err(|e| e.to_string())?;
                let raw = rx
                    .recv_timeout(wait)
                    .map_err(|_| "The page didn't answer.".to_string())?;
                Ok(serde_json::from_str(&raw).unwrap_or(Value::Null))
            }
            #[cfg(target_os = "linux")]
            Self::Headless(page) => page.eval(None, &js, wait),
        }
    }

    /// The page's frames, those inside other frames too.
    pub fn frames(&self) -> Vec<FrameEntry> {
        match self {
            #[cfg(windows)]
            Self::Webview(wv) => crate::preview_frames::registry::list(wv),
            #[cfg(not(windows))]
            Self::Webview(_) => Vec::new(),
            #[cfg(target_os = "linux")]
            Self::Headless(page) => page.frames(),
        }
    }

    /// `eval` in one of its frames.
    pub fn eval_frame(&self, id: u32, js: String, wait: Duration) -> Result<Value, String> {
        match self {
            #[cfg(windows)]
            Self::Webview(wv) => crate::preview_frames::registry::eval(wv, id, js, wait),
            #[cfg(not(windows))]
            Self::Webview(_) => {
                let _ = (id, js, wait);
                Err("Embedded pages of other sites are only read on Windows.".into())
            }
            #[cfg(target_os = "linux")]
            Self::Headless(page) => page.eval(Some(id), &js, wait),
        }
    }

    /// Calls one DevTools method in the page and waits for its answer.
    pub fn call(&self, method: &str, params: &Value, wait: Duration) -> Result<Value, String> {
        self.call_in("", method, params, wait)
    }

    /// `call`, in the target attached as `session` (a frame of another site, see
    /// preview_devtools.rs); an empty session is the page.
    pub fn call_in(
        &self,
        session: &str,
        method: &str,
        params: &Value,
        wait: Duration,
    ) -> Result<Value, String> {
        match self {
            #[cfg(windows)]
            Self::Webview(wv) => {
                crate::preview_cdp::call_webview(wv, session, method, params, wait)
            }
            #[cfg(not(windows))]
            Self::Webview(_) => {
                let _ = (session, method, params, wait);
                Err("This needs the DevTools protocol of WebView2.".into())
            }
            #[cfg(target_os = "linux")]
            Self::Headless(page) => page.call_in(session, method, params, wait),
        }
    }

    /// What to add when the page went somewhere: that this is a tab the last one opened.
    pub fn opened_by_page(&self) -> bool {
        match self {
            Self::Webview(_) => false,
            #[cfg(target_os = "linux")]
            Self::Headless(page) => page.is_popup(),
        }
    }
}
