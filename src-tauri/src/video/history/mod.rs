//! What a video was before: its undo steps, which survive closing the app (`steps.rs`), and its
//! versions, kept by themselves while it's worked on or by the user with a name (`versions.rs`).
//!
//! `~/.nyxs/projects/<project>/video-history/<slug>/`, apart from the video's cache, which is cleared
//! when it's published or its folder can't be renamed. Nothing here is needed to open a video: what
//! can't be read is put aside or ignored, and another history starts.

mod steps;
#[cfg(test)]
mod tests;
mod versions;

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use sha2::{Digest, Sha256};

use super::project;

pub use steps::{Appended, Delta, Stored};
pub use versions::{Difference, FilesBack, Listing, Restored, Version};

/// A deleted video's history stays this long, in case the video comes back from the trash.
const DELETED_KEEP: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const DELETED: &str = ".deleted-";

fn root(workspace: &str) -> Result<PathBuf, String> {
    crate::project_paths::project_feature_dir(workspace, "video-history")
        .ok_or_else(|| "Couldn't find the home folder for the video's history.".to_string())
}

fn dir_of(workspace: &str, slug: &str) -> Result<PathBuf, String> {
    project::check_slug(slug)?;
    Ok(root(workspace)?.join(slug))
}

/// One thing at a time on a video's history, whoever asks.
fn lock(dir: &Path) -> std::sync::Arc<std::sync::Mutex<()>> {
    crate::agent::text_io::edit_lock(&dir.join("history").to_string_lossy())
}

fn now_ms() -> u64 {
    ms(SystemTime::now())
}

fn ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn digest(bytes: &[u8]) -> String {
    let full = Sha256::digest(bytes);
    full.iter().take(16).map(|b| format!("{b:02x}")).collect()
}

/// Names a document by what it says, not by how the file is written.
fn head_of(document: &Value) -> String {
    digest(&serde_json::to_vec(document).unwrap_or_default())
}

fn object_path(dir: &Path, hash: &str) -> PathBuf {
    dir.join("objects").join(format!("{hash}.gz"))
}

/// Keeps some content once, however many versions have it. Answers its name.
fn put_object(dir: &Path, hash: String, bytes: &[u8]) -> Result<String, String> {
    let path = object_path(dir, &hash);
    if path.is_file() {
        return Ok(hash);
    }
    let fail = |e: std::io::Error| format!("Couldn't write {}: {e}", path.display());
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(fail)?;
    }
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    gz.write_all(bytes)
        .and_then(|()| gz.finish())
        .and_then(|packed| crate::agent::text_io::write_atomic(&path, &packed))
        .map_err(fail)?;
    Ok(hash)
}

fn read_object(dir: &Path, hash: &str) -> Option<Vec<u8>> {
    let file = fs::File::open(object_path(dir, hash)).ok()?;
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(file)
        .read_to_end(&mut out)
        .ok()?;
    Some(out)
}

fn read_json_object(dir: &Path, hash: &str) -> Option<Value> {
    serde_json::from_slice(&read_object(dir, hash)?).ok()
}

fn folder_bytes(dir: &Path) -> u64 {
    walkdir::WalkDir::new(dir)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| e.metadata().ok())
        .map(|m| m.len())
        .sum()
}

// The video's own folder: deleted, renamed, made again.

/// The video went to the trash (or another one takes its name): its history waits aside.
pub fn set_aside(workspace: &str, slug: &str) {
    let Ok(dir) = dir_of(workspace, slug) else {
        return;
    };
    if dir.is_dir() {
        let aside = dir.with_file_name(format!("{DELETED}{slug}--{}", now_ms()));
        if let Err(e) = fs::rename(&dir, &aside) {
            log::info!("video: couldn't put {} aside: {e}", dir.display());
            let _ = fs::remove_dir_all(&dir);
        }
    }
}

pub fn renamed(workspace: &str, from: &str, to: &str) {
    let (Ok(old), Ok(new)) = (dir_of(workspace, from), dir_of(workspace, to)) else {
        return;
    };
    set_aside(workspace, to);
    if old.is_dir() {
        if let Err(e) = fs::rename(&old, &new) {
            log::info!("video: the history of {from} stays behind: {e}");
        }
    }
}

/// `(folder, slug, when it was deleted)` of each history put aside.
fn aside(root: &Path) -> Vec<(PathBuf, String, u64)> {
    fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let (slug, at) = name.strip_prefix(DELETED)?.rsplit_once("--")?;
            Some((e.path(), slug.to_string(), at.parse().ok()?))
        })
        .collect()
}

