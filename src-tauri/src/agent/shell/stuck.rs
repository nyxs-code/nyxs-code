//! Notices a command that already failed and only waits: it printed an error and nothing new since,
//! and its processes don't work. A script that starts something with a wrong path and then loops
//! until it answers looked alive for minutes, and neither the user nor the agent was told.
//!
//! Three things at once, so a warning or a quiet build isn't taken for it: an error by its form at
//! the end of what it printed (the word "error" alone is in four out of ten long commands), no new
//! line for a while, and processes that use no processor.

use super::process_tree::{cpu_time, tree_of};
use super::server_wait::strip_ansi;
use regex::Regex;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// How long a command prints nothing new before it counts as waiting.
pub(crate) const QUIET: Duration = Duration::from_secs(10);
/// The end of the output an error has to be in: PowerShell's block of one takes seven lines.
const TAIL_LINES: usize = 8;
/// Lines already printed, to tell a loop that says the same again from one that goes on.
const SEEN_LINES: usize = 400;
const MAX_LINE: usize = 4_000;
/// The longest an error is told in.
const MAX_ERROR: usize = 300;

/// Which of a command's outputs text came from: a line of one can be cut by the other's.
#[derive(Clone, Copy)]
pub(crate) enum Stream {
    Out,
    Err,
}

/// Follows what a command prints and says when it's stuck after an error, once.
pub(crate) struct StuckWatch {
    quiet: Duration,
    partial: [Vec<u8>; 2],
    seen: HashSet<String>,
    order: VecDeque<String>,
    tail: VecDeque<String>,
    changed: Instant,
    /// The processor time of its processes when the quiet stretch looked at started.
    work: Option<(Instant, HashMap<u32, Duration>)>,
    /// What `error_in` said of this tail: most quiet commands have none, and it's asked many times.
    error: Option<Option<String>>,
    told: bool,
}

impl StuckWatch {
    pub(crate) fn new(quiet: Duration) -> Self {
        StuckWatch {
            quiet,
            partial: [Vec::new(), Vec::new()],
            seen: HashSet::new(),
            order: VecDeque::new(),
            tail: VecDeque::new(),
            changed: Instant::now(),
            work: None,
            error: None,
            told: false,
        }
    }

    pub(crate) fn feed(&mut self, side: Stream, data: &[u8]) {
        for &b in data {
            let partial = &mut self.partial[side as usize];
            // A progress bar writes over its line with a carriage return.
            if b != b'\n' && b != b'\r' && partial.len() < MAX_LINE {
                partial.push(b);
                continue;
            }
            let line = std::mem::take(partial);
            self.line(&line);
        }
        // An unfinished line is news too: dots one after another, a question.
        if !self.partial[side as usize].is_empty() {
            self.moved_on();
        }
    }

    fn error(&mut self) -> Option<String> {
        let tail = self.tail.make_contiguous();
        self.error.get_or_insert_with(|| error_in(tail)).clone()
    }

    fn line(&mut self, line: &[u8]) {
        let line = strip_ansi(&String::from_utf8_lossy(line))
            .trim_end()
            .to_string();
        if line.trim().is_empty() || self.seen.contains(&line) {
            return;
        }
        self.moved_on();
        self.tail.push_back(line.clone());
        if self.tail.len() > TAIL_LINES {
            self.tail.pop_front();
        }
        self.order.push_back(line.clone());
        self.seen.insert(line);
        if self.order.len() > SEEN_LINES {
            if let Some(old) = self.order.pop_front() {
                self.seen.remove(&old);
            }
        }
    }

    fn moved_on(&mut self) {
        self.changed = Instant::now();
        self.work = None;
        self.error = None;
    }

    /// The end of what it printed.
    pub(crate) fn tail(&self) -> String {
        self.tail.iter().cloned().collect::<Vec<_>>().join("\n")
    }

