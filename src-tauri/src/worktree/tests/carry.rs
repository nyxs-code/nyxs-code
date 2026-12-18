//! Taking local changes to the cloud: everything goes and nothing of the user's moves.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::super::carry::{bring, carry, https_url, start_of, unsent_secrets};
use super::super::git::{git, git_raw};

const WIP: &str = "nyxs/wip-login-1a2b3c4d";

/// A repository with a remote that can be pushed to, and what both leave behind.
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

fn commit(repo: &Path, message: &str) {
    git(repo, &["commit", "-q", "-m", message]).unwrap();
}

fn setup(repo: &Path) {
    for (key, value) in [
        ("user.email", "t@t.dev"),
        ("user.name", "Test"),
        ("commit.gpgsign", "false"),
        ("core.autocrlf", "false"),
        ("protocol.file.allow", "always"),
    ] {
        git(repo, &["config", key, value]).unwrap();
    }
}

impl World {
    fn new(name: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("nyxs-carry-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (repo, bare) = (dir.join("repo"), dir.join("bare.git"));
        for d in [&repo, &bare] {
            fs::create_dir_all(d).unwrap();
        }
        git(&bare, &["init", "-q", "--bare", "-b", "main"]).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]).unwrap();
        setup(&repo);
        let w = Self { dir, repo, bare };
        for file in ["a.txt", "b.txt", "gone.txt"] {
            w.write(file, "one\n");
        }
        w.write(".gitignore", "node_modules/\n.env\n");
        w.git(&["add", "-A"]);
        commit(&w.repo, "init");
        // Its address is GitHub's, and what is pushed goes to the folder beside it.
        w.git(&["remote", "add", "origin", "git@github.com:acme/app.git"]);
        let bare = w.bare.to_string_lossy().into_owned();
        w.git(&["config", "remote.origin.pushurl", &bare]);
        w.git(&["push", "-q", "-u", "origin", "main"]);
        w
    }
    fn git(&self, args: &[&str]) -> String {
        git(&self.repo, args).unwrap()
    }
    fn write(&self, file: &str, text: &str) {
        let path = self.repo.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    fn path(&self) -> String {
        self.repo.to_string_lossy().into_owned()
    }
    fn unsent(&self) -> usize {
        start_of(&self.path()).unwrap().unwrap().unsent
    }
    fn carry(&self) -> Result<(), String> {
        self.carry_with(&[])
    }
    fn carry_with(&self, allowed: &[&str]) -> Result<(), String> {
        let allowed: Vec<String> = allowed.iter().map(|p| p.to_string()).collect();
        carry(&self.path(), WIP, "Changes for the cloud", &allowed)
    }
    /// Whether the remote has the text, in any commit of any branch or on its own.
    fn leaked(&self, text: &str) -> bool {
        git_raw(
            &self.bare,
            &[
                "cat-file",
                "--batch-all-objects",
                "--batch-check=%(objectname)",
            ],
        )
        .unwrap()
        .lines()
        .any(|o| {
            git(&self.bare, &["cat-file", "-t", o]).unwrap() == "blob"
                && git_raw(&self.bare, &["cat-file", "blob", o])
                    .unwrap()
                    .contains(text)
        })
    }
    /// A file as the carried branch has it.
    fn carried(&self, file: &str) -> Option<String> {
        git_raw(&self.bare, &["show", &format!("{WIP}:{file}")]).ok()
    }
    /// Everything of the user's that has to stay as it was.
    fn own(&self) -> Vec<String> {
        let index = fs::read(self.repo.join(".git/index")).unwrap_or_default();
        let mut out: Vec<String> = [
            vec!["symbolic-ref", "-q", "HEAD"],
            vec!["for-each-ref", "refs/heads", "refs/tags", "refs/stash"],
            vec!["diff", "--no-ext-diff"],
            vec!["diff", "--cached", "--no-ext-diff"],
            vec!["ls-files", "--others", "--exclude-standard"],
            vec!["ls-files", "--stage"],
            vec!["reflog"],
        ]
        .iter()
        .map(|args| git_raw(&self.repo, args).unwrap_or_else(|e| format!("error: {e}")))
        .collect();
        out.push(format!("{index:?}"));
        out
    }
}