/// Forgets the ones deleted long ago.
fn forget_deleted(root: &Path, now: u64) {
    for (path, _, at) in aside(root) {
        if now.saturating_sub(at) > DELETED_KEEP.as_millis() as u64 {
            let _ = fs::remove_dir_all(path);
        }
    }
}

/// A video with no history whose document is one a deleted one of that name had: it came back from
/// the trash, and its history with it.
fn bring_back(root: &Path, dir: &Path, slug: &str, head: &str) {
    if dir.exists() {
        return;
    }
    let mut of_it: Vec<_> = aside(root)
        .into_iter()
        .filter(|(_, s, _)| s == slug)
        .collect();
    of_it.sort_by_key(|(_, _, at)| std::cmp::Reverse(*at));
    for (path, _, _) in of_it {
        if steps::knows(&path, head) || object_path(&path, head).is_file() {
            let _ = fs::rename(path, dir);
            return;
        }
    }
}

// What the commands call.

/// The undo steps of the video as it is on disk now.
pub fn open(workspace: &str, slug: &str) -> Result<Stored, String> {
    let project = project::project_dir(workspace, slug)?;
    let dir = dir_of(workspace, slug)?;
    let head = head_of(&project::read_timeline_value(&project)?);
    let l = lock(&dir);
    let _held = l.lock().unwrap_or_else(|e| e.into_inner());
    let root = root(workspace)?;
    forget_deleted(&root, now_ms());
    bring_back(&root, &dir, slug, &head);
    Ok(steps::open(&dir, &head))
}

/// Writes down the steps that led to `document`, before it is saved. Never a reason not to save.
pub fn append(workspace: &str, slug: &str, document: &Value, delta: &Delta) -> Option<Appended> {
    let dir = dir_of(workspace, slug).ok()?;
    let l = lock(&dir);
    let _held = l.lock().unwrap_or_else(|e| e.into_inner());
    steps::append(&dir, &head_of(document), delta)
        .map_err(|e| log::info!("video: the undo steps weren't kept: {e}"))
        .ok()
}

pub fn save(
    workspace: &str,
    slug: &str,
    reason: &str,
    name: Option<&str>,
) -> Result<Option<Version>, String> {
    let dir = dir_of(workspace, slug)?;
    let l = lock(&dir);
    let _held = l.lock().unwrap_or_else(|e| e.into_inner());
    versions::save(workspace, slug, &dir, reason, name, now_ms())
}

pub fn list(workspace: &str, slug: &str) -> Result<Listing, String> {
    let dir = dir_of(workspace, slug)?;
    let l = lock(&dir);
    let _held = l.lock().unwrap_or_else(|e| e.into_inner());
    versions::list(&project::project_dir(workspace, slug)?, &dir)
}

/// A version's document.
pub fn document(workspace: &str, slug: &str, id: &str) -> Result<String, String> {
    versions::document(&dir_of(workspace, slug)?, id)
}

/// What a version has different from the video as it is now.
pub fn compare(workspace: &str, slug: &str, id: &str) -> Result<Difference, String> {
    let dir = dir_of(workspace, slug)?;
    let l = lock(&dir);
    let _held = l.lock().unwrap_or_else(|e| e.into_inner());
    versions::compare(workspace, slug, &dir, id)
}

/// Keeps what there is now, puts the version's code back and answers its document, for the editor
/// to make it the video's as one step to undo.
pub fn restore(workspace: &str, slug: &str, id: &str) -> Result<Restored, String> {
    let dir = dir_of(workspace, slug)?;
    let l = lock(&dir);
    let _held = l.lock().unwrap_or_else(|e| e.into_inner());
    versions::restore(workspace, slug, &dir, id, now_ms())
}

/// Undoing or redoing a restoration: the code as in version `to`, except the files that aren't as
/// `expect` left them.
pub fn files_back(
    workspace: &str,
    slug: &str,
    to: &str,
    expect: &str,
) -> Result<FilesBack, String> {
    let dir = dir_of(workspace, slug)?;
    let l = lock(&dir);
    let _held = l.lock().unwrap_or_else(|e| e.into_inner());
    versions::files_back(workspace, slug, &dir, to, expect)
}

pub fn name(workspace: &str, slug: &str, id: &str, name: &str) -> Result<(), String> {
    let dir = dir_of(workspace, slug)?;
    let l = lock(&dir);
    let _held = l.lock().unwrap_or_else(|e| e.into_inner());
    versions::name(&dir, id, name)
}

pub fn delete(workspace: &str, slug: &str, id: &str) -> Result<(), String> {
    let dir = dir_of(workspace, slug)?;
    let l = lock(&dir);
    let _held = l.lock().unwrap_or_else(|e| e.into_inner());
    versions::delete(&dir, id)
}