    /// The error it is stuck after, the first time it's seen to be. `root` is the process whose tree
    /// the command runs in; `skip`, what was already in it before the command.
    pub(crate) fn check(&mut self, root: u32, skip: &[u32]) -> Option<String> {
        let half = self.quiet / 2;
        if self.told || self.changed.elapsed() < half {
            return None;
        }
        // Nothing to look at without an error, which is most commands.
        self.error()?;
        let Some((since, before)) = &self.work else {
            self.work = Some((Instant::now(), work_of(root, skip)));
            return None;
        };
        let looked = since.elapsed();
        if looked < half || self.changed.elapsed() < self.quiet {
            return None;
        }
        let now = work_of(root, skip);
        let used: Duration = now
            .iter()
            .map(|(pid, t)| t.saturating_sub(before.get(pid).copied().unwrap_or_default()))
            .sum();
        // Over a twentieth of one processor: it's working on something, just quietly.
        if used > looked / 20 {
            self.work = Some((Instant::now(), now));
            return None;
        }
        self.told = true;
        self.error()
    }
}

fn work_of(root: u32, skip: &[u32]) -> HashMap<u32, Duration> {
    let tree = tree_of(root, skip).unwrap_or_default();
    // With something to skip, the root is the agent's own process and not the command's.
    let own = usize::from(!skip.is_empty());
    tree.into_iter()
        .skip(own)
        .filter_map(|pid| Some((pid, cpu_time(pid)?)))
        .collect()
}

/// The processes in `root`'s tree now, `root` first.
pub(crate) fn processes_under(root: u32) -> Vec<u32> {
    tree_of(root, &[]).unwrap_or_default()
}

/// An error that says a step failed, as the last thing printed: its line, or None.
fn error_in(tail: &[String]) -> Option<String> {
    static FORMS: OnceLock<Regex> = OnceLock::new();
    // By form and not by word: "0 errors", "error handling" or a deprecation warning are no failure.
    let forms = FORMS.get_or_init(|| {
        Regex::new(
            r"(?x)
            ^(fatal|FATAL|panic|ERROR|Error|error(\[\w+\])?):\s
            | ^(Uncaught\s|Unhandled\s)?([\w$]+\.)*[A-Z][\w$]*(Error|Exception)(\s\[\w+\])?:\s
            | ^npm\s(ERR!|error)\s
            | ^make(\[\d+\])?:\s\*\*\*\s
            | ^curl:\s\(\d+\)\s
            | ^ssh:\s
            | ^E:\s
            | \spanicked\sat\s
            | ^\S.*:\s(command\snot\sfound|not\sfound|No\ssuch\sfile\sor\sdirectory|Permission\sdenied)$
            | \sis\snot\srecognized\sas\s(an\sinternal|the\sname|a\sname)
            | \sno\sse\sreconoce\scomo\sun\scomando\sinterno
            | ^(Start|Get|Set|New|Remove|Invoke|Copy|Move|Test|Stop|Restart|Add|Import|Export|Resolve|Rename|Expand|Compress|Connect|Install|Update|Out|Select)
              -[A-Z][A-Za-z]+\s?:\s
            | [Cc]annot\sconnect\sto\sthe\sDocker\sdaemon
            | failed\sto\sconnect\sto\sthe\sdocker\sAPI
            | \b(ECONNREFUSED|EADDRINUSE|ENOENT|EACCES)\b
            ",
        )
        .expect("a valid pattern")
    });
    // PowerShell ends the block of an error with its codes; what it says is the block's start.
    if let Some(end) = tail
        .iter()
        .rposition(|l| l.trim_start().starts_with("+ FullyQualifiedErrorId"))
    {
        // The message, in as many lines as the console's width made of it, then where it happened,
        // then what ran ("+ …").
        let code = tail[..end]
            .iter()
            .position(|l| l.trim_start().starts_with('+'))
            .unwrap_or(end);
        let said = &tail[..code.saturating_sub(1)];
        let start = said.iter().rposition(|l| l.contains(" : ")).unwrap_or(0);
        let said = said[start..].join(" ");
        let said = said.split_whitespace().collect::<Vec<_>>().join(" ");
        return Some(shorten(if said.is_empty() { &tail[0] } else { &said }));
    }
    let header = Regex::new(r"^[A-Z][A-Za-z]+-(Cookie|Type|Length|Control)\s?:").ok()?;
    tail.iter()
        .rev()
        .find(|l| forms.is_match(l) && !header.is_match(l))
        .map(|l| shorten(l))
}

