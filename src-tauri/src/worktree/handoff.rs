//! "Bring it to this computer": a cloud session's work goes to its branch in the remote, where the
//! other computer takes it from. All of it but what looks like keys, and said with the commit's hash,
//! so whoever takes it can tell it is really there.
//!
//! Every step can be cut and done again. The commit that is about to go up is noted in a ref of ours,
//! so doing it again sends that one and not a twin of it, which the remote would refuse. It never
//! forces: a branch that moved in the remote has someone else's work.

use std::path::Path;

use serde::Serialize;

use super::carry::{
    ask, command, commit_of, has_lfs, new_files, output, push, push_lfs, run, wip_commit,
};
use super::git::repo_root;
use super::keys;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HandedOff {
    pub(super) branch: String,
    pub(super) sha: String,
    /// Files that look like they hold keys, new or changed, and in no commit: they stay here as they
    /// are. Also the ones git ignores, unless the folder the session started from has the same.
    pub(super) left: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HandoffError {
    /// `secrets_committed`: the session has `files` with keys in its commits, and nobody said that
    /// they can go. `rejected`: the remote's branch has something this one doesn't, or a rule of it says no.
    /// `denied`: no permission. `offline`: no answer. `failed`: anything else.
    pub(super) code: &'static str,
    pub(super) detail: String,
    /// The first of them, from the repository's root.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) files: Vec<String>,
    /// How many there are.
    #[serde(skip_serializing_if = "is_zero")]
    pub(super) total: usize,
}

const FILES_SAID: usize = 50;

fn is_zero(n: &usize) -> bool {
    *n == 0
}

/// Git says it in words only; `carry::command` fixes its language.
pub(super) fn why(said: &str) -> &'static str {
    let said = said.to_lowercase();
    let has = |any: &[&str]| any.iter().any(|w| said.contains(w));
    if has(&[
        "permission to ",
        "permission denied",
        "refusing to allow",
        "authentication failed",
        "could not read username",
        "could not read password",
        "terminal prompts disabled",
        "repository not found",
        "access denied",
        "error: 401",
        "error: 403",
    ]) {
        "denied"
    } else if has(&["[rejected]", "[remote rejected]"]) {
        "rejected"
    } else if has(&[
        "could not resolve",
        "failed to connect",
        "couldn't connect",
        "could not connect",
        "timed out",
        "connection refused",
        "connection reset",
        "network is unreachable",
        "no route to host",
        "unable to access",
        "could not read from remote",
        "the remote end hung up",
    ]) {
        "offline"
    } else {
        "failed"
    }
}

fn error(code: &'static str, detail: String) -> HandoffError {
    HandoffError {
        code,
        detail,
        files: Vec::new(),
        total: 0,
    }
}

fn failed(detail: String) -> HandoffError {
    error("failed", detail)
}

/// The files of the folder that look like they hold keys and `commit` doesn't have as they are.
pub(super) fn kept_secrets(root: &Path, commit: &str) -> Result<Vec<String>, String> {
    let list = [
        "diff",
        "--name-only",
        "--no-renames",
        "--diff-filter=AMT",
        "-z",
        commit,
        "--",
    ];
    let mut kept = new_files(root)?.1;
    for path in output(command(root, &list))?.split(|b| *b == 0) {
        let path = String::from_utf8_lossy(path).into_owned();
        if !path.is_empty() && crate::walk::is_secret_file(Path::new(&path)) {
            kept.push(path);
        }
    }
    kept.sort();
    kept.dedup();
    Ok(kept)
}

/// Files that look like they hold keys, added or changed in the commits the session made: the ones after where its
/// branch started (`repo.ts` notes it), without what the remote has already. One that was deleted
/// later is in them all the same.
fn committed_secrets(root: &Path, branch: &str, sha: &str) -> Result<Vec<String>, String> {
    let start = commit_of(root, &format!("refs/nyxs/start/{branch}"));
    let there = format!("--remotes={}", remote_name(root)?);
    let mut args = vec![
        "log",
        "--format=",
        "--name-only",
        "--no-renames",
        "--diff-filter=d",
        "--no-show-signature",
        "--no-color",
        "-c",
        "-z",
        sha,
        "--not",
        &there,
    ];
    args.extend(start.as_deref());
    args.push("--");
    let mut files: Vec<String> = output(command(root, &args))?
        .split(|b| *b == 0)
        .map(|p| {
            String::from_utf8_lossy(p)
                .trim_start_matches('\n')
                .to_string()
        })
        .filter(|p| !p.is_empty() && crate::walk::is_secret_file(Path::new(p)))
        .collect();
    files.sort();
    files.dedup();
    Ok(files)
}

fn remote_name(root: &Path) -> Result<String, String> {
    let remotes = run(root, &["remote"])?;
    remotes
        .lines()
        .find(|r| *r == "origin")
        .or_else(|| remotes.lines().next())
        .map(String::from)
        .ok_or_else(|| "The folder has no remote repository.".into())
}

fn tree_of(root: &Path, commit: &str) -> Option<String> {
    ask(root, &["rev-parse", &format!("{commit}^{{tree}}")])
}

fn is_in(root: &Path, old: &str, new: &str) -> bool {
    run(root, &["merge-base", "--is-ancestor", old, new]).is_ok()
}

