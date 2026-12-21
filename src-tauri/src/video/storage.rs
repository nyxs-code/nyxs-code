//! Settings › Storage of Nyxs Video: what a folder's videos keep on disk, and freeing the media
//! files no video uses any more (media removed from a library stays on disk, so an undo can bring
//! it back). Only files inside a light project's own `media/` are ever deleted, and only when no
//! word of the project, of its undo steps or of its kept versions names them.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::Serialize;

use super::project;

/// A file this new may still be being brought in, before the document names it.
const RECENT: Duration = Duration::from_secs(60 * 60);
/// What is read of each file of a project or its history to find the names it uses: larger ones
/// are footage or renders, not text.
const TEXT_LIMIT: u64 = 8 * 1024 * 1024;
/// A kept version of a document, unpacked, at most.
const OBJECT_LIMIT: u64 = 64 * 1024 * 1024;
/// Folders of a project that never name its media and hold big files.
const SKIP_DIRS: [&str; 5] = ["media", "out", "drafts", "node_modules", ".git"];

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsage {
    pub projects: u32,
    /// Every file in the projects' `media/`.
    pub media_bytes: u64,
    pub unused_files: u32,
    pub unused_bytes: u64,
    /// Undo steps and versions of the folder's videos.
    pub history_bytes: u64,
    /// Light copies, sounds, pictures and the rest that is made again when needed.
    pub cache_bytes: u64,
}

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Freed {
    pub files: u32,
    pub bytes: u64,
    /// Files that couldn't be deleted (another program has them open).
    pub failed: u32,
}

struct MediaFile {
    path: PathBuf,
    bytes: u64,
    unused: bool,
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

fn lossy_lower(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).to_lowercase()
}

fn read_capped(path: &Path, limit: u64) -> Option<Vec<u8>> {
    if fs::metadata(path).ok()?.len() > limit {
        return None;
    }
    fs::read(path).ok()
}

fn unpacked(path: &Path) -> Option<Vec<u8>> {
    let file = fs::File::open(path).ok()?;
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(file)
        .take(OBJECT_LIMIT)
        .read_to_end(&mut out)
        .ok()?;
    Some(out)
}

/// Everything that can name a media file of the project, lowercased: its own files but the big
/// folders, and its whole history (undo steps, versions, kept scene files), unpacked.
fn mentions(dir: &Path, history: &Path) -> String {
    let mut text = String::new();
    let own = walkdir::WalkDir::new(dir)
        .into_iter()
        .filter_entry(|e| {
            e.depth() != 1
                || !e.file_type().is_dir()
                || !SKIP_DIRS.iter().any(|s| e.file_name() == *s)
        })
        .flatten()
        .filter(|e| e.file_type().is_file());
    for e in own {
        if let Some(bytes) = read_capped(e.path(), TEXT_LIMIT) {
            text.push_str(&lossy_lower(&bytes));
            text.push('\n');
        }
    }
    for e in walkdir::WalkDir::new(history)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_file())
    {
        let gz = e.path().extension().is_some_and(|x| x == "gz");
        let bytes = if gz {
            unpacked(e.path())
        } else {
            read_capped(e.path(), TEXT_LIMIT)
        };
        if let Some(bytes) = bytes {
            text.push_str(&lossy_lower(&bytes));
            text.push('\n');
        }
    }
    text
}

/// A name as a URL writes it: scene code may point at `media/my%20clip.mp4`.
fn percent_encoded(name: &str) -> String {
    let mut out = String::new();
    for b in name.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02x}"));
        }
    }
    out
}

fn is_recent(meta: &fs::Metadata, now: SystemTime) -> bool {
    let young = |t: std::io::Result<SystemTime>| {
        t.ok()
            .is_some_and(|t| now.duration_since(t).map_or(true, |age| age < RECENT))
    };
    young(meta.modified()) || young(meta.created())
}

