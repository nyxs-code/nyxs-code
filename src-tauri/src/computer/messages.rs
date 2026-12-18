//! Clicks, keys and text for a window in the background, as window messages sent to its app: the
//! user's mouse, keyboard and window in front stay theirs. Classic apps, browsers and Electron
//! take them; apps that read the mouse and keyboard themselves (WPF, Store apps) don't, and are
//! refused rather than left to look as if it had worked.
//!
//! Left for the front on purpose: right clicks (their menu would open over the user's work and
//! take the keyboard), drags and shortcuts with modifiers (an app asks the real keyboard which are
//! down), and anything typed into a terminal, which would run commands with no frame on screen.

#[cfg(windows)]
pub(super) use win::{
    came_forward, click, click_to_type, front, press_keys, scroll_wheel, shows_page, type_text,
};

/// Why an action needs the window in front.
pub(super) const IN_FRONT: &str = "can't be done in the background. Make the same call without background: it brings the window to the front and uses the mouse and keyboard.";

/// What a window's class says about sending it messages.
#[derive(Debug, PartialEq)]
enum Takes {
    Messages,
    /// Reads the mouse and keyboard itself: messages go unnoticed.
    Nothing,
    /// What's typed there runs.
    Commands,
}

#[cfg_attr(not(windows), allow(dead_code))]
fn takes(class: &str) -> Takes {
    let class = class.to_ascii_lowercase();
    const TERMINALS: [&str; 7] = [
        "consolewindowclass",
        "cascadia_hosting_window_class",
        "mintty",
        "putty",
        "virtualconsoleclass",
        "alacritty",
        "org.wezfurlong.wezterm",
    ];
    const OWN_INPUT: [&str; 6] = [
        "hwndwrapper[",
        "windows.ui.",
        "applicationframe",
        "microsoft.ui.",
        "winuidesktopwin32windowclass",
        "inputsitewindowclass",
    ];
    if TERMINALS.contains(&class.as_str()) {
        Takes::Commands
    } else if OWN_INPUT.iter().any(|c| class.starts_with(c)) {
        Takes::Nothing
    } else {
        Takes::Messages
    }
}

/// Whether a window of this class is a browser engine's, which shows a web page.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_engine(class: &str) -> bool {
    class.starts_with("Chrome_WidgetWin")
        || class == "Chrome_RenderWidgetHostHWND"
        || class == "MozillaWindowClass"
}

#[cfg(not(windows))]
mod other {
    use super::IN_FRONT;
    pub fn click(_: i64, _: i32, _: i32, _: u32) -> Result<bool, String> {
        Ok(false)
    }
    pub fn click_to_type(_: i64, _: (i32, i32)) -> Result<(), String> {
        Err(format!("Typing {IN_FRONT}"))
    }
    pub fn type_text(_: i64, _: &str) -> Result<(), String> {
        Err(format!("Typing {IN_FRONT}"))
    }
    pub fn press_keys(_: i64, _: Option<(i32, i32)>, _: &str) -> Result<(), String> {
        Err(format!("Pressing keys {IN_FRONT}"))
    }
    pub fn scroll_wheel(_: i64, _: Option<(i32, i32)>, _: i32, _: i32) -> Result<(), String> {
        Err(format!("Scrolling {IN_FRONT}"))
    }
    pub fn front() -> i64 {
        0
    }
    pub fn shows_page(_: i64) -> bool {
        false
    }
    pub fn came_forward(_: i64, _: i64) -> bool {
        false
    }
}
#[cfg(not(windows))]
pub(super) use other::{
    came_forward, click, click_to_type, front, press_keys, scroll_wheel, shows_page, type_text,
};

