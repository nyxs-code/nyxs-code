//! What a session in the cloud starts from: the repository's remote. Counts the files that aren't
//! there yet, and takes them along when the user asks, in a branch of their own.
//!
//! Nothing of the user's changes: the commit is made from a copy of the index in a temporary folder
//! and pushed by its hash, so their branch, their index, what they have staged and their files stay as
//! they were, and no local branch is made. Their hooks don't run either: it isn't a commit of theirs.
//!
//! What looks like keys doesn't go by itself. What is in no commit stays, staged or not: a new file
//! isn't there, and one that git follows goes as the last commit has it. What a commit that isn't
//! pushed wrote can't be taken out of it: it goes only if the user, with the file's name in front, said
//! so.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::git::repo_root;

const PREFIX: &str = "nyxs/wip-";
const GITLINK: &str = "160000";
const NOTHING: &str = "000000";
const PUSH_LIMIT: Duration = Duration::from_secs(10 * 60);
const CLONE_LIMIT: Duration = Duration::from_secs(60 * 60);

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CloudStart {
    /// Its address for someone without this PC's SSH keys.
    pub(super) url: String,
    /// The branch the session starts from; the remote's default one when this one isn't there.
    pub(super) branch: Option<String>,
    /// Files with changes that aren't in the remote: not committed, not pushed or new.
    pub(super) unsent: usize,
    /// Files that look like they hold keys (`walk::is_secret_file`) with something in no commit, which
    /// never goes.
    pub(super) secrets: usize,
}