/// The files of a project's `media/`, each with whether nothing names it. An adopted Remotion
/// project is left out: its own code decides what it uses.
fn media_of(dir: &Path, history: &Path, now: SystemTime) -> Vec<MediaFile> {
    if !project::is_light(dir) {
        return Vec::new();
    }
    let media = project::media_base(dir).join("media");
    if !media.is_dir() {
        return Vec::new();
    }
    let files: Vec<(PathBuf, fs::Metadata)> = walkdir::WalkDir::new(&media)
        .into_iter()
        .flatten()
        // Links are never followed, so nothing outside the folder is ever reached.
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| Some((e.path().to_path_buf(), e.metadata().ok()?)))
        .collect();
    if files.is_empty() {
        return Vec::new();
    }
    let text = mentions(dir, history);
    files
        .into_iter()
        .map(|(path, meta)| {
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            let named =
                name.is_empty() || text.contains(&name) || text.contains(&percent_encoded(&name));
            MediaFile {
                bytes: meta.len(),
                unused: !named && !is_recent(&meta, now),
                path,
            }
        })
        .collect()
}

/// Each video of the folder: its folder and its history's.
fn projects(workspace: &str) -> Result<Vec<(PathBuf, PathBuf)>, String> {
    let history = crate::project_paths::project_feature_dir(workspace, "video-history")
        .ok_or_else(|| "Couldn't find the home folder for the video's history.".to_string())?;
    Ok(project::list(workspace)?
        .into_iter()
        .map(|p| (PathBuf::from(p.path), history.join(p.slug)))
        .collect())
}

pub fn usage(workspace: &str) -> Result<StorageUsage, String> {
    let list = projects(workspace)?;
    let now = SystemTime::now();
    let mut out = StorageUsage {
        projects: list.len() as u32,
        ..Default::default()
    };
    for (dir, history) in &list {
        for f in media_of(dir, history, now) {
            out.media_bytes += f.bytes;
            if f.unused {
                out.unused_files += 1;
                out.unused_bytes += f.bytes;
            }
        }
    }
    let feature = |name: &str| crate::project_paths::project_feature_dir(workspace, name);
    out.history_bytes = feature("video-history").map_or(0, |d| folder_bytes(&d));
    out.cache_bytes = feature("video").map_or(0, |d| folder_bytes(&d));
    Ok(out)
}

/// Deletes the media no video of the folder uses, found again now: what the page showed may be
/// out of date.
pub fn free_space(workspace: &str) -> Result<Freed, String> {
    let now = SystemTime::now();
    let mut out = Freed::default();
    for (dir, history) in projects(workspace)? {
        for f in media_of(&dir, &history, now)
            .into_iter()
            .filter(|f| f.unused)
        {
            match fs::remove_file(&f.path) {
                Ok(()) => {
                    out.files += 1;
                    out.bytes += f.bytes;
                }
                Err(e) => {
                    log::warn!("[video] couldn't free {}: {e}", f.path.display());
                    out.failed += 1;
                }
            }
        }
    }
    Ok(out)
}

/// `name` in `folder`, or `name (2)`, `name (3)`… when it's taken.
fn free_name(folder: &Path, name: &str) -> PathBuf {
    let first = folder.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (2..)
        .map(|n| folder.join(format!("{stem} ({n}){ext}")))
        .find(|p| !p.exists())
        .unwrap_or(first)
}

