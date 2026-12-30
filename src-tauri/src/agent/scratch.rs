//! Sessions started without a folder: each works in one of its own, `<app data>/scratch/<name>`.
//! Outside `projects/`, since it's where the agent works and not data about a project.

use super::*;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

const PREFIX: &str = "scratch-";

/// `~/.nyxs[/accounts/<uid>]/scratch`. Tests point `NYXS_PROJECTS_ROOT` at a temp folder, and it
/// goes under it then.
fn scratch_root() -> Result<PathBuf, String> {
    match std::env::var("NYXS_PROJECTS_ROOT") {
        Ok(p) if !p.is_empty() => Ok(PathBuf::from(p).join(".scratch")),
        _ => crate::project_paths::account_dir()
            .map(|d| d.join("scratch"))
            .ok_or_else(|| "Couldn't find the home folder".to_string()),
    }
}

/// `scratch-2026-12-19-3fa2b1`: what the app tells such a folder by (`isScratchFolder` in
/// src/lib/scratch.ts).
fn is_scratch_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix(PREFIX) else {
        return false;
    };
    let parts: Vec<&str> = rest.split('-').collect();
    matches!(parts[..], [y, m, d, id] if y.len() == 4 && m.len() == 2 && d.len() == 2 && id.len() == 6
        && [y, m, d].iter().all(|p| p.bytes().all(|b| b.is_ascii_digit()))
        && id.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// Whether a path is in one of these folders, or is one.
pub(crate) fn is_scratch_path(path: &Path) -> bool {
    path.components()
        .any(|c| c.as_os_str().to_str().is_some_and(is_scratch_name))
}

fn new_in(root: &Path) -> Result<PathBuf, String> {
    let fail = |e: std::io::Error| format!("Couldn't create the session's folder: {e}");
    fs::create_dir_all(root).map_err(fail)?;
    let day = chrono::Local::now().format("%Y-%m-%d");
    let seed = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos() as u64);
    for n in 0..100u64 {
        let id = (seed / 100).wrapping_add(n) & 0xff_ffff;
        let dir = root.join(format!("{PREFIX}{day}-{id:06x}"));
        match fs::create_dir(&dir) {
            Ok(()) => return Ok(dir),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(fail(e)),
        }
    }
    Err("Couldn't create the session's folder: every name is taken".to_string())
}

