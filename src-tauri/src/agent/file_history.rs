use super::vfs;
use super::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupResult {
    backup_file_name: Option<String>,
}

fn fh_dir(workspace: &str, session_id: &str) -> String {
    if let Some(dir) = crate::project_paths::project_feature_dir_str(workspace, "file-history") {
        return vfs::join(&dir, &safe_component(session_id));
    }
    Path::new(workspace)
        .join(".nyxs")
        .join("file-history")
        .join(safe_component(session_id))
        .to_string_lossy()
        .to_string()
}

/// Where the backup `name` of a session is. The name comes from the frontend: anything that isn't
/// a plain file name (a separator, `..`, a drive or stream `:`) could reach outside the folder.
fn fh_backup_path(workspace: &str, session_id: &str, name: &str) -> Result<String, String> {
    if name.is_empty() || name.contains(['/', '\\', ':', '\0']) || name.contains("..") {
        return Err(format!("Not a backup name: {name}"));
    }
    Ok(vfs::join(&fh_dir(workspace, session_id), name))
}

fn fh_backup_name(path: &str, version: u32) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut h);
    format!("{:016x}@v{version}", h.finish())
}

/// Copies a file's bytes to another place, on this PC or a remote machine (a remote project's
/// backups live on its machine, next to its sessions).
fn copy_file(from: &str, to: &str) -> std::io::Result<()> {
    let bytes = vfs::read(from)?;
    if let Some(parent) = vfs::parent(to) {
        if !crate::remote::is_remote(&parent) {
            fs::create_dir_all(&parent)?;
        }
    }
    vfs::write(to, &bytes)
}

#[tauri::command(async)]
pub fn agent_fh_backup(
    workspace: String,
    session_id: String,
    path: String,
    version: u32,
) -> Result<BackupResult, String> {
    confine(&path, None)?;
    // "It didn't exist" makes a later rewind delete the file: only when it's sure.
    let there = vfs::look(&path).map_err(|e| format!("Couldn't back up {path}: {e}"))?;
    if !there.is_some_and(|m| m.is_file) {
        return Ok(BackupResult {
            backup_file_name: None,
        });
    }
    let dir = fh_dir(&workspace, &session_id);
    if !crate::remote::is_remote(&dir) {
        fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create file-history: {e}"))?;
    }
    let name = fh_backup_name(&path, version);
    copy_file(&path, &vfs::join(&dir, &name))
        .map_err(|e| format!("Couldn't back up {path}: {e}"))?;
    Ok(BackupResult {
        backup_file_name: Some(name),
    })
}

#[tauri::command(async)]
pub fn agent_fh_origin_changed(
    workspace: String,
    session_id: String,
    path: String,
    backup_file_name: Option<String>,
) -> Result<bool, String> {
    let backup_path = backup_file_name
        .map(|name| fh_backup_path(&workspace, &session_id, &name))
        .transpose()?;
    confine(&path, None)?;
    let origin_exists = vfs::is_file(&path);
    let Some(backup_path) = backup_path else {
        return Ok(origin_exists);
    };
    let backup_exists = vfs::is_file(&backup_path);
    if origin_exists != backup_exists {
        return Ok(true);
    }
    if !origin_exists {
        return Ok(false);
    }
    let om = vfs::metadata(&path).map_err(|e| e.to_string())?;
    let bm = vfs::metadata(&backup_path).map_err(|e| e.to_string())?;
    if om.len != bm.len {
        return Ok(true);
    }
    let oc = vfs::read(&path).map_err(|e| e.to_string())?;
    let bc = vfs::read(&backup_path).map_err(|e| e.to_string())?;
    Ok(oc != bc)
}

/// A file the chat has edited, when a new message starts.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedFile {
    path: String,
    /// Its backup in the message before; none when it had no backup, or the file didn't exist.
    backup_file_name: Option<String>,
    /// The version a new backup gets.
    next_version: u32,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum SnapshotEntry {
    /// The file is still as in its last backup, which stands for this message too.
    Kept,
    /// Backed up now, or noted as not there.
    #[serde(rename_all = "camelCase")]
    Saved { backup_file_name: Option<String> },
    /// It couldn't be read or copied.
    Failed,
}

/// How many files are looked at at once: on a remote machine each one waits for its answers.
const SNAPSHOT_THREADS: usize = 8;

