//! Working on a window while the user goes on with theirs: its controls are read, pressed and
//! filled in through UI Automation or Accessibility, and it is pictured alone, so neither the
//! mouse, the keyboard nor the focus change hands and no frame is needed.
//!
//! Without the one-session lock of `overlay.rs`, two sessions could read the same window, and the
//! numbers of one's read would be taken for the other's. So a window is one session's while it
//! works there.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// A session that hasn't touched a window for this long no longer holds it.
const HOLD: Duration = Duration::from_secs(120);

struct Claim {
    window: i64,
    chat: String,
    last: Instant,
}

#[derive(Default)]
struct Claims(Vec<Claim>);

impl Claims {
    fn claim(&mut self, window: i64, chat: &str, now: Instant) -> Result<(), String> {
        self.0.retain(|c| now.duration_since(c.last) < HOLD);
        match self.0.iter_mut().find(|c| c.window == window) {
            Some(c) if c.chat != chat => Err("Another Nyxs session is working in that window. Wait for it to finish, or ask the user.".into()),
            Some(c) => {
                c.last = now;
                Ok(())
            }
            None => {
                self.0.push(Claim {
                    window,
                    chat: chat.into(),
                    last: now,
                });
                Ok(())
            }
        }
    }

    fn release(&mut self, chat: &str) {
        self.0.retain(|c| c.chat != chat);
    }
}

fn claims() -> &'static Mutex<Claims> {
    static CLAIMS: OnceLock<Mutex<Claims>> = OnceLock::new();
    CLAIMS.get_or_init(|| Mutex::new(Claims::default()))
}

/// Takes (or keeps) `window` for `chat` before it reads it or acts on its controls.
pub(super) fn claim(window: i64, chat: &str) -> Result<(), String> {
    claims()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .claim(window, chat, Instant::now())
}

/// `chat`'s turn ended: its windows are free.
pub(super) fn release(chat: &str) {
    claims()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .release(chat);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_is_one_sessions_until_it_ends_or_goes_quiet() {
        let mut claims = Claims::default();
        let start = Instant::now();
        assert!(claims.claim(7, "a", start).is_ok());
        assert!(claims.claim(7, "a", start).is_ok());
        assert!(claims.claim(7, "b", start).is_err());
        assert!(claims.claim(8, "b", start).is_ok());
        claims.release("a");
        assert!(claims.claim(7, "b", start).is_ok());
        assert!(claims.claim(7, "a", start + HOLD).is_ok());
    }
}

#[cfg(all(test, windows))]
mod live {
    use crate::computer::{act_in_background, act_in_window, control, imp, uia, Action, Desktop};
    use std::ptr::{null, null_mut};
    use std::sync::mpsc;
    use std::time::Duration;
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetForegroundWindow, GetMessageW,
        PostThreadMessageW, RegisterClassW, SendMessageW, ShowWindow, TranslateMessage,
        BS_AUTOCHECKBOX, MSG, SW_SHOWNOACTIVATE, WM_GETTEXT, WM_QUIT, WNDCLASSW, WS_CHILD,
        WS_EX_NOACTIVATE, WS_OVERLAPPEDWINDOW, WS_VISIBLE,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    /// A window of its own with a box and a field, worked on as the agent does in the background:
    /// `cargo test --lib computer::background::live -- --ignored`. It shows for a moment and
    /// touches neither the mouse nor the focus, which is what it checks.
    #[test]
    #[ignore]
    fn ticks_a_box_and_fills_a_field_without_the_mouse_or_the_focus() {
        let (tx, rx) = mpsc::channel();
        let ui = std::thread::spawn(move || unsafe {
            let module = GetModuleHandleW(null());
            let class = wide("NyxsBackgroundTest");
            let mut wc: WNDCLASSW = std::mem::zeroed();
            wc.lpfnWndProc = Some(DefWindowProcW);
            wc.hInstance = module;
            wc.lpszClassName = class.as_ptr();
            RegisterClassW(&wc);
            let make = |class: &[u16], text: &str, style: u32, ex: u32, at: [i32; 4], parent| {
                let text = wide(text);
                CreateWindowExW(
                    ex,
                    class.as_ptr(),
                    text.as_ptr(),
                    style,
                    at[0],
                    at[1],
                    at[2],
                    at[3],
                    parent,
                    null_mut(),
                    module,
                    null(),
                )
            };
            let w = make(
                &class,
                "Nyxs test",
                WS_OVERLAPPEDWINDOW,
                WS_EX_NOACTIVATE,
                [40, 40, 360, 160],
                null_mut(),
            );
            let child = WS_CHILD | WS_VISIBLE;
            let tick = make(
                &wide("BUTTON"),
                "Remember me",
                child | BS_AUTOCHECKBOX as u32,
                0,
                [10, 10, 200, 24],
                w,
            );
            let field = make(&wide("EDIT"), "", child, 0, [10, 50, 200, 24], w);
            ShowWindow(w, SW_SHOWNOACTIVATE);
            let thread = windows_sys::Win32::System::Threading::GetCurrentThreadId();
            tx.send((w as i64, tick as isize, field as isize, thread))
                .unwrap();
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
        let (window, tick, field, thread) = rx.recv().unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let before = (unsafe { GetForegroundWindow() } as isize, imp::cursor());

        let state = uia::window_state(window).unwrap();
        println!("{}", state.tree);
        let index = |what: &str| {
            let line = state.tree.lines().find(|l| l.contains(what)).unwrap();
            let number = line.trim().trim_start_matches('[');
            number[..number.find(']').unwrap()]
                .parse::<usize>()
                .unwrap()
        };
        let token = control::token();
        let desk = Desktop { token: &token };
        let box_index = index("checkbox");
        act_in_background(&desk, window, box_index, "click", None).unwrap();
        act_in_background(
            &desk,
            window,
            index("edit"),
            "set_value",
            Some("Ana".into()),
        )
        .unwrap();

        // Added to what the field holds, then a key on its own.
        let more = Action::Type {
            text: "bel!".into(),
        };
        act_in_window(window, Some(index("edit")), more).unwrap();
        let back = Action::Key {
            keys: "BackSpace".into(),
        };
        act_in_window(window, None, back).unwrap();
        std::thread::sleep(Duration::from_millis(200));

        const BM_GETCHECK: u32 = 0x00F0;
        let ticked = unsafe { SendMessageW(tick as _, BM_GETCHECK, 0, 0) };
        let mut text = [0u16; 16];
        let len = unsafe { SendMessageW(field as _, WM_GETTEXT, 16, text.as_mut_ptr() as isize) };
        let shot = imp::window_shot(window, true);
        let after = (unsafe { GetForegroundWindow() } as isize, imp::cursor());
        unsafe { PostThreadMessageW(thread, WM_QUIT, 0, 0) };
        ui.join().unwrap();

        assert_eq!(ticked, 1);
        assert_eq!(String::from_utf16_lossy(&text[..len as usize]), "Anabel");
        assert_eq!(before.0, after.0, "the window in front changed");
        let shot = shot.unwrap();
        assert_eq!((shot.width, shot.height), (360, 160));
        use base64::Engine;
        let jpeg = base64::engine::general_purpose::STANDARD
            .decode(&shot.data)
            .unwrap();
        let out = std::env::temp_dir().join("nyxs-window-shot.jpg");
        std::fs::write(&out, jpeg).unwrap();
        println!("{} pointer {:?} -> {:?}", out.display(), before.1, after.1);
    }
}
