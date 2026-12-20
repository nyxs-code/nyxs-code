//! What the user records in the editor: their voice, the screen or the camera. It reaches the disk a
//! second at a time, so a crash or a power cut loses only the last moment; when it ends it becomes a
//! normal file of the project's `media/`. What was left unfinished stays until the user takes it back or
//! drops it.
//!
//! `~/.nyxs/projects/<project>/video-recordings/<slug>/<id>/`, apart from the video's cache: that one is
//! cleared, since everything else in it can be made again (`kept.rs`).

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::{env, kept, media, project, runtime};
use crate::error::CmdError;

const META: &str = "recording.json";
/// Packing hours of it: the picture is only copied.
const PACK_TIMEOUT: Duration = Duration::from_secs(30 * 60);

const MB: u64 = 1024 * 1024;
/// Free space to start with.
const NEEDS: u64 = 500 * MB;
/// What has to be left once the finished file is made, beside the pieces it is made from.
const FULL: u64 = 300 * MB;
const LOW: u64 = 1024 * MB;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Voice,
    Screen,
    Camera,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Voice => "voice",
            Kind::Screen => "screen",
            Kind::Camera => "camera",
        }
    }
}

/// What has to be known to finish a recording, also by another run of the app.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub kind: Kind,
    /// `pcm` (a voice: one channel of 16-bit samples), `mp4` or `webm`.
    pub format: String,
    /// Samples per second of a voice.
    #[serde(default)]
    pub rate: u32,
    /// When it began, in ms since 1970.
    pub started: u64,
    /// Where a voice goes.
    #[serde(default)]
    pub composition_id: Option<String>,
    #[serde(default)]
    pub frame: u64,
    /// The samples from before `frame` was on screen, which aren't part of it.
    #[serde(default)]
    pub skip: u64,
}

impl Info {
    fn check(&self) -> Result<(), String> {
        let ok = match self.kind {
            Kind::Voice => self.format == "pcm" && (8_000..=192_000).contains(&self.rate),
            _ => self.format == "mp4" || self.format == "webm",
        };
        ok.then_some(())
            .ok_or_else(|| format!("A {} can't be kept as {}.", self.kind.name(), self.format))
    }

    fn data(&self, dir: &Path) -> PathBuf {
        dir.join(format!("data.{}", self.format))
    }
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Space {
    Fine,
    Low,
    /// No more should be written: what is left is for finishing the file.
    Full,
}

/// How the disk is for a recording of `size` bytes so far. The finished file is as big as a video's
/// pieces, and far smaller than a voice's.
fn space(kind: Kind, size: u64, free: u64) -> Space {
    let finished = if kind == Kind::Voice { size / 3 } else { size };
    match free.saturating_sub(finished) {
        left if left < FULL => Space::Full,
        left if left < LOW => Space::Low,
        _ => Space::Fine,
    }
}

/// A recording that was never finished.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Left {
    pub id: String,
    pub kind: Kind,
    pub started: u64,
    pub secs: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Finished {
    pub asset: media::Asset,
    pub info: Info,
}

fn root(workspace: &str) -> Result<PathBuf, String> {
    crate::project_paths::project_feature_dir(workspace, "video-recordings")
        .ok_or_else(|| "Couldn't find the home folder for the recordings.".to_string())
}

fn folder(workspace: &str, slug: &str) -> Result<PathBuf, String> {
    project::check_workspace(workspace)?;
    project::check_slug(slug)?;
    Ok(root(workspace)?.join(slug))
}

// The video's own folder: deleted, renamed, back from the trash.

/// Never removed on a failure: nobody can record it again.
pub fn set_aside(workspace: &str, slug: &str) {
    let Ok(dir) = folder(workspace, slug) else {
        return;
    };
    // Nothing in it: there is nothing to keep.
    if fs::remove_dir(&dir).is_ok() {
        return;
    }
    if let Err(e) = kept::put_aside(&dir) {
        log::warn!("video: couldn't put {} aside: {e}", dir.display());
    }
}

pub fn renamed(workspace: &str, from: &str, to: &str) {
    let (Ok(old), Ok(new)) = (folder(workspace, from), folder(workspace, to)) else {
        return;
    };
    set_aside(workspace, to);
    if old.is_dir() {
        if let Err(e) = fs::rename(&old, &new) {
            log::warn!("video: the recordings of {from} stay behind: {e}");
        }
    }
}

/// A video came back from the trash: so do the recordings put aside with its history, at `deleted`.
pub fn bring_back(workspace: &str, slug: &str, deleted: u64) {
    let (Ok(root), Ok(dir)) = (root(workspace), folder(workspace, slug)) else {
        return;
    };
    let same_moment = |at: u64| at.abs_diff(deleted) < 60_000;
    let found = kept::aside(&root)
        .into_iter()
        .find(|(_, s, at)| s == slug && same_moment(*at));
    if let Some((path, _, _)) = found.filter(|_| !dir.exists()) {
        if let Err(e) = fs::rename(&path, &dir) {
            log::warn!("video: couldn't bring {} back: {e}", path.display());
        }
    }
}

/// The folder of a recording: its id comes back from the page, so it has to be one of ours.
fn own_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    let ours = id.starts_with("rec-") && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    let dir = root.join(id);
    if !ours || !dir.is_dir() {
        return Err("That recording is no longer there.".into());
    }
    Ok(dir)
}