/// The rewind point of a message: every file the chat has edited, in the order given, kept as in
/// its last backup or backed up again. One call for all of them: the page made up to two per file
/// with each message sent.
#[tauri::command(async)]
pub fn agent_fh_snapshot(
    workspace: String,
    session_id: String,
    files: Vec<TrackedFile>,
) -> Vec<SnapshotEntry> {
    let one = |file: &TrackedFile| snapshot_entry(&workspace, &session_id, file);
    let per_thread = files.len().div_ceil(SNAPSHOT_THREADS).max(1);
    if per_thread == 1 && files.len() < 2 {
        return files.iter().map(one).collect();
    }
    std::thread::scope(|s| {
        let running: Vec<_> = files
            .chunks(per_thread)
            .map(|chunk| {
                (
                    chunk.len(),
                    s.spawn(move || chunk.iter().map(one).collect()),
                )
            })
            .collect();
        running
            .into_iter()
            .flat_map(|(len, t)| {
                t.join().unwrap_or_else(|_| {
                    std::iter::repeat_with(|| SnapshotEntry::Failed)
                        .take(len)
                        .collect::<Vec<_>>()
                })
            })
            .collect()
    })
}

fn snapshot_entry(workspace: &str, session_id: &str, file: &TrackedFile) -> SnapshotEntry {
    if let Some(name) = &file.backup_file_name {
        match agent_fh_origin_changed(
            workspace.into(),
            session_id.into(),
            file.path.clone(),
            Some(name.clone()),
        ) {
            Ok(false) => return SnapshotEntry::Kept,
            Ok(true) => {}
            Err(_) => return SnapshotEntry::Failed,
        }
    }
    match agent_fh_backup(
        workspace.into(),
        session_id.into(),
        file.path.clone(),
        file.next_version,
    ) {
        Ok(saved) => SnapshotEntry::Saved {
            backup_file_name: saved.backup_file_name,
        },
        Err(_) => SnapshotEntry::Failed,
    }
}

/// What a file holds, to tell later whether someone changed it: `sha256:<hex>` of its bytes, or
/// `absent` when there is no file. An unreadable file gets a value no file can have, so it never
/// matches what the agent left.
pub(crate) fn content_hash(path: &str) -> String {
    if !vfs::is_file(path) {
        return "absent".into();
    }
    match vfs::read(path) {
        Ok(bytes) => hash_bytes(&bytes),
        Err(_) => "unreadable".into(),
    }
}

fn hash_bytes(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("sha256:{:x}", Sha256::digest(bytes))
}