/// Moves a finished export of the video to the folder Settings › Export names. Only a file inside
/// the video's own folder moves; one with the same name already there is kept and this one is
/// numbered. Answers where it is now.
pub fn move_export(
    workspace: &str,
    slug: &str,
    file: &str,
    folder: &str,
) -> Result<String, String> {
    let dir = project::project_dir(workspace, slug)?;
    let from = PathBuf::from(file);
    let inside = match (fs::canonicalize(&from), fs::canonicalize(&dir)) {
        (Ok(f), Ok(d)) => f.starts_with(d) && f.is_file(),
        _ => false,
    };
    if !inside {
        return Err(format!("{file} isn't an export of this video."));
    }
    let to_dir = PathBuf::from(folder);
    if !to_dir.is_absolute() || !to_dir.is_dir() {
        return Err(format!("The folder for exports doesn't exist: {folder}"));
    }
    let name = from
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| format!("{file} has no file name."))?;
    let to = free_name(&to_dir, &name);
    if fs::rename(&from, &to).is_err() {
        // Another disk: copied, then the first one goes.
        fs::copy(&from, &to)
            .map_err(|e| format!("Couldn't copy the export to {}: {e}", to.display()))?;
        let _ = fs::remove_file(&from);
    }
    Ok(to.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    struct Temp(PathBuf);

    impl Temp {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("nyxs-video-storage-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Temp(dir)
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn gz(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        e.write_all(text.as_bytes()).unwrap();
        fs::write(path, e.finish().unwrap()).unwrap();
    }

    fn names(list: &[MediaFile], unused: bool) -> Vec<String> {
        let mut out: Vec<String> = list
            .iter()
            .filter(|f| f.unused == unused)
            .map(|f| f.path.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        out.sort();
        out
    }

    /// A day from now: every file counts as old enough.
    fn later() -> SystemTime {
        SystemTime::now() + Duration::from_secs(24 * 60 * 60)
    }

    #[test]
    fn only_media_nothing_names_is_unused() {
        let t = Temp::new("names");
        let dir = t.0.join("videos").join("trip");
        let history = t.0.join("history").join("trip");
        write(
            &dir.join("timeline.json"),
            r#"{"assets":[{"src":"media/Beach.MP4"}]}"#,
        );
        write(
            &dir.join("scenes").join("Intro.tsx"),
            r#"staticFile("media/logo%20big.png")"#,
        );
        gz(
            &history.join("objects").join("a.gz"),
            r#"{"assets":[{"src":"media/old take.mov"}]}"#,
        );
        write(
            &history.join("steps.jsonl"),
            r#"{"src":"media/sub/undo.wav"}"#,
        );
        for f in [
            "beach.mp4",
            "logo big.png",
            "old take.mov",
            "sub/undo.wav",
            "gone.mp4",
            "sub/also gone.wav",
        ] {
            write(&dir.join("media").join(f), "x");
        }
        // A render that names a file doesn't keep it: out/ isn't read.
        write(&dir.join("out").join("gone.mp4.txt"), "gone.mp4");
        let list = media_of(&dir, &history, later());
        assert_eq!(names(&list, true), ["also gone.wav", "gone.mp4"]);
        assert_eq!(
            names(&list, false),
            ["beach.mp4", "logo big.png", "old take.mov", "undo.wav"]
        );
    }

    #[test]
    fn a_file_just_brought_in_is_kept() {
        let t = Temp::new("recent");
        let dir = t.0.join("videos").join("trip");
        write(&dir.join("timeline.json"), "{}");
        write(&dir.join("media").join("new.mp4"), "x");
        let list = media_of(&dir, &t.0.join("none"), SystemTime::now());
        assert!(list.iter().all(|f| !f.unused));
    }

    #[test]
    fn an_adopted_project_is_left_alone() {
        let t = Temp::new("adopted");
        let dir = t.0.join("remotion");
        write(&dir.join("timeline.json"), "{}");
        write(&dir.join("package.json"), "{}");
        write(&dir.join("public").join("media").join("x.mp4"), "x");
        assert!(media_of(&dir, &t.0.join("none"), later()).is_empty());
    }

    #[test]
    fn a_taken_name_is_numbered() {
        let t = Temp::new("free-name");
        write(&t.0.join("cut.mp4"), "x");
        write(&t.0.join("cut (2).mp4"), "x");
        assert_eq!(free_name(&t.0, "cut.mp4"), t.0.join("cut (3).mp4"));
        assert_eq!(free_name(&t.0, "new.mp4"), t.0.join("new.mp4"));
    }

    #[test]
    fn percent_encoding_matches_a_url() {
        assert_eq!(percent_encoded("my clip.mp4"), "my%20clip.mp4");
    }
}
