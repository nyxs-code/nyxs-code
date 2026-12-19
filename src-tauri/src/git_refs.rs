//! What a repository's own files tell without asking git, which is a new process each time: whether
//! its refs changed (the Git bar reads them every few seconds), its branches, the default one, and a
//! merge or rebase left half done. Where they can't tell for sure, the answer is `None` and git is
//! asked.

use crate::fswatch::{find_git_dirs, lexical_clean, norm, GitDirs};
use serde::Serialize;
use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::time::UNIX_EPOCH;

/// A symbolic ref may name another; git itself stops at five.
const MAX_HOPS: usize = 5;

/// What HEAD and `refs` (full names) hold, with the configuration that says where a branch is
/// pushed: the same text again means git would answer the same about them. `None` when the files
/// can't tell, and git has to be asked.
#[tauri::command(async)]
pub fn git_refs_stamp(workspace: String, refs: Vec<String>) -> Option<String> {
    stamp(local(&workspace)?, &refs)
}

/// Whether a merge, rebase, cherry-pick or revert was left half done; `None` when git has to be
/// asked.
#[tauri::command(async)]
pub fn git_operation_in_progress(workspace: String) -> Option<bool> {
    let dirs = file_refs(local(&workspace)?)?;
    Some(
        [
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "REBASE_HEAD",
            // A rebase stopped to edit a commit leaves no REBASE_HEAD: its folder says it.
            "rebase-merge",
            "rebase-apply",
        ]
        .iter()
        .any(|name| dirs.git_dir.join(name).exists()),
    )
}

#[derive(Debug, PartialEq, Serialize)]
pub struct DefaultBase {
    /// `None` when the repository has no default branch to compare with.
    name: Option<String>,
}

/// The default branch, as `defaultBaseRef` (gitBase.ts) finds it: what origin/HEAD points to, else
/// the first of main and master, origin's first. `None` when git has to be asked.
#[tauri::command(async)]
pub fn git_default_base(workspace: String) -> Option<DefaultBase> {
    default_base(local(&workspace)?)
}