fn read_info(dir: &Path) -> Result<Info, String> {
    let text = fs::read(dir.join(META)).map_err(|e| format!("Couldn't read the recording: {e}"))?;
    serde_json::from_slice(&text).map_err(|e| format!("The recording's notes are damaged: {e}"))
}

fn write_info(dir: &Path, info: &Info) -> Result<(), String> {
    let text = serde_json::to_vec(info).map_err(|e| e.to_string())?;
    crate::agent::text_io::write_atomic(&dir.join(META), &text)
        .map_err(|e| format!("Couldn't write the recording's notes: {e}"))
}

fn begin(root: &Path, info: &Info, free: Option<u64>) -> Result<String, String> {
    info.check()?;
    if free.is_some_and(|f| f < NEEDS) {
        return Err("DISK_FULL".into());
    }
    let id = media::new_id("rec");
    let dir = root.join(&id);
    fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    fs::File::create(info.data(&dir)).map_err(|e| format!("Couldn't start the recording: {e}"))?;
    write_info(&dir, info)?;
    Ok(id)
}

/// Gets a recording ready to receive its pieces, and answers its id.
pub fn start(workspace: &str, slug: &str, info: &Info) -> Result<String, String> {
    let root = folder(workspace, slug)?;
    fs::create_dir_all(&root).map_err(|e| format!("Couldn't create {}: {e}", root.display()))?;
    begin(&root, info, free_space(&root))
}

/// Adds a piece at the end.
pub fn write(workspace: &str, slug: &str, id: &str, bytes: &[u8]) -> Result<Space, String> {
    let dir = own_dir(&folder(workspace, slug)?, id)?;
    let info = read_info(&dir)?;
    let mut file = fs::OpenOptions::new()
        .append(true)
        .open(info.data(&dir))
        .map_err(|e| format!("Couldn't open the recording: {e}"))?;
    file.write_all(bytes)
        .map_err(|e| format!("Couldn't write the recording: {e}"))?;
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    Ok(free_space(&dir).map_or(Space::Fine, |free| space(info.kind, size, free)))
}

/// Where a voice starts, known once the video plays.
pub fn note(workspace: &str, slug: &str, id: &str, frame: u64, skip: u64) -> Result<(), String> {
    let dir = own_dir(&folder(workspace, slug)?, id)?;
    let info = read_info(&dir)?;
    write_info(
        &dir,
        &Info {
            frame,
            skip,
            ..info
        },
    )
}

pub fn discard(workspace: &str, slug: &str, id: &str) -> Result<(), String> {
    let dir = own_dir(&folder(workspace, slug)?, id)?;
    fs::remove_dir_all(&dir).map_err(|e| format!("Couldn't remove the recording: {e}"))
}

fn left_in(root: &Path, live: Option<&str>) -> Vec<Left> {
    let mut out: Vec<Left> = fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let id = e.file_name().to_string_lossy().into_owned();
            let dir = own_dir(root, &id).ok().filter(|_| live != Some(&id))?;
            let info = read_info(&dir).ok()?;
            let data = fs::metadata(info.data(&dir)).ok()?;
            let secs = if info.kind == Kind::Voice {
                (data.len() / 2).saturating_sub(info.skip) as f64 / f64::from(info.rate.max(1))
            } else {
                let end = data.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
                (end.as_millis() as f64 - info.started as f64).max(0.0) / 1000.0
            };
            // Closed before anything was said: there is nothing to take back.
            if data.len() == 0 || secs < 0.5 {
                let _ = fs::remove_dir_all(&dir);
                return None;
            }
            Some(Left {
                id,
                kind: info.kind,
                started: info.started,
                secs,
            })
        })
        .collect();
    out.sort_by_key(|l| std::cmp::Reverse(l.started));
    out
}

