//! What is kept of a video outside its folder and can't be made again: its history (`history`) and the
//! recordings not finished yet (`recording.rs`). It follows the video when it's renamed, and when it's
//! deleted it waits aside, in case the video comes back from the trash.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::{history, recording};

/// What was of a deleted video stays this long.
pub const DELETED_KEEP: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const DELETED: &str = ".deleted-";

/// The video went to the trash, or another one takes its name.
pub fn video_gone(workspace: &str, slug: &str) {
    history::set_aside(workspace, slug);
    recording::set_aside(workspace, slug);
}

pub fn video_renamed(workspace: &str, from: &str, to: &str) {
    history::renamed(workspace, from, to);
    recording::renamed(workspace, from, to);
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Puts a video's folder aside, with the moment in its name.
pub fn put_aside(dir: &Path) -> std::io::Result<()> {
    if !dir.is_dir() {
        return Ok(());
    }
    let slug = dir.file_name().unwrap_or_default().to_string_lossy();
    fs::rename(
        dir,
        dir.with_file_name(format!("{DELETED}{slug}--{}", now_ms())),
    )
}

/// `(folder, slug, when it was deleted)` of each one put aside.
pub fn aside(root: &Path) -> Vec<(PathBuf, String, u64)> {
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
pub fn forget_deleted(root: &Path, now: u64) {
    for (path, _, at) in aside(root) {
        if now.saturating_sub(at) > DELETED_KEEP.as_millis() as u64 {
            let _ = fs::remove_dir_all(path);
        }
    }
}