fn default_base(workspace: &Path) -> Option<DefaultBase> {
    let common = file_refs(workspace)?.common_dir;
    let packed = read_or_empty(&common.join("packed-refs"))?;
    let packed = packed_names(&packed);
    let exists = |name: &str| packed.contains(name) || common.join(name).is_file();
    if let Ok(head) = fs::read_to_string(common.join("refs/remotes/origin/HEAD")) {
        let short = head.trim().strip_prefix("ref: refs/remotes/")?;
        // Git says more of the name when a branch or a tag is called the same.
        let ambiguous = ["refs/", "refs/tags/", "refs/heads/"]
            .iter()
            .any(|dir| exists(&format!("{dir}{short}")));
        return (!ambiguous).then(|| DefaultBase {
            name: Some(short.to_string()),
        });
    }
    let name = ["origin/main", "origin/master", "main", "master"]
        .into_iter()
        .find(|name| {
            ["refs/", "refs/tags/", "refs/heads/", "refs/remotes/"]
                .iter()
                .any(|dir| exists(&format!("{dir}{name}")))
        });
    Some(DefaultBase {
        name: name.map(str::to_string),
    })
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderBranches {
    /// The checked-out branch; `None` on a detached HEAD.
    current: Option<String>,
    branches: BTreeSet<String>,
    /// The branches other worktrees of the repository have checked out, with each one's folder.
    elsewhere: Vec<(String, String)>,
    linked_worktree: bool,
}

/// The branches of a folder's repository, as `readFolderBranches` (gitBranches.ts) asks git for
/// them. `None` when git has to be asked.
#[tauri::command(async)]
pub fn git_folder_branches(workspace: String) -> Option<FolderBranches> {
    folder_branches(local(&workspace)?)
}

fn folder_branches(workspace: &Path) -> Option<FolderBranches> {
    let dirs = file_refs(workspace)?;
    let common = &dirs.common_dir;
    let linked_worktree = dirs.git_dir != *common;
    // A submodule's or a bare repository's folder isn't next to its `.git`, and neither is one moved
    // with `core.worktree`.
    let main_folder = common.parent().filter(|_| common.ends_with(".git"))?;
    for file in [common.join("config"), common.join("config.worktree")] {
        if moves_the_folder(&read_or_empty(&file)?) {
            return None;
        }
    }
    let current = checked_out(&dirs.git_dir)?;
    // Before the packed ones: a branch packed meanwhile is then in one of the two.
    let mut branches = BTreeSet::new();
    loose_branches(&common.join("refs/heads"), "", &mut branches)?;
    let packed = read_or_empty(&common.join("packed-refs"))?;
    let packed = packed_names(&packed);
    for name in packed.iter().filter_map(|n| n.strip_prefix("refs/heads/")) {
        branches.insert(name.to_string());
    }
    // Git writes more of a name that something else also has. Looking each one up takes five reads
    // per branch: only those that start as something in those folders do are.
    let places = ["", "refs/", "refs/tags/", "refs/remotes/"];
    let mut taken = HashSet::new();
    for place in places {
        for entry in entries(&common.join(place))? {
            taken.insert(entry.ok()?.file_name().to_str()?.to_lowercase());
        }
    }
    let ambiguous = |name: &String| {
        let first = name.split('/').next().unwrap_or(name).to_lowercase();
        let loose = taken.contains(&first);
        places
            .iter()
            .map(|place| format!("{place}{name}"))
            .chain([format!("refs/remotes/{name}/HEAD")])
            .any(|full| packed.contains(full.as_str()) || (loose && common.join(full).is_file()))
    };
    if branches.iter().chain(&current).any(ambiguous) {
        return None;
    }

    let mut elsewhere = Vec::new();
    if linked_worktree {
        if let Some(branch) = checked_out(common)? {
            elsewhere.push((branch, slashes(main_folder)?));
        }
    }
    let mut found_own = !linked_worktree;
    for entry in entries(&common.join("worktrees"))? {
        let git_dir = entry.ok()?.path();
        if norm(&git_dir) == norm(&dirs.git_dir) {
            found_own = true;
            continue;
        }
        // Git leaves out one that doesn't say where it is, and lists one whose folder is gone.
        let at = read_or_empty(&git_dir.join("gitdir"))?;
        if at.trim().is_empty() {
            continue;
        }
        let folder = lexical_clean(&git_dir.join(at.trim()));
        let folder = folder.parent().filter(|_| folder.ends_with(".git"))?;
        if let Some(branch) = checked_out(&git_dir)? {
            elsewhere.push((branch, slashes(folder)?));
        }
    }
    found_own.then_some(FolderBranches {
        current,
        branches,
        elsewhere,
        linked_worktree,
    })
}

/// The branch a git folder's HEAD is on, `Some(None)` when it is on a commit. `None` when it holds
/// anything else, or is a link (as git once wrote it), which reads as a commit.
fn checked_out(git_dir: &Path) -> Option<Option<String>> {
    let path = git_dir.join("HEAD");
    if fs::symlink_metadata(&path).ok()?.is_symlink() {
        return None;
    }
    let head = fs::read_to_string(path).ok()?;
    let head = head.trim();
    match head.strip_prefix("ref: refs/heads/") {
        Some(branch) => Some(Some(branch.to_string())),
        None => is_object_id(head).then_some(None),
    }
}

/// Adds the branches with a file of their own in `dir`, named from `refs/heads`. `None` when one
/// holds something git would follow or warn about, or has a name git wouldn't take.
fn loose_branches(dir: &Path, prefix: &str, out: &mut BTreeSet<String>) -> Option<()> {
    for entry in entries(dir)? {
        let entry = entry.ok()?;
        let file_name = entry.file_name();
        let part = file_name.to_str()?;
        // Not refs to git either: a lock is a write under way.
        if part.starts_with('.') || part.ends_with(".lock") {
            continue;
        }
        if part.contains(|c: char| c.is_ascii_control() || " ~^:?*[\\".contains(c))
            || part.contains("..")
            || part.contains("@{")
            || part.ends_with('.')
        {
            return None;
        }
        let name = format!("{prefix}{part}");
        let kind = entry.file_type().ok()?;
        if kind.is_symlink() {
            return None;
        }
        if kind.is_dir() {
            loose_branches(&entry.path(), &format!("{name}/"), out)?;
            continue;
        }
        match fs::read_to_string(entry.path()) {
            Ok(held) if is_object_id(held.trim()) => {
                out.insert(name);
            }
            // Deleted or packed since it was listed.
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            _ => return None,
        }
    }
    Some(())
}

/// Whether a repository's configuration says its files aren't in the folder that holds `.git`.
fn moves_the_folder(config: &str) -> bool {
    config.lines().any(|line| {
        // A key may follow its section on the same line.
        let line = line.rsplit_once(']').map_or(line, |(_, rest)| rest);
        let (key, value) = line.split_once('=').unwrap_or((line, "true"));
        match key.trim().to_ascii_lowercase().as_str() {
            "worktree" => true,
            "bare" => !value.trim().eq_ignore_ascii_case("false"),
            _ => false,
        }
    })
}

fn is_object_id(text: &str) -> bool {
    matches!(text.len(), 40 | 64)
        && text.bytes().all(|b| b.is_ascii_hexdigit())
        && text.bytes().any(|b| b != b'0')
}

/// The address of each folder's remote `remote`, as its repository's configuration has it. `None`
/// when there's none there or it isn't plain, and git has to be asked: one may come from a file the
/// configuration includes. Git may also rewrite it (`insteadOf`), so this says which repository it
/// is, not where to connect.
#[tauri::command(async)]
pub fn git_remote_urls(folders: Vec<String>, remote: String) -> Vec<Option<String>> {
    folders
        .iter()
        .map(|folder| {
            let dirs = find_git_dirs(local(folder)?)?;
            remote_url(
                &fs::read_to_string(dirs.common_dir.join("config")).ok()?,
                &remote,
            )
        })
        .collect()
}

fn remote_url(config: &str, remote: &str) -> Option<String> {
    let wanted = format!("[remote \"{remote}\"]");
    let mut here = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            here = line == wanted;
            continue;
        }
        let Some((key, value)) = line.split_once('=').filter(|_| here) else {
            continue;
        };
        if key.trim().eq_ignore_ascii_case("url") {
            let value = value.trim();
            // Quotes, escapes and comments are git's to read.
            let plain = !value.is_empty() && !value.contains(['"', '\\', '#', ';']);
            return plain.then(|| value.to_string());
        }
    }
    None
}

