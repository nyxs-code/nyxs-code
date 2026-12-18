//! What a folder of the cloud computer has that isn't committed goes with the session that starts in
//! it, into its worktree and as it was there: changes without a commit. The folder isn't touched, nor
//! its index: what it has is read through the copy of it that `carry::wip_commit` uses.

use std::fs;
use std::path::Path;

use super::carry::{command, output, run, wip_commit};
use super::git::repo_root;
use super::handoff::kept_secrets;

/// Fills `wt`, the new worktree of session `id`, and answers how many files came. Once: from then on
/// the worktree has the session's work. The mark says whose, for a worktree may be handed on to
/// another session (pool.rs), and without it nothing has run in there yet, so a copy that was cut
/// starts over.
pub(super) fn seed(workspace: &Path, wt: &Path, id: &str) -> Result<usize, String> {
    let mark = wt.join(run(wt, &["rev-parse", "--git-path", "nyxs-seeded"])?);
    if let Ok(text) = fs::read_to_string(&mark) {
        if let Some((_, count)) = text.split_once('\n').filter(|(whose, _)| *whose == id) {
            return count
                .trim()
                .parse()
                .map_err(|e| format!("{}: {e}", mark.display()));
        }
    }
    let root = repo_root(workspace);
    let now = wip_commit(&root, "nyxs: workspace snapshot")?;

    run(wt, &["reset", "--quiet", "--hard"])?;
    run(wt, &["clean", "--quiet", "--force", "-d"])?;
    let list = ["diff", "--name-only", "--no-renames", "-z", "HEAD", &now];
    let changed = output(command(wt, &list))?
        .split(|b| *b == 0)
        .filter(|p| !p.is_empty())
        .count();
    run(wt, &["read-tree", "-m", "-u", "HEAD", &now])?;
    run(wt, &["reset", "--quiet"])?;
    // What has keys never goes in a commit of ours, but this is the same computer.
    let keys = kept_secrets(&root, &now)?;
    for file in &keys {
        let (from, to) = (root.join(file), wt.join(file));
        if let Some(dir) = to.parent() {
            fs::create_dir_all(dir)
                .map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
        }
        fs::copy(&from, &to).map_err(|e| format!("Couldn't copy {file}: {e}"))?;
    }
    let count = changed + keys.len();
    crate::agent::text_io::write_atomic(&mark, format!("{id}\n{count}").as_bytes())
        .map_err(|e| format!("Couldn't write {}: {e}", mark.display()))?;
    Ok(count)
}

/// For a session host only (`nyxs --host`), right after it makes the worktree.
#[tauri::command(async)]
pub fn nyxs_host_seed_worktree(
    workspace: String,
    path: String,
    id: String,
) -> Result<usize, String> {
    if !crate::host::active() {
        return Err("Not a host".into());
    }
    seed(Path::new(&workspace), Path::new(&path), &id)
}