/// The folders there are, sorted: the OS lists them in any order.
fn folders_in(root: &Path) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = fs::read_dir(root)
        .map(|entries| {
            entries
                .flatten()
                .filter(|e| e.file_name().to_str().is_some_and(is_scratch_name))
                .map(|e| e.path())
                .filter(|p| p.is_dir())
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out
}

/// The folder of a new session that starts from scratch.
#[tauri::command(async)]
pub fn nyxs_scratch_new() -> Result<String, String> {
    new_in(&scratch_root()?).map(|p| p.to_string_lossy().into_owned())
}

/// Every one there is, for what looks through all the sessions.
pub(super) fn folders() -> Vec<String> {
    scratch_root()
        .map(|root| folders_in(&root))
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// Left in the data of one whose session went on in a project: what it made here stays.
const KEEP_MARK: &str = ".keep-files";

/// The session that worked in `workspace` moved to a project: its files are never cleaned.
#[tauri::command(async)]
pub fn nyxs_scratch_keep(workspace: String) -> Result<(), String> {
    let name = Path::new(&workspace).file_name().and_then(|n| n.to_str());
    if !name.is_some_and(is_scratch_name) {
        return Err(format!("{workspace} isn't a session's own folder"));
    }
    let data = crate::project_paths::project_data_dir(&workspace)
        .ok_or_else(|| "Couldn't find the home folder".to_string())?;
    fs::create_dir_all(&data)
        .and_then(|()| fs::write(data.join(KEEP_MARK), ""))
        .map_err(|e| format!("Couldn't keep the session's files: {e}"))
}

#[derive(Serialize)]
pub struct ScratchSessions {
    workspace: String,
    sessions: Vec<SessionSummary>,
}

/// The sessions of every folder of these. In one call: each has one session, and a call per folder
/// would be one per session on every listing.
#[tauri::command(async)]
pub fn nyxs_list_scratch_sessions() -> Result<Vec<ScratchSessions>, String> {
    Ok(folders_in(&scratch_root()?)
        .into_iter()
        .filter_map(|dir| {
            let workspace = dir.to_string_lossy().into_owned();
            let sessions = nyxs_list_sessions(workspace.clone()).ok()?;
            (!sessions.is_empty()).then_some(ScratchSessions {
                workspace,
                sessions,
            })
        })
        .collect())
}

fn older_than(path: &Path, age: Duration) -> bool {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .is_some_and(|e| e > age)
}

/// How long an empty folder waits for its session: the message it was made for may not have gone.
const UNUSED_KEEP: Duration = Duration::from_secs(86_400);

/// Tidies the folders nobody can reach any more. One whose sessions the user deleted longer than
/// `keep` ago, past taking it back, goes to the OS trash with what it has (`discard`); an empty one
/// without sessions just goes. One with files and no sign of a delete stays: its session may have
/// been removed for its age, and the files are the user's.
fn clean_in(root: &Path, keep: Duration, discard: impl Fn(&Path) -> bool) {
    for dir in folders_in(root) {
        let workspace = dir.to_string_lossy();
        let Some(data) = crate::project_paths::project_data_dir(&workspace) else {
            continue;
        };
        let has_sessions = fs::read_dir(&data)
            .map(|entries| {
                entries
                    .flatten()
                    .any(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
            })
            .unwrap_or(false);
        if has_sessions {
            continue;
        }
        let marks: Vec<PathBuf> = fs::read_dir(data.join(super::sessions::DELETED_SESSIONS))
            .map(|m| m.flatten().map(|e| e.path()).collect())
            .unwrap_or_default();
        // Its session can still come back, and it works here.
        if marks.iter().any(|m| !older_than(m, keep)) {
            continue;
        }
        if older_than(&dir, UNUSED_KEEP) && fs::remove_dir(&dir).is_ok() {
            continue;
        }
        if data.join(KEEP_MARK).exists() {
            continue;
        }
        if !marks.is_empty() && !discard(&dir) {
            log::info!("scratch: couldn't move {} to the trash", dir.display());
        }
    }
}

pub(super) fn clean(keep: Duration) {
    if let Ok(root) = scratch_root() {
        clean_in(&root, keep, |dir| trash::delete(dir).is_ok());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Root(PathBuf);

    impl Root {
        fn new(tag: &str) -> Self {
            std::env::set_var(
                "NYXS_PROJECTS_ROOT",
                std::env::temp_dir().join("nyxs-test-projects"),
            );
            let dir =
                std::env::temp_dir().join(format!("nyxs-scratch-{tag}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            Root(dir)
        }
    }

    impl Drop for Root {
        fn drop(&mut self) {
            for dir in folders_in(&self.0) {
                if let Some(data) = crate::project_paths::project_data_dir(&dir.to_string_lossy()) {
                    let _ = fs::remove_dir_all(data);
                }
            }
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn each_session_gets_a_folder_of_its_own_with_a_name_the_app_knows() {
        let root = Root::new("new");
        let made: Vec<PathBuf> = (0..5).map(|_| new_in(&root.0).unwrap()).collect();
        let mut names: Vec<_> = made.iter().map(|p| p.file_name().unwrap()).collect();
        assert!(names.iter().all(|n| is_scratch_name(n.to_str().unwrap())));
        names.sort();
        names.dedup();
        assert_eq!(names.len(), 5);
        // Only these are listed: nothing else in there is touched.
        fs::create_dir(root.0.join("mine")).unwrap();
        assert_eq!(folders_in(&root.0).len(), 5);
    }

    #[test]
    fn tells_its_folders_from_others() {
        assert!(is_scratch_name("scratch-2026-12-19-3fa2b1"));
        for other in [
            "scratch",
            "scratch-2026-12-19",
            "scratch-notes-of-the-day-1",
            "scratch-2026-12-19-3fa2b1-x",
            "app",
        ] {
            assert!(!is_scratch_name(other), "{other}");
        }
    }

    #[test]
    fn only_marks_its_own_folders() {
        let other = std::env::temp_dir().join("app");
        assert!(nyxs_scratch_keep(other.to_string_lossy().into_owned()).is_err());
    }

    #[test]
    fn only_discards_the_files_of_a_session_the_user_deleted_for_good() {
        let root = Root::new("clean");
        let with = |session: Option<&str>, deleted: Option<&str>| {
            let dir = new_in(&root.0).unwrap();
            fs::write(dir.join("notes.md"), "mine").unwrap();
            let data = crate::project_paths::project_data_dir(&dir.to_string_lossy()).unwrap();
            if let Some(id) = session {
                fs::create_dir_all(&data).unwrap();
                fs::write(data.join(format!("{id}.jsonl")), "{}\n").unwrap();
            }
            if let Some(id) = deleted {
                let marks = data.join(crate::agent::sessions::DELETED_SESSIONS);
                fs::create_dir_all(&marks).unwrap();
                fs::write(marks.join(id), "").unwrap();
            }
            dir
        };
        let kept = with(Some("a"), None);
        let forked = with(Some("b"), Some("c"));
        let unknown = with(None, None);
        let deleted = with(None, Some("d"));
        let moved = with(None, Some("e"));
        nyxs_scratch_keep(moved.to_string_lossy().into_owned()).unwrap();
        let gone = RefCell::new(Vec::new());
        let discard = |dir: &Path| {
            gone.borrow_mut().push(dir.to_path_buf());
            true
        };
        // The delete can still be taken back.
        clean_in(&root.0, Duration::from_secs(3600), discard);
        assert!(gone.borrow().is_empty());
        std::thread::sleep(Duration::from_millis(20));
        clean_in(&root.0, Duration::ZERO, discard);
        assert_eq!(*gone.borrow(), vec![deleted]);
        for dir in [kept, forked, unknown, moved] {
            assert!(dir.join("notes.md").exists());
        }
    }
}