/// The recordings never finished, the newest first; not the one being made (`live`).
pub fn left(workspace: &str, slug: &str, live: Option<&str>) -> Result<Vec<Left>, String> {
    kept::forget_deleted(&root(workspace)?, kept::now_ms());
    Ok(left_in(&folder(workspace, slug)?, live))
}

/// What ffmpeg needs to turn the pieces into `out`. A voice has the same sound in both channels: other
/// programs lower one that comes alone.
fn pack_args(info: &Info, data: &Path, out: &Path) -> Vec<String> {
    let mut args: Vec<String> = ["ffmpeg", "-v", "error", "-y"].map(String::from).to_vec();
    let path = |p: &Path| p.to_string_lossy().into_owned();
    if info.kind == Kind::Voice {
        let rate = info.rate.to_string();
        let skip = (info.skip * 2).to_string();
        args.extend(
            [
                "-skip_initial_bytes",
                &skip,
                "-f",
                "s16le",
                "-ar",
                &rate,
                "-ac",
                "1",
                "-i",
            ]
            .map(String::from),
        );
        args.push(path(data));
        args.extend(
            [
                "-af",
                "pan=stereo|c0=c0|c1=c0",
                "-c:a",
                "libfdk_aac",
                "-b:a",
                "192k",
            ]
            .map(String::from),
        );
    } else {
        args.extend(["-i".into(), path(data), "-c".into(), "copy".into()]);
    }
    if info.format != "webm" {
        // Said, since the runtime's ffmpeg doesn't know an `.m4a` by its name.
        args.extend(["-movflags", "+faststart", "-f", "mp4"].map(String::from));
    }
    args.push(path(out));
    args
}

/// Makes the recording a file of the project and describes it. Its pieces go only once that is done,
/// so a failure leaves it to be taken back.
pub fn finish(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    id: &str,
) -> Result<Finished, CmdError> {
    let dir = own_dir(&folder(workspace, slug)?, id)?;
    let info = read_info(&dir)?;
    info.check()?;
    let project = project::project_dir(workspace, slug)?;
    let tools = runtime::tools_for(app, &project)?;
    let ext = match info.format.as_str() {
        "pcm" => "m4a",
        f => f,
    };
    let packed = dir.join(format!("packed.{ext}"));
    let args = pack_args(&info, &info.data(&dir), &packed);
    let done = env::run_capture(env::toolchain().remotion(&tools, &args)?, PACK_TIMEOUT)?;
    if !done.ok() {
        return Err(format!("The recording couldn't be saved: {}", done.tail()).into());
    }
    let folder = project::media_base(&project).join("media");
    fs::create_dir_all(&folder)
        .map_err(|e| format!("Couldn't create {}: {e}", folder.display()))?;
    let file = folder.join(media::dedupe_file(
        &folder,
        &format!("{}.{ext}", info.kind.name()),
    ));
    // Whole or not at all: the editor watches that folder and takes what appears in it.
    if fs::rename(&packed, &file).is_err() {
        fs::copy(&packed, &file).map_err(|e| format!("Couldn't save {}: {e}", file.display()))?;
    }
    let asset = media::import(app, workspace, slug, &[file.to_string_lossy().into_owned()])?
        .pop()
        .ok_or_else(|| "The recording couldn't be read.".to_string())?;
    if let Err(e) = fs::remove_dir_all(&dir) {
        log::info!("video: couldn't remove {}: {e}", dir.display());
    }
    Ok(Finished { asset, info })
}

/// The bytes free for the user where `path` is; None when the system doesn't say.
#[cfg(windows)]
fn free_space(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0u64;
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(free)
}