/// Git for this, in `dir`: never asks anything, and leaves the user's index alone also where git
/// itself would refresh it.
pub(super) fn command(dir: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(dir)
        .args([
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.quotePath=false",
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdin(Stdio::null());
    crate::agent::hide_console(&mut cmd);
    crate::host::lend_git(&mut cmd);
    cmd
}

pub(super) fn output(mut cmd: Command) -> Result<Vec<u8>, String> {
    let out = cmd.output().map_err(|e| format!("Couldn't run git: {e}"))?;
    if out.status.success() {
        return Ok(out.stdout);
    }
    let said = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Err(if said.is_empty() {
        format!("git failed ({:?})", out.status.code())
    } else {
        said
    })
}

pub(super) fn run(dir: &Path, args: &[&str]) -> Result<String, String> {
    output(command(dir, args)).map(|out| String::from_utf8_lossy(&out).trim().to_string())
}

pub(super) fn ask(dir: &Path, args: &[&str]) -> Option<String> {
    run(dir, args).ok().filter(|s| !s.is_empty())
}

/// The address to clone from with a token: `https` and without credentials. `None` for a folder or
/// anything else the cloud can't reach.
pub(super) fn https_url(url: &str) -> Option<String> {
    let url = url.trim();
    let (scheme, rest) = match url.split_once("://") {
        Some((scheme, rest)) => (scheme.to_ascii_lowercase(), rest.to_string()),
        // `git@github.com:owner/repo`; a single letter is a Windows drive.
        None => {
            let (host, path) = url.split_once(':')?;
            if host.contains(['/', '\\']) || host.len() < 2 {
                return None;
            }
            (
                "ssh".into(),
                format!("{host}/{}", path.trim_start_matches('/')),
            )
        }
    };
    let (host, path) = rest.split_once('/')?;
    let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
    // The port of an SSH address isn't the web's.
    let host = match scheme.as_str() {
        "https" => host,
        "ssh" | "git+ssh" | "ssh+git" => host.split(':').next()?,
        _ => return None,
    };
    let path = path.trim_matches('/');
    let named = host.split(':').next().unwrap_or_default();
    let local = named == "localhost" || named.parse::<std::net::IpAddr>().is_ok();
    if !named.contains('.') || local || path.is_empty() || path.contains(char::is_whitespace) {
        return None;
    }
    // GitHub's SSH through the HTTPS port.
    let host = if host == "ssh.github.com" {
        "github.com"
    } else {
        host
    };
    Some(format!("https://{host}/{path}"))
}

struct Remote {
    name: String,
    url: String,
    /// The branch of HEAD there, as of the last fetch.
    branch: Option<String>,
}

fn remote_of(root: &Path) -> Option<Remote> {
    let names = run(root, &["remote"]).ok()?;
    let names: Vec<&str> = names.lines().collect();
    let branch = ask(root, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
    let own = branch
        .as_ref()
        .and_then(|b| ask(root, &["config", "--get", &format!("branch.{b}.remote")]));
    let name = [own.as_deref(), Some("origin"), names.first().copied()]
        .into_iter()
        .flatten()
        .find(|n| names.contains(n))?
        .to_string();
    let url = https_url(&run(root, &["remote", "get-url", &name]).ok()?)?;
    let there = format!("refs/remotes/{name}/");
    let upstream = ask(root, &["rev-parse", "--symbolic-full-name", "@{upstream}"]);
    let branch = [upstream, branch.map(|b| format!("{there}{b}"))]
        .into_iter()
        .flatten()
        .filter(|r| commit_of(root, r).is_some())
        .find_map(|r| r.strip_prefix(&there).map(String::from));
    Some(Remote { name, url, branch })
}

pub(super) fn commit_of(root: &Path, name: &str) -> Option<String> {
    let commit = format!("{name}^{{commit}}");
    ask(root, &["rev-parse", "--verify", "--quiet", &commit])
}

/// The last commit of HEAD that the cloud would start from, as of the last fetch.
fn shared_with(root: &Path, remote: &Remote) -> Option<String> {
    let default = ["HEAD", "main", "master"].map(String::from);
    let there = remote
        .branch
        .clone()
        .into_iter()
        .chain(default)
        .find_map(|b| commit_of(root, &format!("refs/remotes/{}/{b}", remote.name)))?;
    Some(ask(root, &["merge-base", "HEAD", &there]).unwrap_or(there))
}

fn paths(out: Vec<u8>) -> Vec<String> {
    out.split(|b| *b == 0)
        .filter(|p| !p.is_empty())
        .map(|p| String::from_utf8_lossy(p).into_owned())
        .collect()
}

/// The files git doesn't follow nor ignore, in two: the ones that can go and the ones that look like
/// they hold keys. Only the new ones: what is written in a file it follows is `written_secrets`.
pub(super) fn new_files(root: &Path) -> Result<(Vec<String>, Vec<String>), String> {
    let list = ["ls-files", "--others", "--exclude-standard", "-z"];
    let (secrets, rest) = paths(output(command(root, &list))?)
        .into_iter()
        // Another repository inside this one.
        .filter(|p| !p.ends_with('/'))
        .partition(|p| crate::walk::is_secret_file(Path::new(p)));
    Ok((rest, secrets))
}

fn is_secret(path: &str) -> bool {
    crate::walk::is_secret_file(Path::new(path))
}

/// The commit of HEAD, or the empty tree (whatever the repository's hash is) when there is none.
fn head_or_empty(root: &Path) -> Result<String, String> {
    match commit_of(root, "HEAD") {
        Some(head) => Ok(head),
        None => run(root, &["hash-object", "-t", "tree", "--stdin"]),
    }
}

/// The files that look like they hold keys, git follows and aren't as in the last commit: new to it
/// (staged, or only marked to be with `git add -N`) or written since. One deleted has none.
fn written_secrets(root: &Path) -> Result<Vec<String>, String> {
    let head = head_or_empty(root)?;
    let list = [
        "diff",
        "--name-only",
        "--no-renames",
        "--ignore-submodules=all",
        "--diff-filter=d",
        "-z",
        &head,
        "--",
    ];
    let mut found = paths(output(command(root, &list))?);
    found.retain(|p| is_secret(p));
    Ok(found)
}

/// The files that the commits of HEAD leave other than in `base`, without what isn't committed.
fn committed_files(root: &Path, base: Option<&str>) -> Result<Vec<String>, String> {
    let Some(head) = commit_of(root, "HEAD") else {
        return Ok(Vec::new());
    };
    let list = match base {
        Some(base) => vec![
            "diff",
            "--name-only",
            "-z",
            "--no-renames",
            base,
            &head,
            "--",
        ],
        None => vec!["ls-tree", "-r", "--name-only", "-z", &head],
    };
    Ok(paths(output(command(root, &list))?))
}

fn changed_files(root: &Path, base: Option<&str>) -> Result<Vec<String>, String> {
    let list = match base {
        // Submodules apart: what changes inside them isn't in this repository.
        Some(base) => vec![
            "diff",
            "--name-only",
            "-z",
            "--no-renames",
            "--ignore-submodules=all",
            base,
            "--",
        ],
        None => vec!["ls-files", "-z"],
    };
    Ok(paths(output(command(root, &list))?))
}

pub(super) fn start_of(workspace: &str) -> Result<Option<CloudStart>, String> {
    let dir = Path::new(workspace);
    if crate::remote::parse(workspace).is_some()
        || ask(dir, &["rev-parse", "--is-inside-work-tree"]).as_deref() != Some("true")
    {
        return Ok(None);
    }
    let root = repo_root(dir);
    let Some(remote) = remote_of(&root) else {
        return Ok(None);
    };
    let shared = shared_with(&root, &remote);
    let mut changed = changed_files(&root, shared.as_deref())?;
    let written = written_secrets(&root)?;
    if !written.is_empty() {
        // What is written in them stays, and what a commit did to them goes.
        let committed = committed_files(&root, shared.as_deref())?;
        changed.retain(|p| !written.contains(p) || committed.contains(p));
    }
    let (new, secrets) = new_files(&root)?;
    Ok(Some(CloudStart {
        url: remote.url,
        branch: remote.branch,
        unsent: changed.len() + new.len(),
        secrets: secrets.len() + written.len(),
    }))
}

/// What a session in the cloud of this folder would start from. `None` when it can't: it isn't a
/// repository, or its remote can't be reached from elsewhere.
#[tauri::command(async)]
pub fn cloud_repo_start(workspace: String) -> Result<Option<CloudStart>, String> {
    start_of(&workspace)
}

// --- taking the changes along ----------------------------------------------------------------

/// A folder for the copy of the index, gone with this.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Result<Self, String> {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "nyxs-carry-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        );
        let dir = std::env::temp_dir().join(name);
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
        Ok(Self(dir))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// With its date, which a copy loses on Linux: git compares it with the files' to know which ones may
/// have changed in the same second and it has to look inside. With a later one, such a change would
/// stay out without a word.
fn copy_index(own: &Path, copy: &Path) -> std::io::Result<()> {
    let written = fs::metadata(own)?.modified()?;
    fs::copy(own, copy)?;
    fs::File::options()
        .write(true)
        .open(copy)?
        .set_modified(written)
}

/// A commit, on top of HEAD, with the files as they are now, but the ones that look like they hold
/// keys as HEAD has them, or not at all. HEAD itself when nothing changed.
pub(super) fn wip_commit(root: &Path, message: &str) -> Result<String, String> {
    let scratch = Scratch::new()?;
    let index = scratch.0.join("index");
    let own = root.join(run(root, &["rev-parse", "--git-path", "index"])?);
    match copy_index(&own, &index) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            return Err(format!("Couldn't read {}: {e}", own.display()))
        }
        _ => {}
    }
    let with_index = |args: &[&str]| {
        let mut all = vec![
            "-c",
            "core.splitIndex=false",
            "-c",
            "core.safecrlf=false",
            "-c",
            "advice.addEmbeddedRepo=false",
        ];
        all.extend_from_slice(args);
        let mut cmd = command(root, &all);
        cmd.env("GIT_INDEX_FILE", &index);
        cmd
    };
    output(with_index(&["add", "--all", "--", "."]))?;

    let head = commit_of(root, "HEAD");
    let before = head_or_empty(root)?;
    // Two things stay as HEAD has them, if it does. What looks like keys, asked of this index, which
    // has what the user had staged too: a list of the files git doesn't follow wouldn't name those.
    // And submodules: their new commits may exist only here, and the clone would fail. Another
    // repository inside this one isn't part of it.
    let changed = output(with_index(&[
        "diff-index",
        "--cached",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "-z",
        &before,
    ]))?;
    let changed = paths(changed);
    for entry in changed.chunks(2) {
        let [what, path] = entry else { continue };
        let fields: Vec<&str> = what.trim_start_matches(':').split(' ').collect();
        let [old_mode, new_mode, old, ..] = fields[..] else {
            continue;
        };
        // Deleting one takes no key anywhere.
        let keys = new_mode != NOTHING && is_secret(path);
        if new_mode != GITLINK && !keys {
            continue;
        }
        if old_mode == NOTHING {
            output(with_index(&["update-index", "--force-remove", "--", path]))?;
        } else {
            let entry = format!("{old_mode},{old},{path}");
            output(with_index(&["update-index", "--cacheinfo", &entry]))?;
        }
    }

    let tree = String::from_utf8_lossy(&output(with_index(&["write-tree"]))?)
        .trim()
        .to_string();
    let same = head
        .as_ref()
        .and_then(|h| ask(root, &["rev-parse", &format!("{h}^{{tree}}")]));
    if let (Some(head), true) = (&head, same.as_ref() == Some(&tree)) {
        return Ok(head.clone());
    }
    let mut args = vec!["commit-tree", &tree, "-m", message];
    if let Some(head) = &head {
        args.extend(["-p", head]);
    }
    let mut cmd = command(root, &args);
    if ask(root, &["var", "GIT_COMMITTER_IDENT"]).is_none() {
        for who in ["AUTHOR", "COMMITTER"] {
            cmd.env(format!("GIT_{who}_NAME"), "Nyxs");
            cmd.env(format!("GIT_{who}_EMAIL"), "noreply@nyxs.dev");
        }
    }
    output(cmd).map(|out| String::from_utf8_lossy(&out).trim().to_string())
}

/// Runs what talks to the remote, which may wait for a sign-in window that nobody answers.
fn within(mut cmd: Command, limit: Duration) -> Result<(), String> {
    let mut child = cmd
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Couldn't run git: {e}"))?;
    let mut pipe = child.stderr.take();
    let said = std::thread::spawn(move || {
        let mut said = Vec::new();
        if let Some(pipe) = pipe.as_mut() {
            let _ = pipe.read_to_end(&mut said);
        }
        String::from_utf8_lossy(&said).trim().to_string()
    });
    let until = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(50)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("git timed out".into());
            }
            Err(e) => return Err(format!("Couldn't wait for git: {e}")),
        }
    };
    let said = said.join().unwrap_or_default();
    if status.success() {
        Ok(())
    } else {
        Err(if said.is_empty() {
            "git failed".into()
        } else {
            said
        })
    }
}

