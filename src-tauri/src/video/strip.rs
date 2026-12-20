//! The pictures of the footage along the timeline, by the moment of the file they show. The editor asks for
//! the ones on screen at its zoom (`src/components/video/timeline/pictures.ts`), a few at a time, and each is
//! made once and kept outside the project: a file of hours costs what is looked at, not what it lasts.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;

use super::{env, light_copy, media, project, runtime, turns};

/// One request's, so the next one can be about what the user looks at by then.
const MOST: usize = 8;
const TIMEOUT: Duration = Duration::from_secs(60);
/// From this many pixels a second on, an exact picture of the original isn't worth its wait: 8.5 s each in 8K
/// at 60 fps, and 0.7 for its keyframe. In 4K at 24 fps both take the same, so there the keyframe would only
/// be a picture of another moment.
const COSTLY: f64 = 300_000_000.0;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Picture {
    /// None when the file gives none there.
    pub path: Option<String>,
    /// The keyframe before it: the exact one waits for the light copy.
    pub rough: bool,
}

fn costly(asset: &Value) -> bool {
    let of = |key: &str| asset.get(key).and_then(Value::as_f64).unwrap_or(0.0);
    of("width") * of("height") * of("fps") > COSTLY
}

fn name(ms: u32) -> String {
    format!("{ms:09}.jpg")
}

/// What ffmpeg is told to take one picture, as small as the timeline draws it.
fn args(file: &Path, ms: u32, rough: bool, out: &Path) -> Vec<String> {
    let mut args: Vec<String> = ["ffmpeg", "-v", "error", "-threads", "2"]
        .map(String::from)
        .into();
    if rough {
        args.extend(["-skip_frame", "nokey", "-noaccurate_seek"].map(String::from));
    }
    args.extend([
        "-ss".into(),
        format!("{:.3}", f64::from(ms) / 1000.0),
        "-i".into(),
        file.to_string_lossy().into_owned(),
        "-frames:v".into(),
        "1".into(),
        "-vf".into(),
        format!("scale=-2:{}", media::THUMB_HEIGHT),
        "-q:v".into(),
        "5".into(),
        "-y".into(),
        out.to_string_lossy().into_owned(),
    ]);
    args
}

/// The pictures of some moments (ms of the file) of a video, in the same order. With `exact` the original is
/// always read; without it, the heaviest footage gives its keyframes while its light copy is still to come.
pub fn pictures(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    asset_id: &str,
    times: &[u32],
    exact: bool,
) -> Result<Vec<Picture>, String> {
    let dir = project::project_dir(workspace, slug)?;
    let (asset, file) = project::find_asset(&dir, asset_id)?;
    if asset.get("kind").and_then(Value::as_str) != Some("video") {
        return Err(format!("Asset {asset_id:?} is not a video."));
    }
    let times = &times[..times.len().min(MOST)];
    let folder = media::thumbnail_dir(workspace, slug, asset_id, &file)?;
    let light = light_copy::ready(workspace, slug, asset_id, &file);
    let rough = !exact
        && light.is_none()
        && costly(&asset)
        && light_copy::unsettled(workspace, slug, asset_id, &file);
    let (at, near) = (folder.join("at"), folder.join("near"));
    let have = || -> Vec<Picture> {
        times
            .iter()
            .map(|&ms| {
                let exact = Some(at.join(name(ms))).filter(|p| p.is_file());
                let is_rough = exact.is_none();
                let path =
                    exact.or_else(|| Some(near.join(name(ms))).filter(|p| rough && p.is_file()));
                Picture {
                    rough: is_rough && path.is_some(),
                    path: path.map(|p| p.to_string_lossy().into_owned()),
                }
            })
            .collect()
    };
    if have().iter().all(|p| p.path.is_some()) {
        return Ok(have());
    }
    let out = if rough { &near } else { &at };
    fs::create_dir_all(out).map_err(|e| format!("Couldn't create {}: {e}", out.display()))?;
    let tools = runtime::tools_for(app, &dir)?;
    let source = light.as_deref().unwrap_or(&file);
    let ask = turns::Ask {
        job: &format!("strip-{asset_id}"),
        rank: turns::Rank::Now,
        place: String::new(),
        resumes: false,
        stop: &AtomicBool::new(false),
        waits: Arc::new(|| ()),
    };
    turns::run(ask, || {
        for (picture, &ms) in have().iter().zip(times) {
            if picture.path.is_none() {
                take(&tools, source, ms, rough, out)?;
            }
        }
        Ok(())
    })?;
    Ok(have())
}

/// Takes one, under another name until it is whole: one cut short by the app closing would stay for good.
fn take(tools: &Path, file: &Path, ms: u32, rough: bool, out: &Path) -> Result<(), String> {
    let part = out.join(format!("{ms}.part.jpg"));
    // There may be no keyframe to give, and a file can end a little before it says.
    let tries = [(ms, rough), (ms, false), (ms.saturating_sub(1000), false)];
    for (at, rough) in tries.into_iter().skip(usize::from(!rough)) {
        let cmd = env::toolchain().remotion(tools, &args(file, at, rough, &part))?;
        let done = env::run_capture(cmd, TIMEOUT)?;
        if done.ok() && part.is_file() {
            let to: PathBuf = out.join(name(ms));
            return fs::rename(&part, &to)
                .map_err(|e| format!("Couldn't write {}: {e}", to.display()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_is_named_after_its_moment() {
        assert_eq!(name(20_500), "000020500.jpg");
        let said = args(Path::new("a.mp4"), 20_500, false, Path::new("b.jpg")).join(" ");
        // Before `-i`: ffmpeg goes straight there instead of reading the file up to it.
        assert!(said.contains("-ss 20.500 -i a.mp4"));
        assert!(!said.contains("nokey"));
        assert!(args(Path::new("a"), 0, true, Path::new("b")).contains(&"nokey".to_string()));
    }

    #[test]
    fn only_the_heaviest_footage_shows_keyframes_meanwhile() {
        let asset =
            |w: u32, h: u32, fps: f64| serde_json::json!({"width": w, "height": h, "fps": fps});
        assert!(costly(&asset(7680, 4320, 60.0)));
        assert!(costly(&asset(3840, 2160, 59.94)));
        assert!(!costly(&asset(3840, 2160, 29.97)));
        assert!(!costly(&asset(1920, 1080, 60.0)));
        assert!(!costly(&serde_json::json!({})));
    }

    /// Real pictures, against where the file changes colour: `NYXS_VIDEO_TOOLS_RUNTIME` says where
    /// Remotion's package is, as in the other tests that need ffmpeg.
    #[test]
    #[ignore]
    fn each_picture_is_of_its_moment() {
        let tools = PathBuf::from(std::env::var("NYXS_VIDEO_TOOLS_RUNTIME").expect("the runtime"));
        let dir = std::env::temp_dir().join(format!("nyxs-strip-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = PathBuf::from(std::env::var("NYXS_STRIP_FILE").expect("a video"));
        for ms in [0, 16_000, 24_000, 400_000_000] {
            take(&tools, &file, ms, false, &dir).unwrap();
        }
        assert!(dir.join(name(16_000)).is_file());
        assert_ne!(
            fs::read(dir.join(name(16_000))).unwrap(),
            fs::read(dir.join(name(24_000))).unwrap()
        );
        assert!(!dir.join(name(400_000_000)).is_file());
        assert!(!fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().contains("part")));
        let _ = fs::remove_dir_all(&dir);
    }
}
