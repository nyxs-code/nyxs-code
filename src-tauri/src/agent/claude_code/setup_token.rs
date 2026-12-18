//! Getting Claude Code's long-lived token (`claude setup-token`) for the user: the command opens the
//! browser, waits for it to come back and prints the token on its screen. Nyxs runs it in a terminal
//! nobody sees, reads the token there and puts it in the keychain (`crate::cloud_keys`). It's never
//! logged nor given to the interface.

use super::install::{base_command, locate_claude};
use crate::agent::*;
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::sync::atomic::{AtomicBool, Ordering};

/// Longer than anyone takes to sign in; the command would wait forever.
const PATIENCE: Duration = Duration::from_secs(15 * 60);
const LOOK_EVERY: Duration = Duration::from_millis(100);
/// Its last lines can arrive after it has ended.
const DRAIN: Duration = Duration::from_millis(700);
/// So wide that the token never goes on to another line.
const COLS: u16 = 500;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", tag = "outcome")]
pub enum SetupToken {
    Connected,
    Cancelled,
    NotInstalled,
    Failed { detail: String },
}

/// The sign-in under way, to call it off: one at a time.
static CURRENT: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

fn call_off(next: Option<Arc<AtomicBool>>) {
    let mut current = CURRENT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(before) = std::mem::replace(&mut *current, next) {
        before.store(true, Ordering::Relaxed);
    }
}

/// What a terminal's output says, without its colors and moves. A move to a column is a space: it's
/// how words are set apart.
fn plain(screen: &str) -> String {
    static MOVE: OnceLock<regex::Regex> = OnceLock::new();
    static CODES: OnceLock<regex::Regex> = OnceLock::new();
    let moves = MOVE.get_or_init(|| regex::Regex::new(r"\x1b\[[0-9;]*[CGHf]").unwrap());
    let codes = CODES.get_or_init(|| {
        regex::Regex::new(
            r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b[@-Z\\^_78=>]",
        )
        .unwrap()
    });
    codes
        .replace_all(&moves.replace_all(screen, " "), "")
        .into_owned()
}

/// The token, once it has been printed whole: what follows it is there too.
fn token_in(text: &str) -> Option<String> {
    static TOKEN: OnceLock<regex::Regex> = OnceLock::new();
    TOKEN
        .get_or_init(|| regex::Regex::new(r"(sk-ant-oat\d{2}-[\w-]{80,})[^\w-]").unwrap())
        .captures(text)
        .map(|c| c[1].to_string())
}

/// Why it failed, in the command's words.
fn failure_in(text: &str) -> Option<String> {
    let at = text.rfind("OAuth error")?;
    let line = text[at..].lines().next()?;
    let words: Vec<&str> = line.split_whitespace().collect();
    Some(words.join(" ")).filter(|l| !l.contains("sk-ant-"))
}

/// How a run of the command ended: with its token, or not.
enum Ended {
    Token(String),
    Without(SetupToken),
}

fn run(cmd: CommandBuilder, cancelled: &AtomicBool) -> Result<Ended, String> {
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 50,
            cols: COLS,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("openpty failed: {e}"))?;
    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("spawn failed: {e}"))?;
    if let Some(pid) = child.process_id() {
        cli_process::tie_to_app(pid);
    }
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let screen = Arc::new(Mutex::new(Vec::<u8>::new()));
    let seen = screen.clone();
    // Not waited for: on Windows it only ends once the terminal is closed, at the end of this.
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut answered = false;
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            let mut all = seen.lock().unwrap_or_else(|e| e.into_inner());
            all.extend_from_slice(&buf[..n]);
            // Windows' console asks where the cursor is and shows nothing until it's told.
            if !answered && all.windows(4).any(|w| w == b"\x1b[6n") {
                answered = true;
                let _ = writer.write_all(b"\x1b[1;1R");
                let _ = writer.flush();
            }
        }
    });
    let read = || {
        let all = screen.lock().unwrap_or_else(|e| e.into_inner());
        plain(&String::from_utf8_lossy(&all))
    };
    let started = Instant::now();
    let mut gone: Option<Instant> = None;
    let ended = loop {
        let text = read();
        if let Some(token) = token_in(&text) {
            break Ended::Token(token);
        }
        if cancelled.load(Ordering::Relaxed) {
            break Ended::Without(SetupToken::Cancelled);
        }
        let failed = failure_in(&text);
        let over = gone.is_some_and(|at| at.elapsed() > DRAIN) || started.elapsed() > PATIENCE;
        if failed.is_some() || over {
            break Ended::Without(SetupToken::Failed {
                detail: failed.unwrap_or_default(),
            });
        }
        if gone.is_none() && !matches!(child.try_wait(), Ok(None)) {
            gone = Some(Instant::now());
        }
        std::thread::sleep(LOOK_EVERY);
    };
    if gone.is_none() {
        let _ = child.kill();
        let _ = child.wait();
    }
    Ok(ended)
}