/// A folder's entries, none when it isn't there.
fn entries(dir: &Path) -> Option<impl Iterator<Item = std::io::Result<fs::DirEntry>>> {
    match fs::read_dir(dir) {
        Ok(entries) => Some(Some(entries).into_iter().flatten()),
        Err(e) if e.kind() == ErrorKind::NotFound => Some(None.into_iter().flatten()),
        Err(_) => None,
    }
}

/// A path as git writes it.
fn slashes(path: &Path) -> Option<String> {
    let text = path.to_str()?;
    Some(if cfg!(windows) {
        text.replace('\\', "/")
    } else {
        text.to_string()
    })
}

fn read_or_empty(path: &Path) -> Option<String> {
    match fs::read_to_string(path) {
        Ok(text) => Some(text),
        Err(e) if e.kind() == ErrorKind::NotFound => Some(String::new()),
        Err(_) => None,
    }
}

/// The full names in `packed-refs`.
fn packed_names(text: &str) -> HashSet<&str> {
    text.lines()
        .filter(|l| !l.starts_with(['#', '^']))
        .filter_map(|l| l.split_once(' ').map(|(_, name)| name.trim()))
        .collect()
}

/// A folder on this PC whose `.git` is the one git would use. An `ssh://` one isn't a path here,
/// and would be looked up from the app's own folder.
fn local(workspace: &str) -> Option<&Path> {
    let elsewhere = ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE"]
        .iter()
        .any(|v| std::env::var_os(v).is_some());
    let path = Path::new(workspace);
    (path.is_absolute() && !elsewhere).then_some(path)
}

/// The folder's git folders, when its refs are files (a reftable is git's to read).
fn file_refs(workspace: &Path) -> Option<GitDirs> {
    find_git_dirs(workspace).filter(|d| !d.common_dir.join("reftable").exists())
}

fn stamp(workspace: &Path, refs: &[String]) -> Option<String> {
    let dirs = file_refs(workspace)?;
    let mut out = format!("{}\n", dirs.git_dir.display());
    for file in [
        dirs.common_dir.join("packed-refs"),
        dirs.common_dir.join("config"),
        dirs.git_dir.join("config.worktree"),
    ] {
        out += &file_stamp(&file)?;
        out.push('\n');
    }
    let head = fs::read_to_string(dirs.git_dir.join("HEAD")).ok()?;
    out += head.trim();
    out.push('\n');
    let head_ref = head.trim().strip_prefix("ref: ").map(str::to_string);
    for name in head_ref.iter().chain(refs) {
        let mut name = name.clone();
        for _ in 0..MAX_HOPS {
            if !is_ref_name(&name) {
                return None;
            }
            let held = match fs::read_to_string(dirs.common_dir.join(&name)) {
                Ok(text) => text.trim().to_string(),
                // Packed, gone, or a folder of refs (`refs/origin`).
                Err(_) if !dirs.common_dir.join(&name).is_file() => String::new(),
                Err(_) => return None,
            };
            out += &format!("{name} {held}\n");
            match held.strip_prefix("ref: ") {
                Some(next) => name = next.to_string(),
                None => break,
            }
        }
    }
    Some(out)
}

