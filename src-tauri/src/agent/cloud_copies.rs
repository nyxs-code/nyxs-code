//! This PC's copy of the account's sessions in the cloud (`src/lib/cloud/`): the list, each one read
//! so far, to show them at once and without a connection, and what the user wrote that the server
//! hasn't got yet. In the app's data, by account, and never among the sessions of a project: nothing
//! that saves, resumes or cleans those up finds them.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use super::{account_scoped, text_io::write_atomic};

const MAX_NAME: usize = 100;

/// Refused rather than cleaned up: two names must never end in the same file.
fn file_in(dir: &Path, name: &str) -> Result<PathBuf, String> {
    let fits = (1..=MAX_NAME).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'));
    if !fits {
        return Err(format!("invalid name for a cloud copy: {name:?}"));
    }
    Ok(dir.join(format!("{name}.json")))
}

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Couldn't get the data directory: {e}"))?;
    Ok(account_scoped(data).join("cloud-sessions"))
}

fn names_in(dir: &Path) -> Result<Vec<String>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("Couldn't list {}: {e}", dir.display())),
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let name = name.strip_suffix(".json")?;
            (!name.starts_with('.')).then(|| name.to_string())
        })
        .collect();
    names.sort();
    Ok(names)
}

/// Empty when there's none. One that is there and can't be read is an error: it may hold messages
/// that only exist here, and the app would save over it.
fn read_in(dir: &Path, name: &str) -> Result<Vec<u8>, String> {
    let path = file_in(dir, name)?;
    match fs::read(&path) {
        Ok(bytes) => Ok(bytes),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("Couldn't read {}: {e}", path.display())),
    }
}

fn write_in(dir: &Path, name: &str, bytes: &[u8]) -> Result<(), String> {
    let path = file_in(dir, name)?;
    fs::create_dir_all(dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    write_atomic(&path, bytes).map_err(|e| format!("Couldn't write {}: {e}", path.display()))
}

fn remove_in(dir: &Path, name: &str) -> Result<(), String> {
    let path = file_in(dir, name)?;
    match fs::remove_file(&path) {
        Err(e) if e.kind() != ErrorKind::NotFound => {
            Err(format!("Couldn't delete {}: {e}", path.display()))
        }
        _ => Ok(()),
    }
}

#[tauri::command(async)]
pub fn cloud_copies_list(app: AppHandle) -> Result<Vec<String>, String> {
    names_in(&dir(&app)?)
}

#[tauri::command(async)]
pub fn cloud_copies_read(app: AppHandle, name: String) -> Result<tauri::ipc::Response, String> {
    read_in(&dir(&app)?, &name).map(tauri::ipc::Response::new)
}

/// The content is the request's raw body and its name goes in the `x-copy-name` header, as in
/// `nyxs_save_chat`: a long conversation isn't escaped into the IPC's JSON. The app sends the writes
/// of one file one after another.
#[tauri::command(async)]
pub fn cloud_copies_write(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("cloud_copies_write expects a raw body.".into());
    };
    let name = request
        .headers()
        .get("x-copy-name")
        .and_then(|v| v.to_str().ok())
        .ok_or("cloud_copies_write is missing the x-copy-name header.")?;
    write_in(&dir(&app)?, name, bytes)
}

#[tauri::command(async)]
pub fn cloud_copies_remove(app: AppHandle, name: String) -> Result<(), String> {
    remove_in(&dir(&app)?, &name)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);
    impl Temp {
        fn new(tag: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("nyxs-copies-{tag}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            Self(dir)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn keeps_replaces_lists_and_removes() {
        let t = Temp::new("life");
        assert_eq!(names_in(&t.0), Ok(vec![]));
        assert_eq!(read_in(&t.0, "index"), Ok(vec![]));
        assert_eq!(remove_in(&t.0, "index"), Ok(()));
        write_in(&t.0, "s-two", b"2").unwrap();
        write_in(&t.0, "index", b"old").unwrap();
        write_in(&t.0, "index", b"new").unwrap();
        fs::write(t.0.join("notes.txt"), "x").unwrap();
        assert_eq!(names_in(&t.0), Ok(vec!["index".into(), "s-two".into()]));
        assert_eq!(read_in(&t.0, "index"), Ok(b"new".to_vec()));
        remove_in(&t.0, "index").unwrap();
        assert_eq!(read_in(&t.0, "index"), Ok(vec![]));
    }

    #[test]
    fn a_name_never_leaves_the_folder() {
        let t = Temp::new("names");
        for name in [
            "",
            "../x",
            "a/b",
            "a\\b",
            "C:x",
            "a.b",
            "ñ",
            &"x".repeat(101),
        ] {
            assert!(write_in(&t.0, name, b"x").is_err(), "{name:?}");
            assert!(read_in(&t.0, name).is_err(), "{name:?}");
            assert!(remove_in(&t.0, name).is_err(), "{name:?}");
        }
        assert!(!t.0.exists());
    }

    #[test]
    fn one_that_cant_be_read_isnt_empty() {
        let t = Temp::new("unread");
        fs::create_dir_all(t.0.join("outbox.json")).unwrap();
        assert!(read_in(&t.0, "outbox").is_err());
    }
}
