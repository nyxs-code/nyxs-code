//! Nyxs Video has no browser, neither in its window nor behind it: its agent reads the web with
//! WebFetch and WebSearch. A command that would open one on the user's screen, or bring one of its
//! own to drive, is refused there whatever the permission mode or the rules say.
//!
//! The Chrome Remotion renders with isn't one of these: the app starts it, not a command.

use std::sync::LazyLock;

use regex::Regex;

use super::command_safety::{command_name, words_run};

/// What the agent is told.
pub(super) const REFUSAL: &str =
    "Not run: Nyxs Video has no browser. Read pages with WebFetch and search with WebSearch.";

const BROWSERS: &[&str] = &[
    "msedge",
    "microsoft-edge",
    "microsoft-edge-stable",
    "microsoft edge",
    "chrome",
    "google-chrome",
    "google-chrome-stable",
    "google chrome",
    "chromium",
    "chromium-browser",
    "firefox",
    "brave",
    "brave-browser",
    "brave browser",
    "opera",
    "vivaldi",
    "vivaldi-stable",
    "safari",
    "iexplore",
    "sensible-browser",
    "x-www-browser",
    "www-browser",
];

/// What opens a file or an address with the program the system has for it.
const OPENERS: &[&str] = &[
    "start",
    "start-process",
    "saps",
    "explorer",
    "ii",
    "invoke-item",
    "open",
    "xdg-open",
    "gio",
    "wslview",
    "rundll32",
    "cygstart",
];

const PYTHONS: &[&str] = &["python", "python3", "py", "pythonw"];

/// What installs a package or runs one.
const PACKAGE_RUNNERS: &[&str] = &[
    "npx", "pnpx", "bunx", "npm", "pnpm", "yarn", "bun", "pip", "pip3", "pipx", "uv", "uvx",
];

/// Packages that drive a browser.
const DRIVERS: &[&str] = &[
    "playwright",
    "playwright-core",
    "puppeteer",
    "puppeteer-core",
    "selenium",
    "selenium-webdriver",
    "chromedriver",
    "geckodriver",
];

/// `[System.Diagnostics.Process]::Start("https://…")`, PowerShell's other way to open an address.
static PROCESS_START: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\bprocess\]::start\(\s*["']?(?:https?|file)://"#).expect("a valid pattern")
});

/// An address, or a page of this computer.
fn is_page(word: &str) -> bool {
    let w = word.trim_matches(['"', '\'']).to_ascii_lowercase();
    if ["http://", "https://", "file://", "www.", "microsoft-edge:"]
        .iter()
        .any(|p| w.starts_with(p))
    {
        return true;
    }
    // `explorer /select,page.html` shows the file in its folder.
    if w.starts_with("/select") {
        return false;
    }
    let path = w.split(['?', '#']).next().unwrap_or_default();
    [".html", ".htm", ".xhtml", ".mhtml"]
        .iter()
        .any(|ext| path.ends_with(ext))
}

/// A browser's name given to what opens it (`start chrome`, `open -a Safari`). A path counts only
/// when it's a program's: a folder may be called anything.
fn names_browser(word: &str) -> bool {
    let w = word.trim_matches(['"', '\'']).to_ascii_lowercase();
    let is_path = w.contains(['/', '\\']);
    if is_path && !w.ends_with(".exe") && !w.ends_with(".app") {
        return false;
    }
    let name = command_name(&w);
    BROWSERS.contains(&name.strip_suffix(".app").unwrap_or(&name))
}

/// `@playwright/test@1.50` is of `playwright`.
fn is_driver(word: &str) -> bool {
    let w = word.trim_matches(['"', '\'']).to_ascii_lowercase();
    if w.starts_with("@playwright/") || w.starts_with("@puppeteer/") {
        return true;
    }
    let name = w.split(['@', '=', '<', '>', '~', '[']).next();
    name.is_some_and(|n| DRIVERS.contains(&n))
}

/// Whether one command of a line opens a browser, or brings one to drive.
fn segment_opens(segment: &str) -> bool {
    let words = words_run(segment);
    let Some((program, args)) = words.split_first() else {
        return false;
    };
    let name = command_name(program);
    let name = name.as_str();
    if BROWSERS.contains(&name) || DRIVERS.contains(&name) {
        return true;
    }
    if OPENERS.contains(&name) {
        // `gio` does many things with files; only `gio open` opens them.
        let opens = name != "gio" || args.first().is_some_and(|a| a == "open");
        let browser = name != "explorer" && args.iter().any(|a| names_browser(a));
        return opens && (browser || args.iter().any(|a| is_page(a)));
    }
    if PYTHONS.contains(&name) {
        // `-m webbrowser`, `-m playwright`, `-c "import webbrowser; …"`.
        return args
            .iter()
            .any(|a| a.contains("webbrowser") || is_driver(a));
    }
    PACKAGE_RUNNERS.contains(&name) && args.iter().any(|a| is_driver(a))
}

/// Whether a command line opens a browser: `segments` are the commands in it (`Forms`).
pub(super) fn opens_browser(command: &str, segments: &[String]) -> bool {
    PROCESS_START.is_match(command) || segments.iter().any(|s| segment_opens(s))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_what_opens_a_browser() {
        for yes in [
            "start https://example.com",
            "start \"\" \"https://example.com\"",
            "start chrome",
            "Start-Process msedge -ArgumentList https://x.dev",
            "Start-Process 'https://x.dev'",
            "explorer https://x.dev",
            "explorer C:\\out\\index.html",
            "ii .\\report.HTML",
            "open -a Safari",
            "open -a \"Google Chrome\" page",
            "open https://x.dev",
            "xdg-open file:///tmp/a",
            "gio open https://x.dev",
            "wslview https://x.dev",
            "rundll32 url.dll,FileProtocolHandler https://x.dev",
            "\"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe\" --headless",
            "firefox",
            "chromium-browser x",
            "python -m webbrowser https://x.dev",
            "python3 -c \"import webbrowser; webbrowser.open('x')\"",
            "npx playwright install",
            "npx -y @playwright/mcp@latest",
            "npm i puppeteer@24",
            "pip install selenium==4.1",
            "playwright codegen",
        ] {
            assert!(opens_browser(yes, &[yes.to_string()]), "{yes}");
        }
        let start = "[System.Diagnostics.Process]::Start(\"https://x.dev\")";
        assert!(opens_browser(start, &[]));
    }

    #[test]
    fn leaves_the_rest_alone() {
        for no in [
            "curl https://example.com",
            "start notes.txt",
            "explorer C:\\videos\\opera",
            "explorer /select,C:\\out\\index.html",
            "open out/final.mp4",
            "gio trash index.html",
            "rg playwright src",
            "git commit -m 'open https://x.dev in chrome'",
            "cat index.html",
            "node render.mjs --browser chrome",
            "npm install remotion",
            "npx remotion render",
            "python make.py index.html",
            "echo firefox",
        ] {
            assert!(!opens_browser(no, &[no.to_string()]), "{no}");
        }
    }
}
