//! Files with keys that git ignores, in the worktrees of a cloud computer.

use std::fs;
use std::path::{Path, PathBuf};

use super::super::git::git;
use super::super::handoff::hand_off;
use super::super::keys::tests::GUARDED;
use super::super::keys::{ignored_keys, only_in};
use super::super::pool::pooled_worktrees;
use super::super::session::{session_worktree_create, session_worktree_remove};
use super::{commit_all, tmp_location, tmp_repo};

struct World {
    repo: PathBuf,
    ws: String,
    location: Option<String>,
}

impl Drop for World {
    fn drop(&mut self) {
        for dir in [Some(&self.ws), self.location.as_ref()] {
            let _ = fs::remove_dir_all(dir.unwrap());
        }
    }
}

impl World {
    fn new(name: &str) -> Self {
        let repo = tmp_repo(name);
        for (key, value) in [
            ("core.autocrlf", "false"),
            ("user.name", "Test"),
            ("user.email", "t@t.dev"),
        ] {
            git(&repo, &["config", key, value]).unwrap();
        }
        fs::write(
            repo.join(".gitignore"),
            ".env*\nsecret/\nnode_modules/\ndist/\n*.log\n",
        )
        .unwrap();
        commit_all(&repo, "ignore");
        Self {
            ws: repo.to_string_lossy().to_string(),
            location: Some(tmp_location(name).to_string_lossy().to_string()),
            repo,
        }
    }
    fn make(&self, id: &str) -> PathBuf {
        session_worktree_create(
            self.ws.clone(),
            format!("session-{id}"),
            format!("nyxs/{id}"),
            self.location.clone(),
            None,
        )
        .unwrap()
        .into()
    }
    fn remove(&self, wt: &Path) -> Result<(), String> {
        session_worktree_remove(self.ws.clone(), wt.to_string_lossy().into(), None)
    }
    fn pooled(&self) -> usize {
        pooled_worktrees(&self.repo, self.location.as_deref()).len()
    }
}

fn write(root: &Path, file: &str, text: &str) {
    let path = root.join(file);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

#[test]
fn finds_the_ones_git_ignores_and_not_in_the_folders_of_others() {
    let w = World::new("keys-found");
    for file in [
        ".env",
        "packages/ñ app/.env.local",
        "secret/deep/prod.pem",
        // None of these.
        "node_modules/x/cert.pem",
        "dist/server.key",
        "debug.log",
        ".env.example",
        "new.pem",
    ] {
        write(&w.repo, file, "1");
    }
    // Followed, whatever the rules say; and another repository's.
    write(&w.repo, ".env.shared", "1");
    git(&w.repo, &["add", "-f", ".env.shared"]).unwrap();
    write(&w.repo, "other/.env", "1");
    git(&w.repo.join("other"), &["init", "-q"]).unwrap();
    assert_eq!(
        ignored_keys(&w.repo).unwrap(),
        [".env", "packages/ñ app/.env.local", "secret/deep/prod.pem"]
    );
    assert!(only_in(&w.repo, &w.repo).unwrap().is_empty());
}

#[test]
fn bringing_the_session_counts_the_ones_its_folder_does_not_have() {
    let w = World::new("keys-left");
    let bare = w.repo.with_file_name("nyxs-wt-test-keys-left.git");
    let _ = fs::remove_dir_all(&bare);
    fs::create_dir_all(&bare).unwrap();
    git(&bare, &["init", "-q", "--bare"]).unwrap();
    git(
        &w.repo,
        &["remote", "add", "origin", &bare.to_string_lossy()],
    )
    .unwrap();
    let wt = w.make("s1");
    let left = || {
        let out = hand_off(&wt.to_string_lossy(), &w.ws, "nyxs/s1", "WIP", false).unwrap();
        out.left
    };
    write(&w.repo, ".env", "KEY=1");
    write(&wt, ".env", "KEY=1");
    assert_eq!(left(), 0, "the same is in the folder");
    write(&wt, ".env", "KEY=2");
    assert_eq!(left(), 1);
    write(&wt, "secret/prod.pem", "1");
    write(&wt, "node_modules/x/cert.pem", "1");
    assert_eq!(left(), 2);
    write(&wt, "new.pem", "1");
    assert_eq!(left(), 3, "with the ones git doesn't ignore");
    let sent = git(&bare, &["ls-tree", "-r", "--name-only", "nyxs/s1"]).unwrap();
    assert_eq!(sent, ".gitignore\na.txt");
    let _ = fs::remove_dir_all(&bare);
}

#[test]
fn a_worktree_with_the_only_copy_stays_and_no_session_gets_the_keys_of_another() {
    GUARDED.set(true);
    let w = World::new("keys-kept");
    let first = w.make("s1");
    write(&first, ".env", "KEY=1");
    let refused = w.remove(&first).unwrap_err();
    assert!(refused.contains(".env"), "{refused}");
    assert!(first.join(".env").exists());
    assert_eq!(w.pooled(), 0);

    // The folder has the same: it can go, and not to another session.
    write(&w.repo, ".env", "KEY=1");
    w.remove(&first).unwrap();
    assert!(!first.exists());
    assert_eq!(w.pooled(), 0);
    assert!(w.repo.join(".env").exists());

    // One let go before there was this rule is passed over, and stays.
    let second = w.make("s2");
    write(&second, "dist/out.js", "1");
    GUARDED.set(false);
    write(&second, "secret/prod.pem", "KEY");
    w.remove(&second).unwrap();
    assert_eq!(w.pooled(), 1, "on the user's PC nothing changes");
    GUARDED.set(true);
    let third = w.make("s3");
    assert!(!third.join("secret").exists() && !third.join("dist").exists());
    GUARDED.set(false);
    let kept = pooled_worktrees(&w.repo, w.location.as_deref());
    assert!(kept[0].join("secret/prod.pem").exists());

    // Without keys they go on being used again, with what git ignores in them.
    GUARDED.set(true);
    write(&third, "dist/out.js", "1");
    w.remove(&third).unwrap();
    assert_eq!(w.pooled(), 1);
    assert!(w.make("s4").join("dist/out.js").exists());
}

#[test]
fn on_the_users_pc_worktrees_go_as_always() {
    let w = World::new("keys-pc");
    let wt = w.make("s1");
    write(&wt, ".env", "KEY=1");
    w.remove(&wt).unwrap();
    assert!(!wt.exists());
    assert!(w.make("s2").join(".env").exists());
}