pub(super) fn push(root: &Path, remote: &str, what: &str) -> Result<(), String> {
    let args = [
        "-c",
        "push.followTags=false",
        "-c",
        "push.gpgSign=false",
        "push",
        "--no-verify",
        "--recurse-submodules=no",
        remote,
        what,
    ];
    within(command(root, &args), PUSH_LIMIT)
}

pub(super) fn push_lfs(root: &Path, remote: &str, commit: &str) -> Result<(), String> {
    within(command(root, &["lfs", "push", remote, commit]), PUSH_LIMIT)
}

/// Whether the commit changes files kept in Git LFS, whose content its own hook would have pushed.
pub(super) fn has_lfs(root: &Path, base: Option<&str>, commit: &str) -> Result<bool, String> {
    let names = match base {
        Some(base) => output(command(
            root,
            &[
                "diff",
                "--name-only",
                "-z",
                "--no-renames",
                base,
                commit,
                "--",
            ],
        ))?,
        None => output(command(
            root,
            &["ls-tree", "-r", "--name-only", "-z", commit],
        ))?,
    };
    if names.is_empty() {
        return Ok(false);
    }
    let mut cmd = command(root, &["check-attr", "--stdin", "-z", "filter"]);
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Couldn't run git: {e}"))?;
    let stdin = child.stdin.take();
    let feed = std::thread::spawn(move || stdin.map(|mut i| i.write_all(&names)));
    let out = child
        .wait_with_output()
        .map_err(|e| format!("Couldn't run git: {e}"))?;
    let _ = feed.join();
    Ok(paths(out.stdout)
        .chunks(3)
        .any(|c| c.last().is_some_and(|v| v == "lfs")))
}