#[cfg(unix)]
fn free_space(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    let ok = unsafe { libc::statvfs(path.as_ptr(), &mut stat) } == 0;
    // Their types differ between systems.
    #[allow(clippy::unnecessary_cast)]
    ok.then(|| (stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn temp() -> Temp {
        let dir = std::env::temp_dir().join(media::new_id("nyxs-recording"));
        fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }

    fn voice() -> Info {
        Info {
            kind: Kind::Voice,
            format: "pcm".into(),
            rate: 48_000,
            started: 1_000,
            composition_id: Some("Main".into()),
            frame: 30,
            skip: 0,
        }
    }

    #[test]
    fn finds_what_a_crash_left_but_not_what_is_being_recorded() {
        let t = temp();
        let id = begin(&t.0, &voice(), Some(NEEDS)).unwrap();
        let dir = own_dir(&t.0, &id).unwrap();
        fs::write(voice().data(&dir), vec![0u8; 2 * 48_000 * 3]).unwrap();
        write_info(
            &dir,
            &Info {
                skip: 48_000,
                ..voice()
            },
        )
        .unwrap();
        let later = begin(
            &t.0,
            &Info {
                started: 2_000,
                ..voice()
            },
            None,
        )
        .unwrap();
        fs::write(
            voice().data(&own_dir(&t.0, &later).unwrap()),
            vec![0u8; 96_000],
        )
        .unwrap();
        let found = left_in(&t.0, None);
        assert_eq!(
            found
                .iter()
                .map(|l| (l.id.as_str(), l.secs))
                .collect::<Vec<_>>(),
            [(later.as_str(), 1.0), (id.as_str(), 2.0)]
        );
        assert_eq!(left_in(&t.0, Some(&later)).len(), 1);
        // One closed before a word was said goes by itself.
        let empty = begin(&t.0, &voice(), None).unwrap();
        assert_eq!(left_in(&t.0, None).len(), 2);
        assert!(own_dir(&t.0, &empty).is_err());
    }

    #[test]
    fn follows_the_video_and_waits_a_month_if_it_is_deleted() {
        std::env::set_var(
            "NYXS_PROJECTS_ROOT",
            std::env::temp_dir().join("nyxs-test-projects"),
        );
        let t = temp();
        let ws = t.0.to_string_lossy().into_owned();
        let video = |slug: &str| {
            let dir = t.0.join("videos").join(slug);
            fs::create_dir_all(dir.join("media")).unwrap();
            fs::write(dir.join(project::TIMELINE), r#"{"compositions":[]}"#).unwrap();
        };
        video("trip");
        let id = start(&ws, "trip", &voice()).unwrap();
        write(&ws, "trip", &id, &[1u8; 96_000]).unwrap();
        let ids = |slug: &str| -> Vec<String> {
            left(&ws, slug, None)
                .unwrap()
                .into_iter()
                .map(|l| l.id)
                .collect()
        };

        // The cache goes, the recording doesn't.
        let cache = project::cache_dir(&ws, "trip").unwrap();
        fs::create_dir_all(&cache).unwrap();
        crate::video::manage::rename(&ws, "trip", "North").unwrap();
        assert_eq!(ids("north"), [id.as_str()]);
        assert!(ids("trip").is_empty());

        kept::video_gone(&ws, "north");
        assert!(ids("north").is_empty());
        // Another video with its name doesn't get it; the same one, back with its history, does.
        bring_back(&ws, "north", 5);
        assert!(ids("north").is_empty());
        let root = root(&ws).unwrap();
        let at = kept::aside(&root)[0].2;
        bring_back(&ws, "north", at + 40);
        assert_eq!(ids("north"), [id]);

        kept::video_gone(&ws, "north");
        let month = kept::DELETED_KEEP.as_millis() as u64;
        kept::forget_deleted(&root, at + month - 1_000);
        assert_eq!(kept::aside(&root).len(), 1);
        kept::forget_deleted(&root, kept::now_ms() + month + 1_000);
        assert!(kept::aside(&root).is_empty());
    }

    #[test]
    fn keeps_room_for_the_finished_file() {
        assert_eq!(space(Kind::Screen, 0, 2_000 * MB), Space::Fine);
        assert_eq!(space(Kind::Screen, 1_200 * MB, 2_000 * MB), Space::Low);
        assert_eq!(space(Kind::Screen, 1_800 * MB, 2_000 * MB), Space::Full);
        assert_eq!(space(Kind::Voice, 1_800 * MB, 2_000 * MB), Space::Fine);
        assert_eq!(space(Kind::Voice, 0, 10 * MB), Space::Full);
        let t = temp();
        assert_eq!(
            begin(&t.0, &voice(), Some(NEEDS - 1)).unwrap_err(),
            "DISK_FULL"
        );
        assert!(free_space(&t.0).unwrap() > 0);
    }

    #[test]
    fn takes_only_its_own_ids_and_formats() {
        let t = temp();
        fs::create_dir_all(t.0.join("other")).unwrap();
        for id in ["other", "..", "rec-../other", "rec-nope"] {
            assert!(own_dir(&t.0, id).is_err(), "{id}");
        }
        let bad = Info {
            format: "exe".into(),
            kind: Kind::Screen,
            ..voice()
        };
        assert!(begin(&t.0, &bad, None).is_err());
    }

    #[test]
    fn drops_what_was_heard_before_the_video_started() {
        let args = pack_args(
            &Info {
                skip: 1_500,
                ..voice()
            },
            Path::new("data.pcm"),
            Path::new("packed.m4a"),
        );
        let at = |flag: &str| &args[args.iter().position(|a| a == flag).unwrap() + 1];
        assert_eq!(at("-skip_initial_bytes"), "3000");
        assert_eq!(at("-af"), "pan=stereo|c0=c0|c1=c0");
    }
}