#[test]
fn takes_it_all_and_moves_nothing() {
    let w = World::new("all");
    assert_eq!(w.unsent(), 0);
    // One commit that isn't pushed, one file half staged, one new, one deleted, one staged and new,
    // and what git ignores.
    w.write("pushed-not.txt", "committed\n");
    w.git(&["add", "pushed-not.txt"]);
    commit(&w.repo, "local");
    w.write("a.txt", "staged\n");
    w.git(&["add", "a.txt"]);
    w.write("a.txt", "staged\nand more\n");
    w.write("sub/new ñ.txt", "new\n");
    w.write("added.txt", "added\n");
    w.git(&["add", "added.txt"]);
    fs::remove_file(w.repo.join("gone.txt")).unwrap();
    w.write("node_modules/x/index.js", "x\n");
    w.write(".env", "KEY=secret\n");
    // Their hooks aren't for this.
    for hook in [
        "pre-commit",
        "pre-push",
        "post-commit",
        "prepare-commit-msg",
    ] {
        w.write(
            &format!(".git/hooks/{hook}"),
            "#!/bin/sh\ntouch hooked\nexit 1\n",
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let path = w.repo.join(".git/hooks").join(hook);
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    assert_eq!(w.unsent(), 5);

    let before = w.own();
    w.carry().unwrap();
    assert_eq!(w.own(), before);
    assert!(!w.repo.join("hooked").exists());

    assert_eq!(w.carried("a.txt").as_deref(), Some("staged\nand more\n"));
    assert_eq!(w.carried("sub/new ñ.txt").as_deref(), Some("new\n"));
    assert_eq!(w.carried("added.txt").as_deref(), Some("added\n"));
    assert_eq!(w.carried("pushed-not.txt").as_deref(), Some("committed\n"));
    assert_eq!(w.carried("b.txt").as_deref(), Some("one\n"));
    for file in ["gone.txt", "node_modules/x/index.js", ".env", "hooked"] {
        assert_eq!(w.carried(file), None, "{file}");
    }
    // On top of the user's own commit, and main is where it was.
    let parent = git(&w.bare, &["rev-parse", &format!("{WIP}^")]).unwrap();
    assert_eq!(parent, w.git(&["rev-parse", "HEAD"]));
    let main = git(&w.bare, &["rev-parse", "main"]).unwrap();
    assert_eq!(main, w.git(&["rev-parse", "HEAD~1"]));
}

#[test]
fn new_files_with_keys_stay_here() {
    let w = World::new("secrets");
    w.write("tracked.pem", "one\n");
    w.git(&["add", "-A"]);
    commit(&w.repo, "followed already");
    w.git(&["push", "-q"]);
    w.write("tracked.pem", "two\n");
    w.write(".env.local", "KEY=secret\n");
    w.write("deploy/id_rsa", "secret\n");
    w.write(".env.example", "KEY=\n");
    let start = start_of(&w.path()).unwrap().unwrap();
    assert_eq!((start.unsent, start.secrets), (1, 3));
    let before = w.own();
    w.carry().unwrap();
    assert_eq!(w.own(), before);
    assert_eq!(w.carried("tracked.pem").as_deref(), Some("one\n"));
    assert_eq!(w.carried(".env.example").as_deref(), Some("KEY=\n"));
    for file in [".env.local", "deploy/id_rsa"] {
        assert_eq!(w.carried(file), None, "{file}");
        assert!(w.repo.join(file).exists(), "{file}");
    }
}

#[test]
fn staged_files_with_keys_stay_here_too() {
    let w = World::new("staged-secrets");
    w.write("config/prod.pem", "staged-key\n");
    w.git(&["add", "config/prod.pem"]);
    // Changed after it was staged, only marked to be, and one that git ignores.
    w.write("config/prod.pem", "staged-key\nsecond-key\n");
    w.write("id_rsa", "marked-key\n");
    w.git(&["add", "-N", "id_rsa"]);
    w.write(".env", "KEY=ignored-key\n");
    w.git(&["add", "-f", ".env"]);
    // Moved to a name of those.
    w.git(&["mv", "gone.txt", "gone.pem"]);
    w.write("added.txt", "added\n");
    w.git(&["add", "added.txt"]);
    let start = start_of(&w.path()).unwrap().unwrap();
    // added.txt, and gone.txt, which is gone.
    assert_eq!((start.unsent, start.secrets), (2, 4));
    assert_eq!(unsent_secrets(&w.path()).unwrap(), Vec::<String>::new());
    let before = w.own();
    w.carry().unwrap();
    assert_eq!(w.own(), before);
    assert_eq!(w.carried("added.txt").as_deref(), Some("added\n"));
    for file in ["config/prod.pem", "id_rsa", ".env", "gone.pem"] {
        assert_eq!(w.carried(file), None, "{file}");
    }
    for key in ["staged-key", "second-key", "marked-key", "ignored-key"] {
        assert!(!w.leaked(key), "{key}");
    }
}

#[test]
fn with_no_commits_staged_keys_stay_too() {
    let w = World::new("unborn-secrets");
    w.git(&["checkout", "-q", "--orphan", "fresh"]);
    w.write("prod.pem", "the-key\n");
    w.git(&["add", "prod.pem"]);
    assert_eq!(start_of(&w.path()).unwrap().unwrap().secrets, 1);
    w.carry().unwrap();
    assert_eq!(w.carried("prod.pem"), None);
    assert_eq!(w.carried("a.txt").as_deref(), Some("one\n"));
    assert!(!w.leaked("the-key"));
}

#[test]
fn commits_with_keys_go_only_if_the_user_saw_them() {
    let w = World::new("committed-secrets");
    // With whatever the user has set for their own `git log`.
    w.git(&["config", "log.showSignature", "true"]);
    w.git(&["config", "color.ui", "always"]);
    w.write("config/prod.pem", "first-key\n");
    w.git(&["add", "-A"]);
    commit(&w.repo, "with a key");
    // Added in one commit and deleted in the next: it goes up all the same.
    w.write("id_ed25519", "second-key\n");
    w.git(&["add", "-A"]);
    commit(&w.repo, "another");
    w.git(&["rm", "-q", "id_ed25519"]);
    commit(&w.repo, "without it");
    let found = ["config/prod.pem", "id_ed25519"];
    assert_eq!(unsent_secrets(&w.path()).unwrap(), found);
    let before = w.own();
    for allowed in [&[][..], &found[..1]] {
        let why = w.carry_with(allowed).unwrap_err();
        assert!(why.contains("id_ed25519"), "{why}");
    }
    assert_eq!(w.own(), before);
    assert!(git(&w.bare, &["rev-parse", "--verify", WIP]).is_err());
    assert!(!w.leaked("first-key") && !w.leaked("second-key"));
    w.carry_with(&found).unwrap();
    assert_eq!(w.own(), before);
    assert_eq!(w.carried("config/prod.pem").as_deref(), Some("first-key\n"));
    assert!(w.leaked("first-key") && w.leaked("second-key"));
}

#[test]
fn keys_written_in_a_file_that_was_there_stay_here() {
    let w = World::new("pushed-secrets");
    for file in [".env.staged", "shared.pem", "old.pem", "moved.key"] {
        w.write(file, "PUBLIC=example\n");
    }
    w.git(&["add", "-f", "-A"]);
    commit(&w.repo, "examples");
    w.git(&["push", "-q"]);
    assert_eq!(start_of(&w.path()).unwrap().unwrap().secrets, 0);
    w.write(".env.staged", "PUBLIC=staged-key\n");
    w.git(&["add", ".env.staged"]);
    w.write("shared.pem", "unstaged-key\n");
    // Deleting one says nothing of it.
    fs::remove_file(w.repo.join("old.pem")).unwrap();
    w.write("a.txt", "mine\n");
    let start = start_of(&w.path()).unwrap().unwrap();
    assert_eq!((start.unsent, start.secrets), (2, 2));
    assert_eq!(unsent_secrets(&w.path()).unwrap(), Vec::<String>::new());
    let before = w.own();
    w.carry().unwrap();
    assert_eq!(w.own(), before);
    // The version that was there goes on.
    for file in [".env.staged", "shared.pem", "moved.key"] {
        assert_eq!(
            w.carried(file).as_deref(),
            Some("PUBLIC=example\n"),
            "{file}"
        );
    }
    assert_eq!(w.carried("old.pem"), None);
    assert_eq!(w.carried("a.txt").as_deref(), Some("mine\n"));
    assert!(!w.leaked("staged-key") && !w.leaked("unstaged-key"));
}

#[test]
fn commits_that_write_keys_in_a_file_that_was_there_are_asked_about_too() {
    let w = World::new("changed-secrets");
    w.write(".env.shared", "KEY=example\n");
    w.git(&["add", "-A"]);
    commit(&w.repo, "example");
    w.git(&["push", "-q"]);
    w.write(".env.shared", "KEY=real-key\n");
    w.git(&["commit", "-q", "-am", "real"]);
    w.write(".env.shared", "KEY=example\n");
    w.git(&["commit", "-q", "-am", "undone"]);
    assert_eq!(unsent_secrets(&w.path()).unwrap(), [".env.shared"]);
    w.write("a.txt", "mine\n");
    assert!(w.carry().unwrap_err().contains(".env.shared"));
    assert!(!w.leaked("real-key"));

    // Changed again without a commit: the commits still count, and only they go.
    w.write(".env.shared", "KEY=newer-key\n");
    w.git(&["checkout", "-q", "a.txt"]);
    w.git(&["reset", "-q", "--soft", "HEAD~1"]);
    let start = start_of(&w.path()).unwrap().unwrap();
    assert_eq!((start.unsent, start.secrets), (1, 1));
    w.carry_with(&[".env.shared"]).unwrap();
    assert_eq!(w.carried(".env.shared").as_deref(), Some("KEY=real-key\n"));
    assert!(w.leaked("real-key") && !w.leaked("newer-key"));
}

#[test]
fn keys_written_while_merging_are_asked_about_too() {
    let w = World::new("merged-secrets");
    w.write(".env.shared", "KEY=example\n");
    w.git(&["add", "-A"]);
    commit(&w.repo, "example");
    w.git(&["push", "-q"]);
    w.git(&["checkout", "-q", "-b", "other"]);
    w.write("b.txt", "theirs\n");
    w.git(&["commit", "-q", "-am", "theirs"]);
    w.git(&["checkout", "-q", "main"]);
    w.write("a.txt", "ours\n");
    w.git(&["commit", "-q", "-am", "ours"]);
    w.git(&["merge", "-q", "--no-ff", "--no-commit", "other"]);
    w.write(".env.shared", "KEY=merge-key\n");
    w.git(&["add", "-A"]);
    commit(&w.repo, "merge");
    assert_eq!(unsent_secrets(&w.path()).unwrap(), [".env.shared"]);
    assert!(w.carry().is_err());
    assert!(!w.leaked("merge-key"));
}

#[test]
fn only_commits_that_arent_pushed_go_as_they_are() {
    let w = World::new("commits");
    w.git(&["checkout", "-q", "-b", "feature"]);
    w.write("a.txt", "two\n");
    w.git(&["commit", "-q", "-am", "two"]);
    let start = start_of(&w.path()).unwrap().unwrap();
    assert_eq!((start.branch, start.unsent), (None, 1));
    let before = w.own();
    w.carry().unwrap();
    assert_eq!(w.own(), before);
    assert_eq!(
        git(&w.bare, &["rev-parse", WIP]).unwrap(),
        w.git(&["rev-parse", "HEAD"])
    );
}

/// Git looks inside a file changed in the second its index was written only by the index's own date,
/// which a copy of it loses on Linux.
#[test]
fn a_change_as_old_as_the_index_goes_too() {
    let w = World::new("racy");
    w.git(&["config", "core.trustctime", "false"]);
    let then = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
    let date = |file: &str| {
        let file = fs::File::options().write(true).open(w.repo.join(file));
        file.unwrap().set_modified(then).unwrap();
    };
    date("a.txt");
    w.git(&["update-index", "--refresh"]);
    date(".git/index");
    // The same size and date as what the index has.
    w.write("a.txt", "two\n");
    date("a.txt");
    w.carry().unwrap();
    assert_eq!(w.carried("a.txt").as_deref(), Some("two\n"));
}

#[test]
fn what_others_pushed_doesnt_count() {
    let w = World::new("behind");
    w.write("theirs.txt", "x\n");
    w.git(&["add", "-A"]);
    commit(&w.repo, "theirs");
    w.git(&["push", "-q"]);
    w.git(&["reset", "-q", "--hard", "HEAD~1"]);
    assert_eq!(w.unsent(), 0);
    w.write("a.txt", "mine\n");
    assert_eq!(w.unsent(), 1);
}

#[test]
fn submodules_and_other_repositories_stay_where_they_are() {
    let w = World::new("submodule");
    let lib = w.dir.join("lib");
    fs::create_dir_all(&lib).unwrap();
    git(&lib, &["init", "-q", "-b", "main"]).unwrap();
    setup(&lib);
    fs::write(lib.join("lib.txt"), "1\n").unwrap();
    git(&lib, &["add", "-A"]).unwrap();
    commit(&lib, "lib");
    let from = lib.to_string_lossy().into_owned();
    w.git(&[
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "--quiet",
        "add",
        &from,
        "vendor/lib",
    ]);
    commit(&w.repo, "submodule");
    w.git(&["push", "-q"]);
    let pinned = w.git(&["rev-parse", "HEAD:vendor/lib"]);

    // A new commit inside it, that only this PC has, and a change without a commit.
    let inside = w.repo.join("vendor/lib");
    setup(&inside);
    fs::write(inside.join("lib.txt"), "2\n").unwrap();
    git(&inside, &["commit", "-q", "-am", "two"]).unwrap();
    fs::write(inside.join("lib.txt"), "3\n").unwrap();
    // A clone somebody left in the folder.
    let clone = w.repo.join("other");
    fs::create_dir_all(&clone).unwrap();
    git(&clone, &["init", "-q"]).unwrap();
    setup(&clone);
    fs::write(clone.join("x.txt"), "x\n").unwrap();
    git(&clone, &["add", "-A"]).unwrap();
    commit(&clone, "x");
    assert_eq!(w.unsent(), 0);
    w.write("a.txt", "mine\n");
    assert_eq!(w.unsent(), 1);

    let before = w.own();
    w.carry().unwrap();
    assert_eq!(w.own(), before);
    let carried = git(&w.bare, &["rev-parse", &format!("{WIP}:vendor/lib")]).unwrap();
    assert_eq!(carried, pinned);
    assert_eq!(w.carried("a.txt").as_deref(), Some("mine\n"));
    assert!(git(&w.bare, &["rev-parse", "--verify", &format!("{WIP}:other")]).is_err());
}

#[test]
fn without_permission_it_says_so_and_leaves_no_trace() {
    let w = World::new("denied");
    fs::write(
        w.bare.join("hooks/pre-receive"),
        "#!/bin/sh\necho 'Permission to acme/app.git denied' >&2\nexit 1\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let hook = w.bare.join("hooks/pre-receive");
        fs::set_permissions(hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    w.write("a.txt", "mine\n");
    let before = w.own();
    let why = w.carry().unwrap_err();
    assert!(why.contains("Permission to acme/app.git denied"), "{why}");
    assert_eq!(w.own(), before);
    assert!(git(&w.bare, &["rev-parse", "--verify", WIP]).is_err());
}

#[test]
fn from_a_subfolder_another_worktree_or_no_branch() {
    let w = World::new("places");
    w.write("sub/x.txt", "x\n");
    w.git(&["add", "-A"]);
    commit(&w.repo, "sub");
    w.git(&["push", "-q"]);
    let tree = w.dir.join("tree");
    let place = tree.to_string_lossy().into_owned();
    w.git(&["worktree", "add", "-q", "--detach", &place]);
    fs::write(tree.join("a.txt"), "from the worktree\n").unwrap();
    let sub = tree.join("sub").to_string_lossy().into_owned();
    let start = start_of(&sub).unwrap().unwrap();
    assert_eq!((start.branch, start.unsent), (None, 1));
    let before = w.own();
    carry(&sub, WIP, "x", &[]).unwrap();
    assert_eq!(w.own(), before);
    assert_eq!(w.carried("a.txt").as_deref(), Some("from the worktree\n"));
}

#[test]
fn in_the_middle_of_a_merge_the_files_go_as_they_are() {
    let w = World::new("merge");
    w.git(&["checkout", "-q", "-b", "other"]);
    w.write("a.txt", "theirs\n");
    w.git(&["commit", "-q", "-am", "theirs"]);
    w.git(&["checkout", "-q", "main"]);
    w.write("a.txt", "ours\n");
    w.git(&["commit", "-q", "-am", "ours"]);
    assert!(git(&w.repo, &["merge", "other"]).is_err());
    let before = w.own();
    w.carry().unwrap();
    assert_eq!(w.own(), before);
    assert!(w.carried("a.txt").unwrap().contains("<<<<<<<"));
    assert!(w.repo.join(".git/MERGE_HEAD").exists());
}

#[test]
fn a_repository_without_commits() {
    let w = World::new("unborn");
    w.git(&["checkout", "-q", "--orphan", "fresh"]);
    w.git(&["rm", "-rq", "--cached", "."]);
    let before = w.own();
    w.carry().unwrap();
    assert_eq!(w.own(), before);
    assert_eq!(w.carried("a.txt").as_deref(), Some("one\n"));
}

#[test]
fn only_where_there_is_a_remote_to_start_from() {
    let w = World::new("remote");
    let start = start_of(&w.path()).unwrap().unwrap();
    assert_eq!(start.url, "https://github.com/acme/app.git");
    assert_eq!(start.branch.as_deref(), Some("main"));
    w.git(&["remote", "remove", "origin"]);
    assert_eq!(start_of(&w.path()), Ok(None));
    assert_eq!(start_of(&w.dir.to_string_lossy()), Ok(None));
    assert_eq!(start_of("ssh://casa/home/me/app"), Ok(None));
}

#[test]
fn brings_a_session_and_moves_nothing() {
    const URL: &str = "https://github.com/acme/app";
    let w = World::new("bring");
    w.write("a.txt", "in the cloud\n");
    w.carry().unwrap();
    let sha = git(&w.bare, &["rev-parse", WIP]).unwrap();
    // Read from the folder beside it too.
    let bare = w.bare.to_string_lossy().into_owned();
    w.git(&[
        "config",
        &format!("url.{bare}.insteadOf"),
        "git@github.com:acme/app.git",
    ]);
    // git answers with the place it reads from: as the user's own shortcuts would.
    assert!(bring(&w.path(), URL, WIP, &sha).is_err());
    w.git(&["config", "--unset", &format!("url.{bare}.insteadOf")]);
    w.git(&["config", "core.sshCommand", &ssh_to(&w)]);
    w.write("a.txt", "mine\n");
    let before = w.own();
    let got = bring(&w.path(), URL, WIP, &sha).unwrap();
    assert_eq!(
        (got.branch.as_str(), got.base.as_str()),
        (WIP, &*format!("origin/{WIP}"))
    );
    assert_eq!(w.own(), before);
    // A branch of that name with other work keeps it.
    w.git(&["branch", WIP, "HEAD"]);
    assert_eq!(
        bring(&w.path(), URL, WIP, &sha).unwrap().branch,
        format!("{WIP}-2")
    );
    // Not what was handed over, another repository, or no such branch.
    let main = w.git(&["rev-parse", "HEAD"]);
    assert!(bring(&w.path(), URL, WIP, &main)
        .unwrap_err()
        .contains("changed"));
    let other = bring(&w.path(), "https://github.com/acme/other", WIP, &sha);
    assert!(other.unwrap_err().contains("isn't a clone"));
    assert!(bring(&w.path(), URL, "nyxs/none", &sha).is_err());
    assert!(bring(&w.path(), URL, "--upload-pack=x", &sha).is_err());
}

/// An `ssh` that goes to the repository beside this one, whatever machine it is asked for.
fn ssh_to(w: &World) -> String {
    let script = w.dir.join("ssh.sh");
    let bare = w.bare.to_string_lossy().replace('\\', "/");
    fs::write(
        &script,
        format!("#!/bin/sh\nexec git-upload-pack '{bare}'\n"),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    }
    format!("sh '{}'", script.to_string_lossy().replace('\\', "/"))
}

#[test]
fn refuses_to_push_any_other_branch() {
    let w = World::new("names");
    for branch in [
        "main",
        "nyxs/wip-",
        "nyxs/wip-a:main",
        "nyxs/wip-../x",
        "--force",
        "nyxs/wip-A b",
    ] {
        assert!(carry(&w.path(), branch, "x", &[]).is_err(), "{branch}");
    }
}

#[test]
fn addresses_the_cloud_can_reach() {
    for (from, to) in [
        ("git@github.com:a/b.git", "https://github.com/a/b.git"),
        ("ssh://git@github.com/a/b", "https://github.com/a/b"),
        (
            "ssh://git@ssh.github.com:443/a/b.git",
            "https://github.com/a/b.git",
        ),
        (
            "ssh://git@gitlab.acme.com:2222/x/y/z.git",
            "https://gitlab.acme.com/x/y/z.git",
        ),
        (
            "https://user:token@github.com/a/b.git",
            "https://github.com/a/b.git",
        ),
        (
            "https://git.acme.com:8443/a/b/",
            "https://git.acme.com:8443/a/b",
        ),
    ] {
        assert_eq!(https_url(from).as_deref(), Some(to), "{from}");
    }
    for none in [
        "C:/code/app",
        "C:\\code\\app",
        "/srv/git/app.git",
        "../app",
        "file:///srv/app.git",
        "http://github.com/a/b",
        "git://github.com/a/b",
        "https://localhost/a/b",
        "git@192.168.1.4:a/b.git",
        "git@nas:a/b.git",
        "https://github.com/",
        "",
    ] {
        assert_eq!(https_url(none), None, "{none}");
    }
}