/// Only the branches of this module: their name comes from the app.
fn own_branch(branch: &str) -> Result<(), String> {
    let rest = branch.strip_prefix(PREFIX).unwrap_or_default();
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
    if (1..=80).contains(&rest.len()) && rest.chars().all(plain) {
        Ok(())
    } else {
        Err(format!("Not a branch for the cloud: {branch}"))
    }
}

/// The files that look like they hold keys which the commits of `commit` that the remote doesn't have
/// added or changed: what a later one takes out is in them all the same, and goes up with them.
fn committed_secrets(root: &Path, remote: &str, commit: &str) -> Result<Vec<String>, String> {
    let there = format!("--remotes={remote}");
    let list = [
        "log",
        "--no-show-signature",
        "--no-color",
        "--format=",
        "--name-only",
        "--no-renames",
        "--diff-filter=d",
        "-c",
        "-z",
        commit,
        "--not",
        &there,
        "--",
    ];
    let mut files: Vec<String> = paths(output(command(root, &list))?)
        .into_iter()
        .map(|p| p.trim_start_matches('\n').to_string())
        .filter(|p| is_secret(p))
        .collect();
    files.sort();
    files.dedup();
    Ok(files)
}

pub(super) fn unsent_secrets(workspace: &str) -> Result<Vec<String>, String> {
    let root = repo_root(Path::new(workspace));
    match (remote_of(&root), commit_of(&root, "HEAD")) {
        (Some(remote), Some(head)) => committed_secrets(&root, &remote.name, &head),
        _ => Ok(Vec::new()),
    }
}