#[cfg(windows)]
mod win {
    use super::{is_engine, takes, Takes, IN_FRONT};
    use crate::computer::imp;
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    use std::thread::sleep;
    use std::time::Duration;
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, POINT};
    use windows_sys::Win32::Graphics::Gdi::ScreenToClient;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        MapVirtualKeyW, MAPVK_VK_TO_VSC, VK_CAPITAL, VK_CONTROL, VK_LCONTROL, VK_LMENU, VK_LSHIFT,
        VK_LWIN, VK_MENU, VK_RCONTROL, VK_RETURN, VK_RMENU, VK_RSHIFT, VK_RWIN, VK_SHIFT,
        VK_SNAPSHOT, VK_TAB,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        ChildWindowFromPointEx, EnumChildWindows, GetClassNameW, GetForegroundWindow, IsWindow,
        PostMessageW, SetForegroundWindow, CWP_SKIPDISABLED, CWP_SKIPINVISIBLE,
        CWP_SKIPTRANSPARENT, WM_CHAR, WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN,
        WM_LBUTTONUP, WM_MOUSEHWHEEL, WM_MOUSEMOVE, WM_MOUSEWHEEL,
    };

    /// Characters sent before a pause: a window's queue holds 10,000 messages, and slow apps need
    /// a moment to get through them.
    const BURST: usize = 40;
    const PAUSE: Duration = Duration::from_millis(15);
    const KEY_PAUSE: Duration = Duration::from_millis(40);

    /// The part of each window last clicked or typed into, where keys without a control go: the
    /// system only knows the focus of the window in front.
    fn last_target() -> &'static Mutex<HashMap<i64, isize>> {
        static T: OnceLock<Mutex<HashMap<i64, isize>>> = OnceLock::new();
        T.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn class_of(h: HWND) -> String {
        let mut buf = [0u16; 256];
        let n = unsafe { GetClassNameW(h, buf.as_mut_ptr(), buf.len() as i32) };
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }

    /// Whether `window` is a browser's or an app's that shows web pages (Electron, WebView2).
    pub fn shows_page(window: i64) -> bool {
        unsafe extern "system" fn look(h: HWND, found: LPARAM) -> BOOL {
            if is_engine(&class_of(h)) {
                *(found as *mut bool) = true;
                return 0;
            }
            1
        }
        let h = window as HWND;
        let mut found = is_engine(&class_of(h));
        if !found {
            unsafe { EnumChildWindows(h, Some(look), &mut found as *mut bool as LPARAM) };
        }
        found
    }

    fn in_client(h: HWND, (x, y): (i32, i32)) -> POINT {
        let mut p = POINT { x, y };
        unsafe { ScreenToClient(h, &mut p) };
        p
    }

    /// The innermost window of `window` at a desktop point, whatever covers it on screen.
    fn inner_at(window: HWND, at: (i32, i32)) -> HWND {
        const SKIP: u32 = CWP_SKIPINVISIBLE | CWP_SKIPDISABLED | CWP_SKIPTRANSPARENT;
        let mut h = window;
        loop {
            let child = unsafe { ChildWindowFromPointEx(h, in_client(h, at), SKIP) };
            if child.is_null() || child == h {
                return h;
            }
            h = child;
        }
    }

    /// Two coordinates as a message carries them.
    fn pair(x: i32, y: i32) -> isize {
        (((y as u16 as u32) << 16) | x as u16 as u32) as isize
    }

    fn post(h: HWND, message: u32, w: usize, l: isize) -> Result<(), String> {
        if unsafe { PostMessageW(h, message, w, l) } == 0 {
            return Err("Windows didn't let Nyxs send that to the window: its app may be running as administrator, or have closed.".into());
        }
        Ok(())
    }

    /// Clicks at a desktop point of `window`. False when its app takes no clicks this way.
    pub fn click(window: i64, x: i32, y: i32, count: u32) -> Result<bool, String> {
        let h = inner_at(window as HWND, (x, y));
        if takes(&class_of(h)) == Takes::Nothing {
            return Ok(false);
        }
        const LEFT_DOWN: usize = 1;
        let p = in_client(h, (x, y));
        let at = pair(p.x, p.y);
        post(h, WM_MOUSEMOVE, 0, at)?;
        for n in 0..count.clamp(1, 2) {
            let down = if n == 0 {
                WM_LBUTTONDOWN
            } else {
                WM_LBUTTONDBLCLK
            };
            post(h, down, LEFT_DOWN, at)?;
            post(h, WM_LBUTTONUP, 0, at)?;
        }
        remember(window, h);
        Ok(true)
    }

    fn remember(window: i64, target: HWND) {
        let mut map = last_target().lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|w, _| unsafe { IsWindow(*w as HWND) } != 0);
        map.insert(window, target as isize);
    }

    /// Where the keyboard goes: the part of the window at `at`, else the one last used.
    fn keyboard_target(window: i64, at: Option<(i32, i32)>, what: &str) -> Result<HWND, String> {
        let h = match at {
            Some(at) => inner_at(window as HWND, at),
            None => last_target()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&window)
                .map(|h| *h as HWND)
                .filter(|h| unsafe { IsWindow(*h) } != 0)
                .ok_or("Say which control with element_index, or click one in the background first: in the background nothing has the focus.")?,
        };
        let refuse = |why: &str| Err(format!("{why}, so {what} {IN_FRONT}"));
        if [h, window as HWND]
            .map(|h| takes(&class_of(h)))
            .contains(&Takes::Commands)
        {
            return refuse("That is a terminal, where what is typed runs");
        }
        if takes(&class_of(h)) == Takes::Nothing {
            return refuse("That app reads the keyboard itself");
        }
        Ok(h)
    }

    /// A key's down and up. The app's own loop turns them into the character they type.
    fn press(h: HWND, vk: u16) -> Result<(), String> {
        let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } & 0xff;
        let extended = u32::from(imp::is_extended(vk)) << 24;
        let down = 1 | (scan << 16) | extended;
        post(h, WM_KEYDOWN, vk as usize, down as i32 as isize)?;
        post(
            h,
            WM_KEYUP,
            vk as usize,
            (down | 0xC000_0000) as i32 as isize,
        )
    }

    /// `press` in the middle of a text. Browsers take the characters waiting behind a key as that
    /// key's own, which lost the line break, so it goes with a moment on each side.
    fn press_apart(h: HWND, vk: u16) -> Result<(), String> {
        sleep(KEY_PAUSE);
        press(h, vk)?;
        sleep(KEY_PAUSE);
        Ok(())
    }

    /// Clicks the control at `at` for its app to give it the focus, before typing into it.
    pub fn click_to_type(window: i64, at: (i32, i32)) -> Result<(), String> {
        keyboard_target(window, Some(at), "typing")?;
        click(window, at.0, at.1, 1).map(|_| ())
    }

    /// Types where the last click in the background was.
    pub fn type_text(window: i64, text: &str) -> Result<(), String> {
        let h = keyboard_target(window, None, "typing")?;
        for (i, ch) in text.chars().filter(|c| *c != '\r').enumerate() {
            if i > 0 && i % BURST == 0 {
                sleep(PAUSE);
            }
            match ch {
                '\n' => press_apart(h, VK_RETURN)?,
                '\t' => press_apart(h, VK_TAB)?,
                _ => {
                    for &mut unit in ch.encode_utf16(&mut [0u16; 2]) {
                        post(h, WM_CHAR, unit as usize, 1)?;
                    }
                }
            }
        }
        Ok(())
    }

    /// Presses keys one after another ("Down Down Return"), none of them with modifiers.
    pub fn press_keys(window: i64, at: Option<(i32, i32)>, keys: &str) -> Result<(), String> {
        let h = keyboard_target(window, at, "pressing keys")?;
        const ALONE_USELESS: [u16; 13] = [
            VK_SHIFT,
            VK_LSHIFT,
            VK_RSHIFT,
            VK_CONTROL,
            VK_LCONTROL,
            VK_RCONTROL,
            VK_MENU,
            VK_LMENU,
            VK_RMENU,
            VK_LWIN,
            VK_RWIN,
            VK_CAPITAL,
            VK_SNAPSHOT,
        ];
        // All of them are looked at first, so a list isn't left half pressed.
        let codes = keys
            .split_whitespace()
            .map(|combo| match imp::parse_combo(combo)?.as_slice() {
                [vk] if !ALONE_USELESS.contains(vk) => Ok(*vk),
                _ => Err(format!("\"{combo}\" holds a modifier, which {IN_FRONT} A menu or button of the window that does the same can be clicked in the background.")),
            })
            .collect::<Result<Vec<u16>, String>>()?;
        for vk in codes {
            press(h, vk)?;
            sleep(KEY_PAUSE);
        }
        remember(window, h);
        Ok(())
    }

    /// Turns the wheel over `at`, or over the middle of the window.
    pub fn scroll_wheel(
        window: i64,
        at: Option<(i32, i32)>,
        dx: i32,
        dy: i32,
    ) -> Result<(), String> {
        let middle = || imp::window_rect(window).map(|r| (r.x + r.w / 2, r.y + r.h / 2));
        let (x, y) = at
            .or_else(middle)
            .ok_or("That window no longer exists; list the windows again.")?;
        let h = inner_at(window as HWND, (x, y));
        if takes(&class_of(h)) == Takes::Nothing {
            return Err(format!(
                "That app reads the mouse itself, so scrolling {IN_FRONT}"
            ));
        }
        let turn = |message: u32, clicks: i32| -> Result<(), String> {
            for _ in 0..clicks.unsigned_abs().min(50) {
                let delta = (120 * clicks.signum()) as i16 as u16 as usize;
                post(h, message, delta << 16, pair(x, y))?;
            }
            Ok(())
        };
        turn(WM_MOUSEWHEEL, -dy)?;
        turn(WM_MOUSEHWHEEL, dx)
    }

    /// The window in front, to tell afterwards whether an action changed it.
    pub fn front() -> i64 {
        unsafe { GetForegroundWindow() as i64 }
    }

    /// Whether the app of `window` came to the front by itself after an action in the background,
    /// putting back the window the user had (`before`) when Windows lets it.
    pub fn came_forward(window: i64, before: i64) -> bool {
        sleep(Duration::from_millis(80));
        let now = front();
        if now == before || now == 0 || !imp::same_app_window(now, window) {
            return false;
        }
        let back = before as HWND;
        if !back.is_null() && unsafe { IsWindow(back) } != 0 {
            unsafe { SetForegroundWindow(back) };
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_the_windows_of_browser_engines() {
        for class in [
            "Chrome_WidgetWin_1",
            "Chrome_RenderWidgetHostHWND",
            "MozillaWindowClass",
        ] {
            assert!(is_engine(class), "{class}");
        }
        assert!(!is_engine("Notepad"));
    }

    #[test]
    fn knows_which_windows_take_messages() {
        for class in [
            "Edit",
            "Chrome_RenderWidgetHostHWND",
            "Button",
            "SysListView32",
        ] {
            assert_eq!(takes(class), Takes::Messages, "{class}");
        }
        for class in [
            "HwndWrapper[App.exe;;0c2d]",
            "Windows.UI.Core.CoreWindow",
            "ApplicationFrameWindow",
            "Microsoft.UI.Content.DesktopChildSiteBridge",
        ] {
            assert_eq!(takes(class), Takes::Nothing, "{class}");
        }
        for class in [
            "ConsoleWindowClass",
            "CASCADIA_HOSTING_WINDOW_CLASS",
            "mintty",
        ] {
            assert_eq!(takes(class), Takes::Commands, "{class}");
        }
    }
}

#[cfg(all(test, windows))]
mod live {
    use crate::computer::{
        act_in_background, act_in_window, control, imp, uia, Action, Desktop, WindowInfo,
    };
    use std::time::Duration;

    /// The page says in its title what reached it.
    const PAGE: &str = r#"<!doctype html><meta charset=utf-8><title>start</title><body style="margin:0;font:16px sans-serif">
<input aria-label=field style="display:block;margin:20px;width:200px">
<div id=b aria-label=editor role=textbox contenteditable style="margin:20px;width:200px;border:1px solid">x</div>
<div id=c style="margin:20px;width:200px;height:40px;background:#acf">plain thing</div>
<div id=l style="margin:20px;width:200px;height:120px;overflow:auto"></div><div style="height:2000px"></div>
<script>let n=0,d=0,k="";const a=document.querySelector("input");for(let i=0;i<60;i++)l.insertAdjacentHTML("beforeend",`<p>row ${i}</p>`);
c.onclick=()=>n++;c.ondblclick=()=>d++;onkeydown=e=>k+=e.key+" ";
setInterval(()=>document.title=`NYXS|a=${a.value}|b=${b.innerText.trim().replace(/\n/g,"/")}|n=${n}|d=${d}|list=${l.scrollTop>0}|page=${scrollY>0}|k=${k}|`,50)</script>"#;

    fn page_window() -> Option<WindowInfo> {
        let all = imp::windows().ok()?;
        all.into_iter().find(|w| w.title.starts_with("NYXS|"))
    }

    /// Drives a real browser from behind. It opens a window, so run it on a desktop that isn't
    /// shown: `NYXS_TEST_BROWSER=<chrome.exe> cargo test --lib computer::messages::live -- --ignored`.
    #[test]
    #[ignore]
    fn uses_a_browser_from_behind() {
        let Ok(exe) = std::env::var("NYXS_TEST_BROWSER") else {
            return;
        };
        let dir = std::env::temp_dir().join(format!("nyxs-exp-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let page = dir.join("page.html");
        std::fs::write(&page, PAGE).unwrap();
        let mut browser = std::process::Command::new(exe)
            .arg(format!("--user-data-dir={}", dir.join("profile").display()))
            .args([
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-sync",
            ])
            .args(["--window-size=700,700"])
            .arg(format!("--app=file:///{}", page.display()))
            .spawn()
            .unwrap();
        let pause = |ms| std::thread::sleep(Duration::from_millis(ms));
        let w = (0..80)
            .find_map(|_| {
                pause(250);
                page_window()
            })
            .expect("the browser's window");
        pause(1500);
        // The very first read, with the browser's accessibility still asleep.
        let first = uia::window_state(w.id).unwrap();
        assert!(first.tree.contains("plain thing"), "{}", first.tree);
        assert!(!first.page_missing);
        let title = || page_window().map(|w| w.title).unwrap_or_default();
        let find = |what: &str| -> usize {
            let tree = uia::window_state(w.id).unwrap().tree;
            let line = tree
                .lines()
                .find(|l| l.contains(what))
                .unwrap_or_else(|| panic!("no {what} in\n{tree}"));
            let number = line.trim().trim_start_matches('[');
            number[..number.find(']').unwrap()].parse().unwrap()
        };
        let token = control::token();
        let desk = Desktop { token: &token };
        let before = (super::front(), imp::cursor());
        let mut said = Vec::new();
        let mut step = |name: &str, answer: Result<String, String>| {
            pause(500);
            said.push(format!("{name}: {answer:?}\n    {}", title()));
        };
        step(
            "click",
            act_in_background(&desk, w.id, find("plain thing"), "click", None),
        );
        step(
            "double",
            act_in_background(&desk, w.id, find("plain thing"), "double_click", None),
        );
        let write = |text: &str| Action::Type { text: text.into() };
        step(
            "type",
            act_in_window(w.id, Some(find("\"field\"")), write("Añ😀a")),
        );
        step(
            "keys",
            act_in_window(
                w.id,
                None,
                Action::Key {
                    keys: "BackSpace Tab".into(),
                },
            ),
        );
        step(
            "editor",
            act_in_window(w.id, Some(find("\"editor\"")), write("y\nz")),
        );
        let wheel = |dy| Action::Scroll {
            x: None,
            y: None,
            dx: 0,
            dy,
            modifiers: None,
        };
        step("list", act_in_window(w.id, Some(find("row 1")), wheel(3)));
        step("page", act_in_window(w.id, None, wheel(3)));
        let scrolled = title();
        step(
            "shortcut",
            act_in_window(
                w.id,
                None,
                Action::Key {
                    keys: "ctrl+a".into(),
                },
            ),
        );
        let last = title();
        let after = (super::front(), imp::cursor());
        let _ = browser.kill();
        let _ = browser.wait();
        println!("{}", said.join("\n"));
        assert_eq!(before, after);
        for part in [
            "|a=Añ😀|",
            "|b=xy/z|",
            "|d=1|",
            "|list=true|page=true|",
            "Backspace Tab",
        ] {
            assert!(last.contains(part), "{part} in {last}");
        }
        assert!(scrolled.contains("|list=true|page=true|"));
        assert!(
            said.iter()
                .any(|s| s.starts_with("list") && s.contains("|list=true|page=false|")),
            "the list, not the page"
        );
        assert!(!said.iter().any(|s| s.contains("focus:")), "{said:?}");
        assert!(said.last().unwrap().contains("holds a modifier"));
    }
}
