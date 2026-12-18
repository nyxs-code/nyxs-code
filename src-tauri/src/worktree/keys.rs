//! In a cloud computer, the files with keys that git ignores. They are in no commit and no `git
//! status` tells of them, so without this a worktree would take them away when it goes, or hand them
//! to another session. On the user's PC nothing looks at them: worktrees work there as always.

use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::Stdio;

use super::carry::command;
use super::git::repo_root;
use crate::walk::{is_secret_file, IgnoredDirs};

/// Whether worktrees look after them: only where a session host runs.
pub(super) fn guarded() -> bool {
    #[cfg(test)]
    if tests::GUARDED.get() {
        return true;
    }
    crate::host::active()
}

/// The ones in `root`, from it. Not in `node_modules` nor the other folders that never have the
/// project's own files (walk.rs), where there can be thousands, nor in another repository.
pub(super) fn ignored_keys(root: &Path) -> Result<Vec<String>, String> {
    let mut found = Vec::new();
    let mut dirs = IgnoredDirs::of(root);
    let mut pending = vec![String::new()];
    while let Some(dir) = pending.pop() {
        let at = root.join(&dir);
        let entries =
            fs::read_dir(&at).map_err(|e| format!("Couldn't list {}: {e}", at.display()))?;
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let rel = if dir.is_empty() {
                name
            } else {
                format!("{dir}/{name}")
            };
            // Not through a link to a folder, which may lead anywhere.
            let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
            if is_dir {
                if !dirs.skips(root, &rel) && !entry.path().join(".git").exists() {
                    pending.push(rel);
                }
            } else if is_secret_file(Path::new(&rel)) && entry.path().is_file() {
                found.push(rel);
            }
        }
    }
    let mut ignored = ignored_of(root, &found)?;
    ignored.sort();
    Ok(ignored)
}

/// Which of `files` git ignores. One it follows isn't, whatever the rules say.
fn ignored_of(root: &Path, files: &[String]) -> Result<Vec<String>, String> {
    if files.is_empty() {
        return Ok(Vec::new());
    }
    let mut child = command(root, &["check-ignore", "-z", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Couldn't run git: {e}"))?;
    let stdin = child.stdin.take();
    let names = files.join("\0") + "\0";
    let feed = std::thread::spawn(move || stdin.map(|mut i| i.write_all(names.as_bytes())));
    let out = child
        .wait_with_output()
        .map_err(|e| format!("Couldn't run git: {e}"))?;
    let _ = feed.join();
    // 1 is that it ignores none of them.
    if !matches!(out.status.code(), Some(0 | 1)) {
        return Err(format!("git check-ignore failed ({:?})", out.status.code()));
    }
    Ok(out
        .stdout
        .split(|b| *b == 0)
        .filter(|p| !p.is_empty())
        .map(|p| String::from_utf8_lossy(p).into_owned())
        .collect())
}

/// The ones of the worktree `wt` that would be lost with it: the folder it was made from, `source`,
/// doesn't have them, or has something else in them.
pub(super) fn only_in(wt: &Path, source: &Path) -> Result<Vec<String>, String> {
    let (wt, source) = (repo_root(wt), repo_root(source));
    let mut keys = ignored_keys(&wt)?;
    keys.retain(|file| {
        let read = |root: &Path| fs::read(root.join(file)).ok();
        let here = read(&wt);
        here.is_none() || here != read(&source)
    });
    Ok(keys)
}

/// Whether `wt` can be handed to another session. Without an answer, it can't.
pub(super) fn has_none(wt: &Path) -> bool {
    !guarded() || ignored_keys(wt).is_ok_and(|keys| keys.is_empty())
}

#[cfg(test)]
pub(super) mod tests {
    use std::cell::Cell;

    thread_local! {
        /// As in a host, for the test of this thread.
        pub(in crate::worktree) static GUARDED: Cell<bool> = const { Cell::new(false) };
    }
}