/// The hash of a file as the agent left it, taken right after it wrote it (see `content_hash`).
#[tauri::command(async)]
pub fn agent_fh_hash(path: String) -> Result<String, String> {
    confine(&path, None)?;
    Ok(content_hash(&path))
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreOutcome {
    /// The file was put back as it was in the backup.
    restored: bool,
    /// Left as it is: it no longer holds what the agent left (`expected_hash`).
    kept: bool,
    /// The file's hash after the call, so a later rewind knows this state is the session's own.
    hash: String,
}

/// Puts a file back as it was in its backup (`None`: it didn't exist). With `expected_hash`, only
/// if it still holds what the agent left: anything else is someone else's work and stays.
/// Holds the file's edit lock from the check to the write, as the agent's own edits do, so an
/// edit landing in between isn't overwritten, and writes atomically, so a crash leaves the file
/// whole.
fn restore_from(
    backup_path: Option<&str>,
    path: &str,
    expected_hash: Option<&str>,
) -> Result<RestoreOutcome, String> {
    let lock = super::text_io::edit_lock(path);
    let _held = lock.lock().unwrap_or_else(|e| e.into_inner());
    let now = content_hash(path);
    if expected_hash.is_some_and(|h| h != now) {
        return Ok(RestoreOutcome {
            restored: false,
            kept: true,
            hash: now,
        });
    }
    let unchanged = |restored: bool| RestoreOutcome {
        restored,
        kept: false,
        hash: content_hash(path),
    };
    let Some(backup_path) = backup_path else {
        if vfs::is_file(path) {
            vfs::remove_file(path).map_err(|e| format!("Couldn't delete {path}: {e}"))?;
            return Ok(unchanged(true));
        }
        return Ok(unchanged(false));
    };
    if !vfs::is_file(backup_path) {
        return Err(format!("Backup not found: {backup_path}"));
    }
    let bytes = vfs::read(backup_path).map_err(|e| format!("Couldn't read the backup: {e}"))?;
    if hash_bytes(&bytes) == now {
        return Ok(unchanged(false));
    }
    // A remote write makes its own folders on the machine.
    if let Some(parent) = vfs::parent(path).filter(|p| !crate::remote::is_remote(p)) {
        fs::create_dir_all(&parent).map_err(|e| format!("Couldn't restore {path}: {e}"))?;
    }
    vfs::write_atomic(path, &bytes).map_err(|e| format!("Couldn't restore {path}: {e}"))?;
    Ok(unchanged(true))
}

/// Rewinds one file the agent edited to a backup. `expected_hash` is what the agent left it as
/// (see `agent_fh_hash`); sessions saved before 2026-10-31 have none and restore as they did.
#[tauri::command(async)]
pub fn agent_fh_restore(
    workspace: String,
    session_id: String,
    path: String,
    backup_file_name: Option<String>,
    expected_hash: Option<String>,
) -> Result<RestoreOutcome, String> {
    let backup_path = backup_file_name
        .map(|name| fh_backup_path(&workspace, &session_id, &name))
        .transpose()?;
    // A restore writes the file: only where the agent may write.
    confine_write(&path, None, false)?;
    restore_from(backup_path.as_deref(), &path, expected_hash.as_deref())
}

/// A file the agent edited that a rewind puts back.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RewindFile {
    path: String,
    /// The backup it goes back to; none when the rewind deletes it.
    backup_file_name: Option<String>,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct LineCounts {
    pub(super) added: u32,
    pub(super) removed: u32,
}

/// The lines each file would gain and lose going back to its backup, for the rewind dialog: `None`
/// for a file whose backup can't be read. Diffed here, so the window gets neither text nor the work.
#[tauri::command(async)]
pub fn agent_fh_rewind_counts(
    workspace: String,
    session_id: String,
    files: Vec<RewindFile>,
) -> Vec<Option<LineCounts>> {
    files
        .iter()
        .map(|file| {
            let backup = match &file.backup_file_name {
                Some(name) => Some(fh_backup_path(&workspace, &session_id, name).ok()?),
                None => None,
            };
            rewind_counts(&file.path, backup.as_deref())
        })
        .collect()
}

/// `path` as it is now against its backup (no backup: the rewind deletes it). A file that can't
/// be read as text now counts as empty, as the editor shows it; a backup that can't, as unknown.
fn rewind_counts(path: &str, backup: Option<&str>) -> Option<LineCounts> {
    let then = match backup {
        Some(backup) => String::from_utf8(vfs::read(backup).ok()?).ok()?,
        None => String::new(),
    };
    let now = bytes_now(path)
        .and_then(|bytes| super::text_io::decode_for_read(&bytes))
        .map(|d| d.text)
        .unwrap_or_default();
    Some(line_counts(
        &now.replace("\r\n", "\n"),
        &then.replace("\r\n", "\n"),
    ))
}

/// A file as it is now; `None` when it's gone, out of reach or too large to read as text.
pub(super) fn bytes_now(path: &str) -> Option<Vec<u8>> {
    confine(path, None).ok()?;
    let meta = vfs::metadata(path).ok()?;
    if !meta.is_file || meta.len > MAX_READ_SIZE {
        return None;
    }
    vfs::read(path).ok()
}

/// The lines a line diff from `before` to `after` adds and removes. Histogram, as git's
/// `--histogram`: a file rewritten from top to bottom takes milliseconds, not seconds.
pub(super) fn line_counts(before: &str, after: &str) -> LineCounts {
    use imara_diff::{Algorithm, Diff, InternedInput};
    let input = InternedInput::new(before, after);
    let diff = Diff::compute(Algorithm::Histogram, &input);
    LineCounts {
        added: diff.count_additions(),
        removed: diff.count_removals(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(PathBuf);

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "nyxs-fh-{tag}-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(&path).unwrap();
            TempDir(path)
        }

        fn file(&self, name: &str, text: &str) -> String {
            let p = self.0.join(name);
            fs::write(&p, text).unwrap();
            p.to_string_lossy().to_string()
        }
    }

    fn read(path: &str) -> String {
        fs::read_to_string(path).unwrap()
    }

    #[test]
    fn hashes_content_and_tells_a_missing_file() {
        let dir = TempDir::new("hash");
        let a = dir.file("a.txt", "same");
        let b = dir.file("b.txt", "same");
        assert_eq!(content_hash(&a), content_hash(&b));
        assert!(content_hash(&a).starts_with("sha256:"));
        fs::write(&b, "other").unwrap();
        assert_ne!(content_hash(&a), content_hash(&b));
        assert_eq!(
            content_hash(&dir.0.join("none.txt").to_string_lossy()),
            "absent"
        );
    }

    #[test]
    fn restores_a_file_still_as_the_agent_left_it() {
        let dir = TempDir::new("restore");
        let backup = dir.file("backup", "before the turn");
        let file = dir.file("a.ts", "the agent's edit");
        let left = content_hash(&file);
        let out = restore_from(Some(&backup), &file, Some(&left)).unwrap();
        assert!(out.restored && !out.kept);
        assert_eq!(read(&file), "before the turn");
        assert_eq!(out.hash, content_hash(&backup));
    }

    #[test]
    fn keeps_a_file_someone_changed_after_the_agent() {
        let dir = TempDir::new("keep");
        let backup = dir.file("backup", "before the turn");
        let file = dir.file("a.ts", "the agent's edit");
        let left = content_hash(&file);
        fs::write(&file, "the agent's edit + another session's").unwrap();
        let out = restore_from(Some(&backup), &file, Some(&left)).unwrap();
        assert_eq!(
            out,
            RestoreOutcome {
                restored: false,
                kept: true,
                hash: content_hash(&file)
            }
        );
        assert_eq!(read(&file), "the agent's edit + another session's");
    }

    #[test]
    fn keeps_a_new_file_someone_changed_instead_of_deleting_it() {
        let dir = TempDir::new("new");
        let file = dir.file("new.ts", "created by the agent");
        let left = content_hash(&file);
        fs::write(&file, "created by the agent, then edited by the user").unwrap();
        assert!(restore_from(None, &file, Some(&left)).unwrap().kept);
        assert!(Path::new(&file).exists());
        fs::write(&file, "created by the agent").unwrap();
        let out = restore_from(None, &file, Some(&left)).unwrap();
        assert!(out.restored);
        assert!(!Path::new(&file).exists());
        assert_eq!(out.hash, "absent");
    }

    #[test]
    fn restores_without_a_hash_as_before_and_skips_a_file_already_back() {
        let dir = TempDir::new("legacy");
        let backup = dir.file("backup", "before");
        let file = dir.file("a.ts", "changed by anyone");
        assert!(restore_from(Some(&backup), &file, None).unwrap().restored);
        assert_eq!(read(&file), "before");
        let again = restore_from(Some(&backup), &file, None).unwrap();
        assert!(!again.restored && !again.kept);
        let missing = dir.0.join("gone").to_string_lossy().to_string();
        assert!(restore_from(Some(&missing), &file, None).is_err());
    }

    #[test]
    fn backup_names_stay_inside_the_sessions_folder() {
        let ok = fh_backup_path("C:/ws", "s1", &fh_backup_name("C:/ws/a.ts", 3)).unwrap();
        assert!(ok.ends_with("@v3"), "{ok}");
        for name in [
            "",
            "..",
            "../../secret",
            "a/b",
            "a\\b",
            "C:\\Windows\\win.ini",
            "x:stream",
            "a\0b",
        ] {
            assert!(fh_backup_path("C:/ws", "s1", name).is_err(), "{name:?}");
            let restored = agent_fh_restore(
                "C:/ws".into(),
                "s1".into(),
                "C:/ws/a.ts".into(),
                Some(name.into()),
                None,
            );
            assert!(
                restored.unwrap_err().contains("Not a backup name"),
                "{name:?}"
            );
            let changed = agent_fh_origin_changed(
                "C:/ws".into(),
                "s1".into(),
                "C:/ws/a.ts".into(),
                Some(name.into()),
            );
            assert!(
                changed.unwrap_err().contains("Not a backup name"),
                "{name:?}"
            );
        }
    }

    #[test]
    fn comparing_with_a_backup_checks_the_path_first() {
        let dir = TempDir::new("origin");
        for path in [
            "relative/a.ts".to_string(),
            format!("{}/../a.ts", dir.0.join("sub").to_string_lossy()),
        ] {
            let err = agent_fh_origin_changed("ws".into(), "s1".into(), path.clone(), None);
            assert!(err.unwrap_err().contains("Access denied"), "{path}");
        }
    }

    #[test]
    fn a_restore_waits_for_an_edit_in_progress() {
        let dir = TempDir::new("lock");
        let backup = dir.file("backup", "before");
        let file = dir.file("a.ts", "the agent's edit");
        let lock = crate::agent::text_io::edit_lock(&file);
        let held = lock.lock().unwrap();
        let (b, f) = (backup.clone(), file.clone());
        let restore = std::thread::spawn(move || restore_from(Some(&b), &f, None));
        std::thread::sleep(std::time::Duration::from_millis(150));
        assert_eq!(
            read(&file),
            "the agent's edit",
            "wrote while the file was locked"
        );
        drop(held);
        assert!(restore.join().unwrap().unwrap().restored);
        assert_eq!(read(&file), "before");
        // Written through a temporary file that doesn't stay behind.
        let left: Vec<_> = fs::read_dir(&dir.0)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(left.is_empty(), "{left:?}");
    }

    #[test]
    fn restores_a_file_whose_folder_was_deleted() {
        let dir = TempDir::new("folder");
        let backup = dir.file("backup", "before");
        let file = dir
            .0
            .join("gone")
            .join("a.ts")
            .to_string_lossy()
            .to_string();
        assert!(restore_from(Some(&backup), &file, None).unwrap().restored);
        assert_eq!(read(&file), "before");
    }

    #[test]
    fn a_messages_snapshot_backs_up_only_what_changed() {
        std::env::set_var(
            "NYXS_PROJECTS_ROOT",
            std::env::temp_dir().join("nyxs-test-projects"),
        );
        let dir = TempDir::new("snapshot");
        let ws = dir.0.to_string_lossy().to_string();
        crate::agent::scope::set_scope_roots_for_tests("fh-snapshot", std::slice::from_ref(&ws));
        let paths: Vec<String> = (0..20)
            .map(|i| dir.file(&format!("f{i}.txt"), "v1"))
            .collect();
        let ask = |names: &[Option<String>], next_version: u32| {
            let files = paths
                .iter()
                .zip(names)
                .map(|(path, name)| TrackedFile {
                    path: path.clone(),
                    backup_file_name: name.clone(),
                    next_version,
                })
                .collect();
            agent_fh_snapshot(ws.clone(), "s1".into(), files)
        };
        let first = ask(&vec![None; 20], 1);
        let names: Vec<Option<String>> = first
            .iter()
            .map(|e| match e {
                SnapshotEntry::Saved { backup_file_name } => backup_file_name.clone(),
                other => panic!("{other:?}"),
            })
            .collect();
        assert!(names.iter().all(Option::is_some));

        fs::write(&paths[3], "v2").unwrap();
        fs::remove_file(&paths[17]).unwrap();
        let second = ask(&names, 2);
        for (i, entry) in second.iter().enumerate() {
            let expected = match i {
                3 => SnapshotEntry::Saved {
                    backup_file_name: Some(fh_backup_name(&paths[3], 2)),
                },
                17 => SnapshotEntry::Saved {
                    backup_file_name: None,
                },
                _ => SnapshotEntry::Kept,
            };
            assert_eq!(entry, &expected, "file {i}");
        }
        assert!(agent_fh_snapshot(ws.clone(), "s1".into(), vec![]).is_empty());
        if let Some(data) = crate::project_paths::project_data_dir(&ws) {
            let _ = fs::remove_dir_all(data);
        }
    }

    #[test]
    fn counts_the_lines_a_rewind_changes() {
        let dir = TempDir::new("counts");
        // The file now is read as the agent reads files: only inside a project.
        let root = dir.0.to_string_lossy().to_string();
        crate::agent::set_scope_roots_for_tests(&format!("fh-counts-{root}"), &[root]);
        let backup = dir.file("backup", "a\r\nb\r\nc\r\n");
        let file = dir.file("a.ts", "a\nB\nc\nd\n");
        assert_eq!(
            rewind_counts(&file, Some(&backup)),
            Some(LineCounts {
                added: 1,
                removed: 2
            })
        );
        // No backup: the rewind deletes the file, every line goes.
        assert_eq!(
            rewind_counts(&file, None),
            Some(LineCounts {
                added: 0,
                removed: 4
            })
        );
        // A file that's gone comes back whole; a backup that can't be read isn't counted.
        let gone = dir.0.join("gone.ts").to_string_lossy().to_string();
        assert_eq!(
            rewind_counts(&gone, Some(&backup)),
            Some(LineCounts {
                added: 3,
                removed: 0
            })
        );
        let missing = dir.0.join("missing").to_string_lossy().to_string();
        assert_eq!(rewind_counts(&file, Some(&missing)), None);
    }

    #[test]
    fn counts_a_file_rewritten_from_top_to_bottom_quickly() {
        let before: String = (0..11_000).map(|i| format!("line {i}\n")).collect();
        let after: String = (0..11_000).map(|i| format!("{i} enil\n")).collect();
        let start = Instant::now();
        let counts = line_counts(&before, &after);
        let took = start.elapsed();
        assert_eq!(
            counts,
            LineCounts {
                added: 11_000,
                removed: 11_000
            }
        );
        eprintln!("11,000-line rewrite counted in {took:?}");
    }
}