/// A file's time and size, "-" when it isn't there.
fn file_stamp(path: &Path) -> Option<String> {
    match fs::metadata(path) {
        Ok(m) => {
            let at = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
            Some(format!("{}:{}", at.as_nanos(), m.len()))
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Some("-".into()),
        Err(_) => None,
    }
}

/// Only names inside `refs/`: the name becomes a path.
fn is_ref_name(name: &str) -> bool {
    name.starts_with("refs/") && !name.contains("..") && !name.contains(['\\', ':', '\0'])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn reads_a_remotes_address_from_the_configuration() {
        let config = "[core]\n\turl = no\n[remote \"upstream\"]\n\turl = https://github.com/up/app\n\
            [remote \"origin\"]\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n\
            \tURL = git@github.com:me/app.git\r\n\turl = second\n[branch \"main\"]\n\tremote = origin\n";
        let url = |name| remote_url(config, name);
        assert_eq!(url("origin").as_deref(), Some("git@github.com:me/app.git"));
        assert_eq!(
            url("upstream").as_deref(),
            Some("https://github.com/up/app")
        );
        assert_eq!(url("fork"), None);
        for odd in ["\"C:/a b\"", "x # note", "a\\\\b", ""] {
            let config = format!("[remote \"origin\"]\n\turl = {odd}\n");
            assert_eq!(remote_url(&config, "origin"), None, "{odd}");
        }
        let missing = std::env::temp_dir().join("nyxs-no-such-repo");
        assert_eq!(
            git_remote_urls(
                vec![missing.to_string_lossy().into(), "ssh://box/app".into()],
                "origin".into()
            ),
            [None, None]
        );
    }

    struct Repo(PathBuf);

    impl Repo {
        fn new(name: &str) -> Repo {
            let dir =
                std::env::temp_dir().join(format!("nyxs-gitrefs-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            let repo = Repo(dir);
            repo.write("HEAD", "ref: refs/heads/main\n");
            repo.write("config", "[core]\n");
            repo.write("refs/heads/main", "aaa\n");
            repo.write(
                "refs/remotes/origin/HEAD",
                "ref: refs/remotes/origin/main\n",
            );
            repo.write("refs/remotes/origin/main", "bbb\n");
            repo
        }

        fn write(&self, name: &str, text: &str) {
            let path = self.0.join(".git").join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }

        fn stamp(&self) -> Option<String> {
            stamp(&self.0, &["refs/remotes/origin/HEAD".to_string()])
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn stays_the_same_until_something_it_covers_changes() {
        let repo = Repo::new("changes");
        let mut last = repo.stamp().unwrap();
        assert_eq!(repo.stamp().unwrap(), last);
        // A ref nobody asked about.
        repo.write("refs/heads/other", "ccc\n");
        assert_eq!(repo.stamp().unwrap(), last);
        for (file, text) in [
            // A commit, a fetch (behind origin/HEAD), another branch, a push set up, refs packed.
            ("refs/heads/main", "ddd\n"),
            ("refs/remotes/origin/main", "eee\n"),
            ("HEAD", "ref: refs/heads/other\n"),
            ("config", "[core]\n[push]\n"),
            ("packed-refs", "ddd refs/heads/main\n"),
        ] {
            repo.write(file, text);
            let now = repo.stamp().unwrap();
            assert_ne!(now, last, "{file}");
            last = now;
        }
    }

    #[test]
    fn reads_a_linked_worktree_in_its_own_folder_and_the_common_one() {
        let repo = Repo::new("linked");
        repo.write("worktrees/w/HEAD", "ref: refs/heads/side\n");
        repo.write("worktrees/w/commondir", "../..\n");
        repo.write("refs/heads/side", "fff\n");
        let linked = repo.0.join("w");
        fs::create_dir_all(&linked).unwrap();
        fs::write(linked.join(".git"), "gitdir: ../.git/worktrees/w\n").unwrap();
        let got = stamp(&linked, &[]).unwrap();
        assert!(got.contains("refs/heads/side fff"), "{got}");
    }

    #[test]
    fn finds_the_default_branch_as_git_does() {
        let repo = Repo::new("base");
        let base = || default_base(&repo.0);
        let named = |name: &str| {
            Some(DefaultBase {
                name: Some(name.into()),
            })
        };
        let gone = |name: &str| fs::remove_file(repo.0.join(".git").join(name)).unwrap();
        repo.write("refs/remotes/origin/HEAD", "ref: refs/remotes/origin/dev\n");
        assert_eq!(base(), named("origin/dev"));
        // Its short name would be another branch's.
        repo.write("refs/heads/origin/dev", "ccc\n");
        assert_eq!(base(), None);
        gone("refs/remotes/origin/HEAD");
        assert_eq!(base(), named("origin/main"));
        gone("refs/remotes/origin/main");
        assert_eq!(base(), named("main"));
        repo.write(
            "packed-refs",
            "# pack-refs with: peeled\naaa refs/remotes/origin/master\n^bbb\n",
        );
        assert_eq!(base(), named("origin/master"));
        gone("packed-refs");
        gone("refs/heads/main");
        assert_eq!(base(), Some(DefaultBase { name: None }));
    }

    const ID: &str = "0123456789abcdef0123456789abcdef01234567";

    /// Branches `main` (checked out), `packed` and `team/a`.
    fn with_branches(name: &str) -> Repo {
        let repo = Repo::new(name);
        repo.write("refs/heads/main", ID);
        repo.write("refs/heads/team/a", ID);
        repo.write("packed-refs", &format!("{ID} refs/heads/packed\n"));
        repo
    }

    #[test]
    fn lists_the_branches_and_those_other_worktrees_have() {
        let repo = with_branches("branches");
        let linked = repo.0.join("w");
        let gone = repo.0.join("gone");
        for (id, head, folder) in [
            ("w", "ref: refs/heads/team/a\n".to_string(), &linked),
            ("gone", "ref: refs/heads/packed\n".to_string(), &gone),
            ("detached", format!("{ID}\n"), &repo.0.join("detached")),
        ] {
            repo.write(&format!("worktrees/{id}/HEAD"), &head);
            repo.write(&format!("worktrees/{id}/commondir"), "../..\n");
            let at = format!("{}/.git\n", folder.display());
            repo.write(&format!("worktrees/{id}/gitdir"), &at);
        }
        fs::create_dir_all(&linked).unwrap();
        fs::write(linked.join(".git"), "gitdir: ../.git/worktrees/w\n").unwrap();

        let read = |folder: &Path| {
            let mut got = folder_branches(folder).unwrap();
            got.elsewhere.sort();
            got
        };
        let branches: BTreeSet<String> = ["main", "packed", "team/a"].map(String::from).into();
        let has = |branch: &str, folder: &Path| (branch.to_string(), slashes(folder).unwrap());
        assert_eq!(
            read(&repo.0),
            FolderBranches {
                current: Some("main".into()),
                branches: branches.clone(),
                elsewhere: vec![has("packed", &gone), has("team/a", &linked)],
                linked_worktree: false,
            }
        );
        assert_eq!(
            read(&linked),
            FolderBranches {
                current: Some("team/a".into()),
                branches,
                elsewhere: vec![has("main", &repo.0), has("packed", &gone)],
                linked_worktree: true,
            }
        );
    }

    /// What git itself answers, in a repository it made, with branches packed and loose.
    #[test]
    fn lists_the_branches_git_lists() {
        let root = std::env::temp_dir().join(format!("nyxs-gitrefs-real-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let repo = Repo(root);
        let git = |cwd: &Path, args: &[&str]| {
            let mut cmd = std::process::Command::new("git");
            cmd.args(["-c", "user.name=T", "-c", "user.email=t@t"])
                .args(["-c", "commit.gpgsign=false"])
                .args(args)
                .current_dir(cwd);
            let out = cmd.output().unwrap();
            (
                out.status.success(),
                String::from_utf8(out.stdout).unwrap().trim().to_string(),
            )
        };
        let main = repo.0.join("app");
        let linked = repo.0.join("linked");
        fs::create_dir_all(main.join("sub")).unwrap();
        let run = |cwd: &Path, args: &[&str]| assert!(git(cwd, args).0, "{args:?}");
        let same = |cwd: &Path| {
            let got = folder_branches(cwd).unwrap();
            let refs = git(
                cwd,
                &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
            )
            .1;
            assert_eq!(
                got.branches.iter().map(String::as_str).collect::<Vec<_>>(),
                refs.lines().collect::<Vec<_>>()
            );
            let (on_branch, head) = git(cwd, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
            assert_eq!(got.current, on_branch.then_some(head));
            // The real path: a temporary folder may be behind a link (macOS) or a short name.
            let real = |p: &str| norm(&fs::canonicalize(p).unwrap_or_else(|_| p.into()));
            let top = real(&git(cwd, &["rev-parse", "--show-toplevel"]).1);
            let mut elsewhere = Vec::new();
            let mut at = String::new();
            for line in git(cwd, &["worktree", "list", "--porcelain"]).1.lines() {
                if let Some(path) = line.strip_prefix("worktree ") {
                    at = real(path);
                } else if let Some(branch) = line.strip_prefix("branch refs/heads/") {
                    if at != top {
                        elsewhere.push((branch.to_string(), at.clone()));
                    }
                }
            }
            elsewhere.sort();
            let mut got_elsewhere: Vec<_> = got
                .elsewhere
                .iter()
                .map(|(b, p)| (b.clone(), real(p)))
                .collect();
            got_elsewhere.sort();
            assert_eq!(got_elsewhere, elsewhere);
            got
        };

        run(&main, &["init", "-q", "-b", "main"]);
        // No commits yet: HEAD names a branch that isn't there.
        assert!(same(&main).branches.is_empty());
        run(&main, &["commit", "-q", "--allow-empty", "-m", "a"]);
        run(&main, &["branch", "team/a"]);
        run(&main, &["branch", "old"]);
        run(&main, &["pack-refs", "--all"]);
        run(&main, &["branch", "año"]);
        let at = linked.to_string_lossy().to_string();
        run(&main, &["worktree", "add", "-q", &at, "team/a"]);
        same(&main);
        same(&main.join("sub"));
        assert!(same(&linked).linked_worktree);
        // A worktree whose folder was deleted by hand still holds its branch.
        fs::remove_dir_all(&linked).unwrap();
        run(&main, &["branch", "-q", "-D", "old"]);
        run(&main, &["checkout", "-q", "--detach"]);
        assert_eq!(same(&main).elsewhere.len(), 1);
    }

    #[test]
    fn leaves_to_git_the_branches_it_would_read_another_way() {
        for (n, (file, text)) in [
            // A tag of the same name, a branch that follows another, a broken one, a name git
            // doesn't take, a HEAD outside the branches, and a repository whose files are elsewhere.
            ("refs/tags/main", ID),
            ("refs/heads/alias", "ref: refs/heads/main\n"),
            ("refs/heads/broken", ""),
            ("refs/heads/a b", ID),
            ("HEAD", "ref: refs/remotes/origin/main\n"),
            ("config", "[core]\n\tbare = true\n"),
            ("config", "[core] worktree = ../app\n"),
        ]
        .into_iter()
        .enumerate()
        {
            let repo = with_branches(&format!("doubt{n}"));
            assert!(folder_branches(&repo.0).is_some());
            repo.write(file, text);
            assert_eq!(folder_branches(&repo.0), None, "{file}: {text}");
        }
        // A write under way isn't a branch.
        let repo = with_branches("lock");
        repo.write("refs/heads/main.lock", "");
        assert_eq!(folder_branches(&repo.0).unwrap().branches.len(), 3);
    }

    #[test]
    fn sees_an_operation_left_half_done() {
        let repo = Repo::new("operation");
        let at = repo.0.to_string_lossy().to_string();
        assert_eq!(git_operation_in_progress(at.clone()), Some(false));
        repo.write("rebase-merge/done", "");
        assert_eq!(git_operation_in_progress(at), Some(true));
        assert_eq!(git_operation_in_progress("ssh://host/repo".into()), None);
    }

    #[test]
    fn leaves_to_git_what_the_files_do_not_tell() {
        let repo = Repo::new("unknown");
        assert_eq!(stamp(&repo.0, &["refs/../config".into()]), None);
        repo.write("reftable/tables.list", "");
        assert_eq!(repo.stamp(), None);
    }
}