fn shorten(line: &str) -> String {
    let line = line.trim();
    match line.char_indices().nth(MAX_ERROR) {
        Some((end, _)) => format!("{}…", &line[..end]),
        None => line.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tail_of(text: &str) -> Vec<String> {
        text.lines()
            .filter(|l| !l.trim().is_empty())
            .map(String::from)
            .collect()
    }

    #[test]
    fn an_error_is_told_by_its_form() {
        let powershell = "Start-Process : Este comando no se puede ejecutar debido al error: El sistema no puede \n\
            encontrar el archivo especificado.\nEn línea: 1 Carácter: 1\n+ Start-Process 'C:\\nope\\Docker Desktop.exe'\n\
            + ~~~~~~~~~~~~~~~~\n    + CategoryInfo          : InvalidOperation: (:) [Start-Process], InvalidOperationException\n\
            \x20   + FullyQualifiedErrorId : InvalidOperationException,Microsoft.PowerShell.Commands.StartProcessCommand\n";
        assert_eq!(
            error_in(&tail_of(&format!("starting\n{powershell}"))).as_deref(),
            Some("Start-Process : Este comando no se puede ejecutar debido al error: El sistema no puede encontrar el archivo especificado.")
        );
        for error in [
            "Start-Process: This command cannot be run due to the error: An error occurred.",
            "bash: line 1: docker-compose: command not found",
            "sh: 1: foo: not found",
            "cat: missing.txt: No such file or directory",
            "'foo' is not recognized as an internal or external command,",
            "fatal: not a git repository (or any of the parent directories): .git",
            "ModuleNotFoundError: No module named 'flask'",
            "npm error code ENOENT",
            "error[E0425]: cannot find value `x` in this scope",
            "curl: (7) Failed to connect to localhost port 3000",
            "Cannot connect to the Docker daemon at unix:///var/run/docker.sock.",
            "Error: listen EADDRINUSE: address already in use :::3000",
        ] {
            assert_eq!(error_in(&tail_of(error)).as_deref(), Some(error), "{error}");
        }
    }

    #[test]
    fn warnings_and_ordinary_lines_are_no_error() {
        for fine in [
            "npm warn deprecated inflight@1.0.6: This module is not supported",
            "warning: unused variable: `x`",
            "0 errors, 3 warnings",
            "Test error handling ... ok",
            "Compiling thiserror v1.0.69",
            "Cloning into 'repo'...",
            "remote: Enumerating objects: 12, done.",
            "Content-Type: text/event-stream",
            "Set-Cookie: a=b",
            "Watching for file changes.",
            "src/errors.ts: 14 lines",
        ] {
            assert_eq!(error_in(&tail_of(fine)), None, "{fine}");
        }
    }

    #[test]
    fn an_error_left_behind_is_not_the_end() {
        let mut watch = StuckWatch::new(QUIET);
        watch.feed(Stream::Err, b"fatal: no upstream\n");
        assert!(error_in(watch.tail.make_contiguous()).is_some());
        for i in 0..TAIL_LINES {
            watch.feed(Stream::Out, format!("step {i} done\n").as_bytes());
        }
        assert!(error_in(watch.tail.make_contiguous()).is_none());
    }

    #[test]
    fn the_same_line_again_is_nothing_new() {
        let mut watch = StuckWatch::new(QUIET);
        watch.feed(Stream::Err, b"curl: (7) Failed to connect\n");
        let then = watch.changed;
        std::thread::sleep(Duration::from_millis(5));
        watch.feed(Stream::Err, b"curl: (7) Failed to connect\n");
        assert_eq!(watch.changed, then);
        watch.feed(Stream::Out, b".");
        assert!(watch.changed > then, "dots are");
    }
}
