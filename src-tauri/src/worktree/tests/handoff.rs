//! Bringing a cloud session's work to another computer: it all goes but the keys, whatever step is cut.

use std::fs;
use std::path::{Path, PathBuf};

use super::super::git::{git, git_raw};
use super::super::handoff::{commit_to_send, hand_off, take_commit, why, HandedOff, HandoffError};

const BRANCH: &str = "nyxs/login-1a2b3c4d";

/// A clone with the session's branch in it, and the remote it came from.
struct World {
    dir: PathBuf,
    repo: PathBuf,
    bare: PathBuf,
}

impl Drop for World {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn setup(repo: &Path) {
    for (key, value) in [
        ("user.email", "t@t.dev"),
        ("user.name", "Test"),
        ("commit.gpgsign", "false"),
        ("core.autocrlf", "false"),
    ] {
        git(repo, &["config", key, value]).unwrap();
    }
}

impl World {
    fn new(name: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("nyxs-handoff-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (repo, bare) = (dir.join("repo"), dir.join("bare.git"));
        for d in [&repo, &bare] {
            fs::create_dir_all(d).unwrap();
        }
        git(&bare, &["init", "-q", "--bare", "-b", "main"]).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]).unwrap();
        setup(&repo);
        let w = Self { dir, repo, bare };
        w.write("a.txt", "one\n");
        w.write("b.txt", "one\n");
        w.commit("init");
        let bare = w.bare.to_string_lossy().into_owned();
        w.git(&["remote", "add", "origin", &bare]);
        w.git(&["push", "-q", "-u", "origin", "main"]);
        w.git(&["checkout", "-q", "-b", BRANCH]);
        w
    }
    fn git(&self, args: &[&str]) -> String {
        git(&self.repo, args).unwrap()
    }
    fn write(&self, file: &str, text: &str) {
        fs::write(self.repo.join(file), text).unwrap();
    }
    fn commit(&self, message: &str) {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "-m", message]);
    }
    fn go(&self) -> Result<HandedOff, HandoffError> {
        self.allowing(false)
    }
    fn allowing(&self, secrets: bool) -> Result<HandedOff, HandoffError> {
        hand_off(
            &self.repo.to_string_lossy(),
            &self.repo.to_string_lossy(),
            BRANCH,
            "WIP: login",
            secrets,
        )
    }
    /// The commit and a file of the session's branch as the remote has them.
    fn there(&self) -> Option<String> {
        git(&self.bare, &["rev-parse", "--verify", "--quiet", BRANCH]).ok()
    }
    fn sent(&self, file: &str) -> Option<String> {
        git_raw(&self.bare, &["show", &format!("{BRANCH}:{file}")]).ok()
    }
    fn count(&self) -> String {
        git(&self.bare, &["rev-list", "--count", BRANCH]).unwrap()
    }
    fn hook(&self, script: &str) {
        let hook = self.bare.join("hooks").join("pre-receive");
        fs::create_dir_all(hook.parent().unwrap()).unwrap();
        fs::write(&hook, format!("#!/bin/sh\n{script}\n")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
}

#[test]
fn everything_goes_but_the_keys() {
    let w = World::new("all");
    w.write("done.txt", "committed\n");
    w.commit("by the agent");
    w.write("a.txt", "two\n");
    fs::remove_file(w.repo.join("b.txt")).unwrap();
    w.write("new.txt", "new\n");
    w.write(".env", "KEY=1\n");
    // Staged by the agent, with everything else.
    w.git(&["add", "-A"]);
    w.write("new.txt", "newer\n");

    let out = w.go().unwrap();
    assert_eq!((out.branch.as_str(), out.left), (BRANCH, 1));
    assert_eq!(w.there().as_deref(), Some(out.sha.as_str()));
    assert_eq!(w.sent("done.txt").as_deref(), Some("committed\n"));
    assert_eq!(w.sent("a.txt").as_deref(), Some("two\n"));
    assert_eq!(w.sent("new.txt").as_deref(), Some("newer\n"));
    assert_eq!(w.sent("b.txt"), None);
    assert_eq!(w.sent(".env"), None);
    assert!(w.repo.join(".env").exists());
    // The work here goes on from there.
    assert_eq!(w.git(&["rev-parse", BRANCH]), out.sha);
    assert_eq!(w.git(&["status", "--porcelain"]), "?? .env");
    // Again, with nothing new.
    assert_eq!(w.go().unwrap(), out);
}

#[test]
fn keys_in_a_commit_of_the_session_go_only_when_the_user_says_so() {
    let w = World::new("keys");
    // Before the session: the user's own, which the remote doesn't have yet.
    w.write("old.pem", "old\n");
    w.commit("the user's");
    w.git(&["update-ref", &format!("refs/nyxs/start/{BRANCH}"), "HEAD"]);
    w.write("fine.txt", "1\n");
    w.commit("by the agent");
    assert!(w.go().is_ok(), "only the session's commits count");
    fs::create_dir_all(w.repo.join("config")).unwrap();
    w.write("config/prod ñ.key", "KEY\n");
    w.write(".env", "KEY=1\n");
    w.commit("with keys");
    w.git(&["rm", "-q", ".env"]);
    w.git(&["commit", "-q", "-m", "without one"]);
    let before = w.there();
    let refused = w.go().unwrap_err();
    assert_eq!(refused.code, "secrets_committed");
    assert_eq!(refused.files, [".env", "config/prod ñ.key"]);
    assert_eq!(refused.total, 2);
    assert_eq!(w.there(), before, "nothing went up");
    // The agent can take them out of its commits, and then there is nothing to ask.
    let with_keys = w.git(&["rev-parse", "HEAD"]);
    w.git(&["reset", "-q", "--soft", "HEAD~2"]);
    w.git(&["rm", "-q", "--cached", "config/prod ñ.key"]);
    w.write("more.txt", "1\n");
    let clean = w.go().unwrap();
    assert_eq!(
        (clean.left, w.sent("more.txt").as_deref()),
        (1, Some("1\n"))
    );
    assert!(w.sent("config/prod ñ.key").is_none());
    // Or the user takes them along.
    w.git(&["reset", "-q", "--hard", &with_keys]);
    w.git(&["merge", "-q", "-s", "ours", "-m", "m", &clean.sha]);
    assert_eq!(w.go().unwrap_err().code, "secrets_committed");
    let sent = w.allowing(true).unwrap();
    assert_eq!(w.there(), Some(sent.sha));
    assert_eq!(w.sent("config/prod ñ.key").as_deref(), Some("KEY\n"));
    // They are there by now: the next time nobody is asked.
    w.write("a.txt", "3\n");
    assert!(w.go().is_ok());
}

#[test]
fn keys_in_a_file_the_repository_has_already_stay_too() {
    for staged in [false, true] {
        let w = World::new(&format!("known-{staged}"));
        w.git(&["checkout", "-q", "main"]);
        w.write(".env", "KEY=example\n");
        w.write("old.pem", "example\n");
        w.commit("with examples");
        w.git(&["push", "-q", "origin", "main"]);
        w.git(&["checkout", "-q", "-B", BRANCH]);
        w.git(&["update-ref", &format!("refs/nyxs/start/{BRANCH}"), "HEAD"]);
        w.write(".env", "KEY=real\n");
        fs::remove_file(w.repo.join("old.pem")).unwrap();
        w.write("a.txt", "two\n");
        if staged {
            w.git(&["add", "-A"]);
        }
        let out = w.go().unwrap();
        assert_eq!(out.left, 1);
        assert_eq!(w.sent(".env").as_deref(), Some("KEY=example\n"));
        assert_eq!(w.sent("a.txt").as_deref(), Some("two\n"));
        assert_eq!(w.sent("old.pem"), None, "taking one away has no keys in it");
        let here = || fs::read_to_string(w.repo.join(".env")).unwrap();
        assert_eq!(here(), "KEY=real\n");
        assert_eq!(w.go().unwrap(), out);
        // In a commit, it asks; and the answer leaves the disk alone too.
        w.commit("with the real one");
        let refused = w.go().unwrap_err();
        assert_eq!(
            (refused.code, refused.files.as_slice()),
            ("secrets_committed", &[".env".to_string()][..])
        );
        assert_eq!(w.there(), Some(out.sha));
        assert_eq!(w.allowing(true).unwrap().left, 0);
        assert_eq!(w.sent(".env").as_deref(), Some("KEY=real\n"));
        assert_eq!(here(), "KEY=real\n");
    }
}

#[test]
fn keys_that_others_merged_are_not_the_sessions() {
    let w = World::new("others");
    w.git(&["update-ref", &format!("refs/nyxs/start/{BRANCH}"), "HEAD"]);
    w.git(&["checkout", "-q", "main"]);
    w.write("cert.pem", "theirs\n");
    w.commit("theirs");
    w.git(&["push", "-q", "origin", "main"]);
    w.git(&["checkout", "-q", BRANCH]);
    w.write("mine.txt", "1\n");
    w.commit("mine");
    w.git(&["merge", "-q", "-m", "merge", "origin/main"]);
    assert!(w.go().is_ok());
    // Unless it writes them while it merges.
    w.git(&["checkout", "-q", "-b", "aside", "HEAD~1"]);
    w.write("b.txt", "2\n");
    w.commit("aside");
    w.git(&["checkout", "-q", BRANCH]);
    w.git(&["merge", "-q", "--no-ff", "--no-commit", "aside"]);
    w.write("cert.pem", "ours\n");
    w.commit("merge");
    assert_eq!(w.go().unwrap_err().files, ["cert.pem"]);
}

#[test]
fn without_changes_the_branch_goes_as_it_is() {
    let w = World::new("same");
    let out = w.go().unwrap();
    assert_eq!(out.sha, w.git(&["rev-parse", "main"]));
    assert_eq!(w.there(), Some(out.sha));
}

#[test]
fn cut_at_any_step_it_sends_the_same_commit_once() {
    for cut in ["commit", "branch", "push"] {
        let w = World::new(&format!("cut-{cut}"));
        w.write("a.txt", "two\n");
        let root = w.repo.as_path();
        let sha = commit_to_send(root, BRANCH, "WIP: login", false).unwrap();
        if cut != "commit" {
            // The ref moved, and the index that goes with it didn't.
            w.git(&["update-ref", "HEAD", &sha]);
        }
        if cut == "push" {
            take_commit(root, BRANCH, &sha).unwrap();
            // It got there and nobody here heard.
            let bare = w.bare.to_string_lossy().into_owned();
            w.git(&["push", "-q", &bare, &format!("{sha}:refs/heads/{BRANCH}")]);
        }
        // A commit made later would have another hash.
        std::thread::sleep(std::time::Duration::from_millis(1100));
        let out = w.go().unwrap();
        assert_eq!(out.sha, sha, "{cut}");
        assert_eq!(w.there(), Some(sha), "{cut}");
        assert_eq!(w.count(), "2", "{cut}");
        assert_eq!(w.git(&["status", "--porcelain"]), "", "{cut}");
    }
}

#[test]
fn the_agent_in_another_branch_loses_nothing_either() {
    let w = World::new("other");
    w.write("own.txt", "own\n");
    w.commit("in its branch");
    w.git(&["checkout", "-q", "-b", "feature", "main"]);
    w.write("feature.txt", "1\n");
    let feature = w.git(&["rev-parse", "feature"]);
    let first = w.go().unwrap();
    assert_eq!(w.sent("feature.txt").as_deref(), Some("1\n"));
    // What its own branch had is in the history, and the user's branch is where it was.
    w.git(&["merge-base", "--is-ancestor", BRANCH, &first.sha]);
    assert_eq!(w.git(&["rev-parse", "feature"]), feature);
    assert_eq!(w.go().unwrap().sha, first.sha);
    // The handoff didn't go through and the session went on: the next one goes on from that.
    w.write("feature.txt", "2\n");
    let second = w.go().unwrap();
    assert_eq!(w.sent("feature.txt").as_deref(), Some("2\n"));
    w.git(&["merge-base", "--is-ancestor", &first.sha, &second.sha]);
}

#[test]
fn a_push_that_fails_says_why_and_keeps_the_work() {
    // Someone else's commit in the branch.
    let w = World::new("moved");
    let theirs = w.git(&["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "theirs"]);
    w.git(&[
        "push",
        "-q",
        "origin",
        &format!("{theirs}:refs/heads/{BRANCH}"),
    ]);
    w.write("a.txt", "two\n");
    assert_eq!(w.go().unwrap_err().code, "rejected");
    assert_eq!(w.there(), Some(theirs));
    assert_eq!(w.git(&["show", &format!("{BRANCH}:a.txt")]), "two");

    // A rule of the remote, which is lifted later.
    let w = World::new("rule");
    w.write("a.txt", "two\n");
    w.hook("echo 'push declined' >&2; exit 1");
    let failed = w.go().unwrap_err();
    assert_eq!(failed.code, "rejected");
    assert!(failed.detail.contains("push declined"), "{failed:?}");
    assert_eq!(w.there(), None);
    fs::remove_file(w.bare.join("hooks").join("pre-receive")).unwrap();
    let out = w.go().unwrap();
    assert_eq!(w.there(), Some(out.sha));

    // Nobody answers.
    let w = World::new("offline");
    w.write("a.txt", "two\n");
    w.git(&["remote", "set-url", "origin", "http://127.0.0.1:1/app.git"]);
    assert_eq!(w.go().unwrap_err().code, "offline");
    assert_eq!(w.git(&["show", &format!("{BRANCH}:a.txt")]), "two");
}

#[test]
fn tells_apart_why_git_could_not_push() {
    for (code, said) in [
        ("denied", "remote: Permission to acme/app.git denied to bob.\nfatal: unable to access 'https://github.com/acme/app.git/': The requested URL returned error: 403"),
        ("denied", "fatal: could not read Username for 'https://github.com': terminal prompts disabled"),
        ("denied", "remote: Repository not found.\nfatal: repository 'https://github.com/acme/app.git/' not found"),
        ("denied", " ! [remote rejected] x -> x (refusing to allow an OAuth App to create or update workflow `.github/workflows/ci.yml` without `workflow` scope)"),
        ("rejected", " ! [rejected]        x -> x (non-fast-forward)"),
        ("rejected", " ! [remote rejected] x -> x (push declined due to repository rule violations)"),
        ("offline", "fatal: unable to access 'https://github.com/acme/app.git/': Could not resolve host: github.com"),
        ("offline", "git push timed out"),
        ("failed", "fatal: the sky fell"),
    ] {
        assert_eq!(why(said), code, "{said}");
    }
}

#[test]
fn a_branch_is_only_a_branch() {
    let w = World::new("name");
    for bad in ["", "-f", "a..b", "a b", "x:y"] {
        let out = hand_off(&w.repo.to_string_lossy(), "", bad, "m", false);
        assert_eq!(out.unwrap_err().code, "failed", "{bad:?}");
    }
}