/// The files that look like they hold keys in the commits that aren't pushed: taking the changes
/// along uploads them, which is for the user to decide.
#[tauri::command(async)]
pub fn cloud_repo_unsent_secrets(workspace: String) -> Result<Vec<String>, String> {
    unsent_secrets(&workspace)
}

/// `allowed`: the files with keys that the user saw and lets go. With any other it isn't pushed.
pub(super) fn carry(
    workspace: &str,
    branch: &str,
    message: &str,
    allowed: &[String],
) -> Result<(), String> {
    own_branch(branch)?;
    let root = repo_root(Path::new(workspace));
    let remote = remote_of(&root).ok_or("The folder has no remote repository.")?;
    let commit = wip_commit(&root, message)?;
    let mut unseen = committed_secrets(&root, &remote.name, &commit)?;
    unseen.retain(|p| !allowed.contains(p));
    if !unseen.is_empty() {
        return Err(format!(
            "Not pushed, these files may hold keys:\n{}",
            unseen.join("\n")
        ));
    }
    if has_lfs(&root, shared_with(&root, &remote).as_deref(), &commit)? {
        push_lfs(&root, &remote.name, &commit)?;
    }
    push(
        &root,
        &remote.name,
        &format!("{commit}:refs/heads/{branch}"),
    )
}

/// Pushes the folder as it is now, with what isn't committed, to `branch` of its remote.
#[tauri::command(async)]
pub fn cloud_repo_carry(
    workspace: String,
    branch: String,
    message: String,
    allowed: Option<Vec<String>>,
) -> Result<(), String> {
    carry(&workspace, &branch, &message, &allowed.unwrap_or_default())
}

/// Takes the branch back: the session it was for wasn't made.
#[tauri::command(async)]
pub fn cloud_repo_uncarry(workspace: String, branch: String) -> Result<(), String> {
    own_branch(&branch)?;
    let root = repo_root(Path::new(&workspace));
    let remote = remote_of(&root).ok_or("The folder has no remote repository.")?;
    push(&root, &remote.name, &format!(":refs/heads/{branch}"))
}

// --- bringing a session to this PC ------------------------------------------------------------------

/// A session's branch, on this PC.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Arrived {
    /// Its name here: the same one, unless another branch has it.
    pub(super) branch: String,
    /// What to make it from (`origin/nyxs/…`).
    pub(super) base: String,
}

fn same_place(a: &str, b: &str) -> bool {
    let key = |u: &str| {
        let url = https_url(u)?.to_lowercase();
        Some(url.strip_suffix(".git").unwrap_or(&url).to_string())
    };
    key(a).is_some() && key(a) == key(b)
}

/// The remote here that is the repository `url`.
fn remote_at(root: &Path, url: &str) -> Option<String> {
    let names = run(root, &["remote"]).ok()?;
    names
        .lines()
        .find(|n| run(root, &["remote", "get-url", n]).is_ok_and(|u| same_place(&u, url)))
        .map(String::from)
}

fn valid_branch(root: &Path, branch: &str) -> Result<(), String> {
    run(root, &["check-ref-format", "--branch", branch])
        .map(|_| ())
        .map_err(|_| format!("\"{branch}\" isn't a valid branch name."))
}