/// What the agent staged and looks like it holds keys goes back to being a new file, which stays.
fn unstage_secrets(root: &Path) -> Result<(), String> {
    let list = [
        "diff",
        "--cached",
        "--name-only",
        "--diff-filter=A",
        "--no-renames",
        "-z",
    ];
    for path in output(command(root, &list))?.split(|b| *b == 0) {
        let path = String::from_utf8_lossy(path).into_owned();
        if !path.is_empty() && crate::walk::is_secret_file(Path::new(&path)) {
            run(root, &["rm", "--cached", "--quiet", "--force", "--", &path])?;
        }
    }
    Ok(())
}

fn note_of(branch: &str) -> String {
    format!("refs/nyxs/handoff/{branch}")
}

/// The commit to send, noted as such unless it has keys that nobody allowed.
pub(super) fn commit_to_send(
    root: &Path,
    branch: &str,
    message: &str,
    allow_secrets: bool,
) -> Result<String, HandoffError> {
    let sha = everything(root, branch, message).map_err(failed)?;
    if !allow_secrets {
        let mut files = committed_secrets(root, branch, &sha).map_err(failed)?;
        if !files.is_empty() {
            let total = files.len();
            files.truncate(FILES_SAID);
            return Err(HandoffError {
                files,
                total,
                ..error("secrets_committed", String::new())
            });
        }
    }
    run(root, &["update-ref", &note_of(branch), &sha]).map_err(failed)?;
    Ok(sha)
}

/// A commit with the folder as it is now, after everything its branch had here.
fn everything(root: &Path, branch: &str, message: &str) -> Result<String, String> {
    unstage_secrets(root)?;
    let noted = note_of(branch);
    let last = commit_of(root, &noted);
    let head = commit_of(root, "HEAD");
    let own = commit_of(root, &format!("refs/heads/{branch}"));
    let mut sha = wip_commit(root, message)?;
    if let Some(last) = &last {
        let holds = |old: &Option<String>| old.as_ref().is_none_or(|old| is_in(root, old, last));
        if tree_of(root, last) == tree_of(root, &sha) && holds(&head) && holds(&own) {
            return Ok(last.clone());
        }
    }
    // The agent may be in another branch, or have rewritten its own after an earlier handoff: what
    // there was stays in the history, so nothing is lost and the remote can take it.
    let mut parents: Vec<&String> = Vec::new();
    for old in last.iter().chain(&own) {
        if !is_in(root, old, &sha) && !parents.contains(&old) {
            parents.push(old);
        }
    }
    if !parents.is_empty() {
        let tree = format!("{sha}^{{tree}}");
        let mut args = vec!["commit-tree", &tree, "-m", message, "-p", &sha];
        for parent in parents {
            args.extend(["-p", parent.as_str()]);
        }
        sha = run(root, &args)?;
    }
    Ok(sha)
}

/// The session's branch takes the commit, so the work here goes on from what is sent. Any other (the
/// agent changed to one of the user's) stays as it was: only the session's goes up.
pub(super) fn take_commit(root: &Path, branch: &str, sha: &str) -> Result<(), String> {
    let on = ask(root, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if on.as_deref() != Some(branch) {
        return Ok(());
    }
    if commit_of(root, "HEAD").as_deref() != Some(sha) {
        let args = ["update-ref", "-m", "nyxs: handed off", "HEAD", sha];
        run(root, &args)?;
    }
    // The index too, also when a cut between these two left it behind. The files aren't touched.
    run(root, &["reset", "--quiet"]).map(drop)
}

/// Commits what is pending and pushes it to `branch`, the session's own. `source`: the folder the
/// session's worktree was made from.
pub(super) fn hand_off(
    folder: &str,
    source: &str,
    branch: &str,
    message: &str,
    allow_secrets: bool,
) -> Result<HandedOff, HandoffError> {
    let root = repo_root(Path::new(folder));
    if branch.starts_with('-') || run(&root, &["check-ref-format", "--branch", branch]).is_err() {
        return Err(failed(format!("{branch:?} isn't a branch name")));
    }
    let remote = &remote_name(&root).map_err(failed)?;

    let sha = commit_to_send(&root, branch, message, allow_secrets)?;
    take_commit(&root, branch, &sha).map_err(failed)?;
    let left = kept_secrets(&root, &sha).map_err(failed)?.len()
        + keys::only_in(&root, Path::new(source))
            .map_err(failed)?
            .len();

    let there = commit_of(&root, &format!("refs/remotes/{remote}/HEAD"));
    let send = || {
        if has_lfs(&root, there.as_deref(), &sha)? {
            push_lfs(&root, remote, &sha)?;
        }
        push(&root, remote, &format!("{sha}:refs/heads/{branch}"))
    };
    send().map_err(|said: String| {
        let code = why(&said);
        // It surely isn't there, so what the agent does to its commits from now on is its own.
        if matches!(code, "rejected" | "denied") {
            let _ = run(&root, &["update-ref", "-d", &note_of(branch)]);
        }
        error(code, said.chars().take(500).collect())
    })?;
    Ok(HandedOff {
        branch: branch.into(),
        sha,
        left,
    })
}

/// For a session host only (`nyxs --host`): it decides by itself to commit and push.
#[tauri::command(async)]
pub fn nyxs_host_handoff(
    folder: String,
    source: String,
    branch: String,
    message: String,
    allow_secrets: bool,
) -> Result<HandedOff, HandoffError> {
    if !crate::host::active() {
        return Err(failed("Not a host".into()));
    }
    hand_off(&folder, &source, &branch, &message, allow_secrets)
}
