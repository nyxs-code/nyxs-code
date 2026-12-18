//! A session that starts in a folder takes what isn't committed there.

use std::fs;
use std::path::Path;

use super::super::git::{git, git_raw};
use super::super::pool::pooled_worktrees;
use super::super::seed::seed;
use super::super::session::{session_worktree_create, session_worktree_remove};
use super::{commit_all, tmp_location, tmp_repo};

fn state(repo: &Path) -> (Vec<u8>, String, String) {
    let run = |args: &[&str]| git_raw(repo, args).unwrap();
    (
        fs::read(repo.join(".git/index")).unwrap(),
        run(&["--no-optional-locks", "status", "--porcelain", "-uall"]),
        run(&["for-each-ref", "refs/heads", "refs/stash"]),
    )
}

#[test]
fn takes_what_is_not_committed_and_leaves_the_folder_alone() {
    let repo = tmp_repo("folder-seed");
    git(&repo, &["config", "core.autocrlf", "false"]).unwrap();
    let dir = tmp_location("folder-seed");
    let location = Some(dir.to_string_lossy().to_string());
    let ws = repo.to_string_lossy().to_string();
    let make = |id: &str| {
        let branch = format!("nyxs/{id}");
        session_worktree_create(
            ws.clone(),
            format!("session-{id}"),
            branch,
            location.clone(),
            None,
        )
        .unwrap()
    };
    for file in ["staged.txt", "gone.txt", "same.txt"] {
        fs::write(repo.join(file), "1\n").unwrap();
    }
    fs::write(repo.join("known.pem"), "example\n").unwrap();
    fs::write(repo.join(".gitignore"), "ignored.txt\n").unwrap();
    commit_all(&repo, "more");

    // Nothing to take.
    assert_eq!(seed(&repo, Path::new(&make("clean")), "clean"), Ok(0));

    fs::write(repo.join("a.txt"), b"caf\xe9\n").unwrap();
    fs::write(repo.join("staged.txt"), "2\n").unwrap();
    fs::write(repo.join("prod.key"), "KEY\n").unwrap();
    fs::write(repo.join("known.pem"), "REAL\n").unwrap();
    git(&repo, &["add", "staged.txt", "prod.key"]).unwrap();
    fs::remove_file(repo.join("gone.txt")).unwrap();
    fs::create_dir_all(repo.join("new")).unwrap();
    fs::write(repo.join("new/ñ file.txt"), "new\n").unwrap();
    fs::write(repo.join(".env"), "KEY=1\n").unwrap();
    fs::write(repo.join("ignored.txt"), "no\n").unwrap();

    let path = make("s1");
    let before = state(&repo);
    let wt = Path::new(&path);
    // A copy that was cut halfway starts over.
    fs::write(wt.join("half.txt"), "x").unwrap();
    fs::write(wt.join("same.txt"), "x").unwrap();
    assert_eq!(seed(&repo, wt, "s1"), Ok(7));
    assert_eq!(state(&repo), before, "the folder is as it was");
    assert_eq!(fs::read(wt.join("a.txt")).unwrap(), b"caf\xe9\n");
    let read = |file: &str| fs::read_to_string(wt.join(file)).unwrap().replace('\r', "");
    assert_eq!(read("staged.txt"), "2\n");
    assert_eq!(read("new/ñ file.txt"), "new\n");
    assert_eq!(read(".env"), "KEY=1\n");
    assert_eq!(read("prod.key"), "KEY\n");
    assert_eq!(read("known.pem"), "REAL\n");
    assert_eq!(read("same.txt"), "1\n");
    for none in ["gone.txt", "ignored.txt", "half.txt"] {
        assert!(!wt.join(none).exists(), "{none}");
    }
    // They are changes there too, not a commit.
    assert_eq!(
        git(wt, &["rev-parse", "HEAD"]),
        git(&repo, &["rev-parse", "HEAD"])
    );
    assert_eq!(git(wt, &["diff", "--cached", "--name-only"]).unwrap(), "");

    // Asked again, with the session's work in it: it stays.
    fs::write(wt.join("a.txt"), "the agent's\n").unwrap();
    fs::write(wt.join("mine.txt"), "the agent's\n").unwrap();
    assert_eq!(seed(&repo, wt, "s1"), Ok(7));
    assert_eq!(read("a.txt"), "the agent's\n");
    assert!(wt.join("mine.txt").exists());

    // A worktree another session let go is filled again for the next one.
    commit_all(wt, "done");
    session_worktree_remove(ws.clone(), path.clone(), None).unwrap();
    assert_eq!(pooled_worktrees(&repo, location.as_deref()).len(), 1);
    let next = make("s2");
    assert_eq!(seed(&repo, Path::new(&next), "s2"), Ok(7));
    assert!(!Path::new(&next).join("mine.txt").exists());
    assert_eq!(
        fs::read(Path::new(&next).join("a.txt")).unwrap(),
        b"caf\xe9\n"
    );
    let _ = fs::remove_dir_all(&dir);
    let _ = fs::remove_dir_all(&repo);
}