pub(super) fn bring(
    workspace: &str,
    url: &str,
    branch: &str,
    sha: &str,
) -> Result<Arrived, String> {
    let root = repo_root(Path::new(workspace));
    valid_branch(&root, branch)?;
    let remote =
        remote_at(&root, url).ok_or_else(|| format!("The folder isn't a clone of {url}."))?;
    let base = format!("{remote}/{branch}");
    let there = format!("refs/remotes/{base}");
    let what = format!("+refs/heads/{branch}:{there}");
    let args = [
        "fetch",
        "--no-tags",
        "--no-recurse-submodules",
        "--no-write-fetch-head",
        &remote,
        &what,
    ];
    within(command(&root, &args), PUSH_LIMIT)?;
    // What the session was when it was handed over, not what somebody pushed after.
    if commit_of(&root, &there).as_deref() != Some(sha) {
        return Err(format!(
            "The branch {branch} changed on the way: expected {sha}."
        ));
    }
    let free = |name: &str| {
        let tip = commit_of(&root, &format!("refs/heads/{name}"));
        tip.is_none() || tip.as_deref() == Some(sha)
    };
    let branch = std::iter::once(branch.to_string())
        .chain((2..100).map(|n| format!("{branch}-{n}")))
        .find(|name| free(name))
        .ok_or("There is no free name for the branch.")?;
    Ok(Arrived { branch, base })
}

/// Fetches the branch a session of the cloud was handed over in, at `sha`. The user's branch, index
/// and files stay as they are.
#[tauri::command(async)]
pub fn cloud_repo_bring(
    workspace: String,
    url: String,
    branch: String,
    sha: String,
) -> Result<Arrived, String> {
    bring(&workspace, &url, &branch, &sha)
}

/// Deletes the branch made for a session that didn't come after all, if nobody worked on it.
#[tauri::command(async)]
pub fn cloud_repo_unbring(workspace: String, branch: String, sha: String) -> Result<(), String> {
    let root = repo_root(Path::new(&workspace));
    valid_branch(&root, &branch)?;
    let name = format!("refs/heads/{branch}");
    run(&root, &["update-ref", "-d", &name, &sha]).map(|_| ())
}

pub(super) fn clone_into(url: &str, parent: &Path) -> Result<String, String> {
    let url = https_url(url).ok_or("Not the address of a repository.")?;
    let last = url.rsplit('/').next().unwrap_or_default();
    let name: String = last
        .strip_suffix(".git")
        .unwrap_or(last)
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .collect();
    let name = name.trim_matches('.');
    if name.is_empty() {
        return Err(format!("Not the address of a repository: {url}"));
    }
    for n in 1..100 {
        let dir = parent.join(if n == 1 {
            name.to_string()
        } else {
            format!("{name}-{n}")
        });
        if dir.exists() {
            if dir.join(".git").exists() && remote_at(&dir, &url).is_some() {
                return Ok(dir.to_string_lossy().into_owned());
            }
            continue;
        }
        let path = dir.to_string_lossy().into_owned();
        // A clone that is cut leaves nothing: git removes what it made.
        within(command(parent, &["clone", "--", &url, &path]), CLONE_LIMIT)?;
        return Ok(path);
    }
    Err(format!(
        "There is no free folder for {name} in {}.",
        parent.display()
    ))
}

/// Clones a repository inside `parent` with the user's own sign-in, or finds the clone that is there.
#[tauri::command(async)]
pub fn cloud_repo_clone(url: String, parent: String) -> Result<String, String> {
    clone_into(&url, Path::new(&parent))
}

/// Whether the remote still has the branch: this PC only knows what there was at the last fetch, and
/// a merged branch is often deleted there. Without an answer, it is taken for granted.
#[tauri::command(async)]
pub fn cloud_repo_has_branch(workspace: String, branch: String) -> bool {
    let root = repo_root(Path::new(&workspace));
    let Some(remote) = remote_of(&root) else {
        return true;
    };
    let name = format!("refs/heads/{branch}");
    let mut cmd = command(
        &root,
        &["ls-remote", "--exit-code", "--heads", &remote.name, &name],
    );
    cmd.stdout(Stdio::null()).stderr(Stdio::null());
    !matches!(cmd.status().map(|s| s.code()), Ok(Some(2)))
}