fn command(bin: &Path) -> CommandBuilder {
    let batch = bin
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("cmd"));
    let mut cmd = if batch {
        let mut shell = CommandBuilder::new("cmd.exe");
        shell.arg("/c");
        shell.arg(bin);
        shell
    } else {
        CommandBuilder::new(bin)
    };
    cmd.arg("setup-token");
    // The environment every Claude Code process gets.
    for (name, value) in base_command(bin).get_envs() {
        match value {
            Some(value) => cmd.env(name, value),
            None => cmd.env_remove(name),
        }
    }
    // Signed in with one of these, it would warn instead of going straight to the browser.
    for name in ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"] {
        cmd.env_remove(name);
    }
    cmd.env("TERM", "xterm-256color");
    if let Ok(home) = home_dir() {
        cmd.cwd(home);
    }
    cmd
}

/// Signs in to Claude Code in the browser for a long-lived token, and keeps it for `account`.
#[tauri::command]
pub async fn claude_code_setup_token(
    app: AppHandle,
    account: String,
) -> Result<SetupToken, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(bin) = locate_claude() else {
            return Ok(SetupToken::NotInstalled);
        };
        let cancelled = Arc::new(AtomicBool::new(false));
        call_off(Some(cancelled.clone()));
        match run(command(&bin), &cancelled)? {
            Ended::Token(token) => {
                crate::cloud_keys::keep_claude(&app, &account, &token)?;
                Ok(SetupToken::Connected)
            }
            Ended::Without(why) => Ok(why),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn claude_code_setup_token_cancel() {
    call_off(None);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn token() -> String {
        format!("sk-ant-oat01-{}", "aB3_-".repeat(19))
    }

    /// Claude Code 2.1.352's screen: the start is a recording; the end has its texts, around a made
    /// up token.
    fn screen(token: &str) -> String {
        format!(
            "\x1b[1t\x1b[c\x1b]0;claude\x1b\\\x1b[38;2;215;119;87mWelcome\x1b[9Gto\x1b[12GClaude\r\n\
             \x1b]8;id=x9jkcp;https://claude.ai/oauth/authorize?x\x07https://claude.ai/oauth/authorize?x\x1b]8;;\x07\r\n\
             \x1b[2GPaste\x1b[8Gcode\x1b[13Ghere\r\n\
             \x1b[2GYour\x1b[7GOAuth\x1b[13Gtoken\x1b[19G(valid\x1b[26Gfor\x1b[30G1\x1b[32Gyear):\r\n\r\n\
             \x1b[2G\x1b[38;2;255;193;7m{token}\x1b[39m\r\n\r\n\x1b[2GStore\x1b[8Gthis\x1b[13Gtoken\x1b[19Gsecurely."
        )
    }

    #[test]
    fn reads_the_token_off_the_screen() {
        assert_eq!(token_in(&plain(&screen(&token()))), Some(token()));
    }

    #[test]
    fn waits_for_the_whole_token() {
        let whole = screen(&token());
        let end = whole.find(&token()).unwrap() + token().len();
        for cut in [end - 60, end - 1, end] {
            assert_eq!(token_in(&plain(&whole[..cut])), None);
        }
        // One split in two lines isn't taken for the whole.
        let (a, b) = (&token()[..70], &token()[70..]);
        assert_eq!(token_in(&plain(&screen(&format!("{a}\r\n{b}")))), None);
    }

    #[test]
    fn says_why_it_failed() {
        let text =
            "\x1b[2GOAuth\x1b[8Gerror:\x1b[15GInvalid\x1b[23Gcode\r\n\r\n\x1b[2GPress\x1b[8GEnter";
        assert_eq!(
            failure_in(&plain(text)).as_deref(),
            Some("OAuth error: Invalid code")
        );
        assert_eq!(failure_in(&plain(&screen("x"))), None);
    }

    /// A command that prints `text` and then waits `then` seconds, as the real one does for the
    /// browser.
    fn printing(text: &str, then: &str) -> (CommandBuilder, PathBuf) {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, Ordering::Relaxed);
        let file =
            std::env::temp_dir().join(format!("nyxs-setup-token-{}-{n}", std::process::id()));
        std::fs::write(&file, text).unwrap();
        let shown = file.to_string_lossy().into_owned();
        let (bin, args) = if cfg!(windows) {
            let script = format!(
                "[Console]::Out.Write([IO.File]::ReadAllText('{shown}')); Start-Sleep {then}"
            );
            (
                "powershell.exe",
                vec![
                    "-NoProfile".into(),
                    "-NonInteractive".into(),
                    "-Command".into(),
                    script,
                ],
            )
        } else {
            (
                "sh",
                vec!["-c".into(), format!("cat '{shown}'; sleep {then}")],
            )
        };
        let mut cmd = CommandBuilder::new(bin);
        cmd.args(args);
        cmd.cwd(std::env::temp_dir());
        (cmd, file)
    }

    #[test]
    fn takes_the_token_from_a_real_terminal_without_waiting_for_the_command() {
        let text = format!("\r\n{}\r\nStore this token", token());
        let (cmd, file) = printing(&text, "600");
        let ended = run(cmd, &AtomicBool::new(false)).unwrap();
        let _ = std::fs::remove_file(file);
        assert!(matches!(ended, Ended::Token(t) if t == token()));
    }

    #[test]
    fn a_command_that_ends_without_a_token_failed() {
        let (cmd, file) = printing("Nothing here\r\n", "0");
        let ended = run(cmd, &AtomicBool::new(false)).unwrap();
        let _ = std::fs::remove_file(file);
        let detail = String::new();
        assert!(matches!(ended, Ended::Without(why) if why == SetupToken::Failed { detail }));
    }

    /// The installed Claude Code, up to opening the browser, which here is a script that only notes
    /// the address: nothing is signed in. `cargo test -- --ignored the_real_command`.
    #[test]
    #[ignore = "needs Claude Code installed"]
    fn the_real_command_gets_to_the_browser() {
        let dir =
            std::env::temp_dir().join(format!("nyxs-setup-token-live-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let opened = dir.join("opened");
        let browser = dir.join(if cfg!(windows) {
            "browser.cmd"
        } else {
            "browser"
        });
        let script = if cfg!(windows) {
            format!("@echo off\r\necho %1> \"{}\"\r\n", opened.display())
        } else {
            format!("#!/bin/sh\necho \"$1\" > '{}'\n", opened.display())
        };
        std::fs::write(&browser, script).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&browser, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let mut cmd = command(&locate_claude().expect("Claude Code"));
        cmd.env("BROWSER", &browser);
        let cancelled = Arc::new(AtomicBool::new(false));
        let (stop, file) = (cancelled.clone(), opened.clone());
        let watch = std::thread::spawn(move || {
            let started = Instant::now();
            while started.elapsed() < Duration::from_secs(60) {
                let url = std::fs::read_to_string(&file).unwrap_or_default();
                if url.contains("/oauth/authorize") {
                    break;
                }
                std::thread::sleep(LOOK_EVERY);
            }
            stop.store(true, Ordering::Relaxed);
        });
        let ended = run(cmd, &cancelled).unwrap();
        watch.join().unwrap();
        let url = std::fs::read_to_string(&opened).unwrap_or_default();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(matches!(ended, Ended::Without(SetupToken::Cancelled)));
        assert!(url.contains("/oauth/authorize") && url.contains("localhost"));
    }

    #[test]
    fn can_be_called_off() {
        let (cmd, file) = printing("Opening browser\r\n", "600");
        let ended = run(cmd, &AtomicBool::new(true)).unwrap();
        let _ = std::fs::remove_file(file);
        assert!(matches!(ended, Ended::Without(SetupToken::Cancelled)));
    }
}
