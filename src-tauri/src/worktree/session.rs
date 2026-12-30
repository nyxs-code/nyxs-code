//! A session's own worktree, on its branch.

use std::fs;
use std::path::Path;

use super::git::{git, git_raw, is_git_repo, repo_root};
use super::keys;
use super::paths::{is_listed_worktree, remove_leftover, worktree_path};
use super::pool::{pool_worktree, take_pooled_worktree};
use super::remote;

/// Copies into a fresh worktree the git-ignored files `.worktreeinclude` names (gitignore
/// patterns): `.env` and other local files a checkout lacks. Only
/// files that are both ignored and listed are copied.
pub(super) fn copy_worktree_includes(workspace: &Path, wt: &Path) -> usize {
    let root = repo_root(workspace);
    let include = root.join(".worktreeinclude");
    if !include.is_file() {
        return 0;
    }
    let include_str = include.to_string_lossy().to_string();
    let listed = |extra: &[&str]| -> Vec<String> {
        let mut args = vec!["ls-files", "--others", "--ignored", "--full-name", "-z"];
        args.extend_from_slice(extra);
        git_raw(&root, &args)
            .map(|out| {
                out.split('\0')
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default()
    };
    let wanted = listed(&["--exclude-from", &include_str]);
    if wanted.is_empty() {
        return 0;
    }
    let ignored: std::collections::HashSet<String> =
        listed(&["--exclude-standard"]).into_iter().collect();
    let mut copied = 0;
    for rel in wanted.iter().filter(|r| ignored.contains(*r)) {
        let from = root.join(rel);
        let to = wt.join(rel);
        if !from.is_file() || to.exists() {
            continue;
        }
        if let Some(parent) = to.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::copy(&from, &to).is_ok() {
            copied += 1;
        }
    }
    copied
}

/// A session's own worktree (Settings' location, one folder per session) on the branch
/// `branch`, made from `base` (HEAD when none was picked in the composer) with nothing seeded:
/// the session's commits are only its own. An existing one is handed back as it is, so
/// reopening the session finds its work.
#[tauri::command(async)]
pub fn session_worktree_create(
    workspace: String,
    id: String,
    branch: String,
    location: Option<String>,
    base: Option<String>,
) -> Result<String, String> {
    if let Some(r) = crate::remote::parse(&workspace) {
        return remote::session_create(&r, &id, &branch, location.as_deref());
    }
    let ws = Path::new(&workspace);
    if !is_git_repo(&workspace) {
        return Err("The project isn't a git repository (worktrees require git).".into());
    }
    if git(ws, &["rev-parse", "--verify", "HEAD"]).is_err() {
        return Err("The repository has no commits yet; can't create a worktree.".into());
    }
    let branch = branch.trim();
    if branch.is_empty() || git(ws, &["check-ref-format", "--branch", branch]).is_err() {
        return Err(format!("\"{branch}\" isn't a valid branch name."));
    }
    let path = worktree_path(&workspace, &id, location.as_deref());
    let path_str = path.to_string_lossy().to_string();
    if path.exists() && is_listed_worktree(ws, &path) {
        return Ok(path_str);
    }
    let _ = git(ws, &["worktree", "prune"]);
    if path.exists() {
        // Nyxs's own folder that git doesn't know, left by an interrupted run.
        remove_leftover(&path)?;
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Couldn't create {parent:?}: {e}"))?;
    }
    let exists = git(
        ws,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ],
    )
    .is_ok();
    let base = if exists {
        None
    } else {
        Some(
            match base.as_deref().map(str::trim).filter(|b| !b.is_empty()) {
                // Only a branch, of here or of a remote (`origin/main`): a name git takes as an option
                // or a revision expression is refused.
                Some(b)
                    if ["heads", "remotes"].iter().any(|kind| {
                        let name = format!("refs/{kind}/{b}");
                        git(ws, &["rev-parse", "--verify", "--quiet", &name]).is_ok()
                    }) =>
                {
                    b.to_string()
                }
                Some(b) => return Err(format!("\"{b}\" isn't a branch of this repository.")),
                None => "HEAD".to_string(),
            },
        )
    };
    // A clean worktree another session let go is moved here and switched to the branch: its
    // checkout (and its ignored build output) is mostly there already, unlike a new one's.
    if !take_pooled_worktree(ws, &path, branch, base.as_deref(), location.as_deref()) {
        match &base {
            None => git(ws, &["worktree", "add", &path_str, branch])?,
            // From a remote's branch, git would make it the one a plain `git pull` brings.
            Some(base) => git(
                ws,
                &[
                    "worktree",
                    "add",
                    "--no-track",
                    "-b",
                    branch,
                    &path_str,
                    base,
                ],
            )?,
        };
    }
    copy_worktree_includes(ws, &path);
    Ok(path_str)
}

/// The worktree of a copy of the session that works in `from`: on a branch of its own that starts
/// where that one is, with what it has uncommitted, so the copy goes on from the same files and
/// neither touches the other's.
#[tauri::command(async)]
pub fn session_worktree_fork(
    workspace: String,
    from: String,
    id: String,
    branch: String,
    location: Option<String>,
) -> Result<String, String> {
    if crate::remote::is_remote(&workspace) {
        return Err("A copy's worktree can only be made on this computer.".into());
    }
    let source = Path::new(&from);
    let base = git(source, &["branch", "--show-current"])?;
    if base.is_empty() {
        return Err(format!("{from} isn't on a branch."));
    }
    let path = session_worktree_create(
        workspace.clone(),
        id.clone(),
        branch.clone(),
        location,
        Some(base),
    )?;
    if let Err(e) = super::seed::seed(source, Path::new(&path), &id) {
        // Half filled it would pass for the other session's work.
        let _ = session_worktree_remove(workspace.clone(), path, Some(true));
        let _ = git(Path::new(&workspace), &["branch", "-D", &branch]);
        return Err(e);
    }
    Ok(path)
}

/// Where `session_worktree_create` would put the session's worktree, without making it: a
/// session that makes it on its first write lets its turns reach this folder beforehand.
#[tauri::command]
pub fn session_worktree_path(workspace: String, id: String, location: Option<String>) -> String {
    worktree_path(&workspace, &id, location.as_deref())
        .to_string_lossy()
        .to_string()
}

/// Takes a session's worktree away and keeps its branch (it may have a PR). Without `force`,
/// git refuses when the worktree has uncommitted changes. In a cloud computer it also stays while it
/// has the only copy of a file with keys that git ignores.
#[tauri::command(async)]
pub fn session_worktree_remove(
    workspace: String,
    path: String,
    force: Option<bool>,
) -> Result<(), String> {
    if let Some(r) = crate::remote::parse(&workspace) {
        return remote::session_remove(&r, &path, force.unwrap_or(false));
    }
    let ws = Path::new(&workspace);
    if keys::guarded() && Path::new(&path).exists() {
        let only_there = keys::only_in(Path::new(&path), ws)?;
        if !only_there.is_empty() {
            return Err(format!(
                "The worktree stays: these files are only in it:\n{}",
                only_there.join("\n")
            ));
        }
    }
    // Only when it will go: git keeps one with uncommitted work unless it's forced.
    if force.unwrap_or(false)
        || git(Path::new(&path), &["status", "--porcelain"]).is_ok_and(|s| s.is_empty())
    {
        crate::pty::close_in(Path::new(&path));
    }
    // A clean one is kept for the next session (`pool_worktree`); its branch stays either way.
    if Path::new(&path).exists() && pool_worktree(ws, Path::new(&path)) {
        let _ = git(ws, &["worktree", "prune"]);
        return Ok(());
    }
    if Path::new(&path).exists() {
        let mut args = vec!["worktree", "remove"];
        if force.unwrap_or(false) {
            args.push("--force");
        }
        args.push(&path);
        git(ws, &args)?;
    }
    let _ = git(ws, &["worktree", "prune"]);
    Ok(())
}
