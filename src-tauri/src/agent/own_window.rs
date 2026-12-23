//! Nyxs' window is drawn by WebView2's processes. A command that ends them all by name (to free a
//! port, to close a browser it started, to lighten a slow PC) blanks the window and cuts the agent's
//! own turn; the page loads again, the turn goes on and runs the same command (dashboard #98, #764).
//! So it is refused, whatever the permission mode or the rules say. One that names a process id runs.

use super::command_safety::{command_name, commands_inside, words_run};

/// What the agent is told.
pub(super) const REFUSAL: &str = "Not run: it would end every WebView2 process (msedgewebview2), and those draw Nyxs' own window: this session would be cut. To stop an app you started, end that one by its process id.";

const ENDS: &[&str] = &[
    "taskkill",
    "stop-process",
    "spps",
    "kill",
    "pkill",
    "killall",
    "wmic",
    "pskill",
];

const ENGINE: &str = "msedgewebview2";
/// How deep it looks into shells started by the command.
const DEPTH: usize = 3;

pub(super) fn ends_it(command: &str) -> bool {
    ends_inside(command, 0)
}

fn ends_inside(command: &str, depth: usize) -> bool {
    statements(command).iter().any(|stages| {
        let words: Vec<Vec<String>> = stages.iter().map(|s| words_run(s)).collect();
        let ends = words.iter().zip(stages).any(|(words, text)| {
            words
                .first()
                .is_some_and(|w| ENDS.contains(&command_name(w).as_str()))
                || text.to_lowercase().contains(".kill(")
        });
        (ends && words.iter().flatten().any(|w| names_the_engine(w)))
            || (depth < DEPTH
                && stages
                    .iter()
                    .flat_map(|s| commands_inside(s))
                    .any(|inner| ends_inside(&inner, depth + 1)))
    })
}

/// The statements of a line, each with the stages of its pipeline. Quotes keep what is in them whole.
fn statements(command: &str) -> Vec<Vec<String>> {
    let mut out = vec![vec![String::new()]];
    let mut quote = None;
    let mut chars = command.chars().peekable();
    while let Some(ch) = chars.next() {
        match quote {
            Some(q) if q == ch => quote = None,
            None if ch == '"' || ch == '\'' => quote = Some(ch),
            None if matches!(ch, ';' | '&' | '\n') || (ch == '|' && chars.peek() == Some(&'|')) => {
                out.push(vec![String::new()]);
                continue;
            }
            None if ch == '|' => {
                if let Some(stages) = out.last_mut() {
                    stages.push(String::new());
                }
                continue;
            }
            _ => {}
        }
        if let Some(stage) = out.last_mut().and_then(|s| s.last_mut()) {
            stage.push(ch);
        }
    }
    out
}

/// Whether a word is WebView2's program or a pattern it fits (`msedge*`). `msedge.exe` is Edge.
fn names_the_engine(word: &str) -> bool {
    word.to_lowercase()
        .split(|c: char| !(c.is_alphanumeric() || matches!(c, '*' | '.' | '_' | '-')))
        .map(|w| w.trim_end_matches(".exe"))
        .any(|w| {
            // A bare `*`, or `*e*`, says nothing of what the command is after.
            let said = w.chars().filter(|c| c.is_alphanumeric()).count();
            w == ENGINE || (w.contains('*') && said >= 4 && fits(w, ENGINE))
        })
}

fn fits(pattern: &str, name: &str) -> bool {
    let parts: Vec<&str> = pattern.split('*').collect();
    let (first, last) = (parts[0], parts[parts.len() - 1]);
    let Some(mut rest) = name.strip_prefix(first) else {
        return false;
    };
    for part in &parts[1..parts.len() - 1] {
        match rest.find(part) {
            Some(at) => rest = &rest[at + part.len()..],
            None => return false,
        }
    }
    rest.ends_with(last)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_that_would_close_nyxs_own_window_is_told_apart() {
        for command in [
            "taskkill /F /IM msedgewebview2.exe",
            "taskkill.exe /im \"msedgewebview2.exe\" /t /f",
            "cd app && taskkill /F /IM node.exe & taskkill /F /IM msedgewebview2.exe",
            "Stop-Process -Name msedgewebview2 -Force",
            "Stop-Process -Name node,msedge*,chrome -Force -ErrorAction SilentlyContinue",
            "Get-Process msedgewebview2 | Stop-Process -Force",
            "Get-Process | Where-Object { $_.Name -like '*edge*' } | Stop-Process",
            "Get-Process *webview* | ForEach-Object { $_.Kill() }",
            "powershell -Command \"Get-Process msedgewebview2 | Stop-Process\"",
            "cmd /c \"taskkill /F /IM msedgewebview2.exe\"",
            "wmic process where \"name='msedgewebview2.exe'\" delete",
        ] {
            assert!(ends_it(command), "{command}");
        }
    }

    #[test]
    fn everything_else_goes_on_as_it_was() {
        for command in [
            "taskkill /F /IM node.exe",
            "taskkill /F /IM msedge.exe",
            "taskkill /PID 4312 /T /F",
            "Stop-Process -Id 4312",
            "Stop-Process -Name chrome*",
            "Get-Process msedgewebview2 | Select-Object Id, CPU",
            "tasklist | findstr msedgewebview2",
            "git commit -m \"fix: kill msedgewebview2 when the app closes\"",
            "echo 'taskkill /IM msedgewebview2.exe'",
            "Get-Process msedgewebview2; Stop-Process -Id 12",
            "rg \"taskkill|msedgewebview2\" src",
            "Get-ChildItem * | Remove-Item",
        ] {
            assert!(!ends_it(command), "{command}");
        }
    }
}
