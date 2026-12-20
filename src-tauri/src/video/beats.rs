//! The beats of a song, to see them over its clip and cut a video to them. `nyxs/beats.mjs` finds them
//! with a small network or, without it, by the app's own ear; here they are kept by source file, in
//! `<cache>/beats/<asset>-<file>/<network|ear>.json`, so each song is listened to once.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use super::{media, models, project, runtime, sound, sound_format, tools, turns};

/// Under the project's cache.
pub const DIR: &str = "beats";
const SCRIPT: &str = "beats.mjs";
/// An hour and a half of music on a slow computer.
const TIMEOUT: Duration = Duration::from_secs(40 * 60);

const FINDER_FILE: &str = "beat_this_small0.onnx";
/// Beat This! "small0" (CPJKU, MIT; code and weights) as one ONNX graph. Its weights were compared with
/// the authors' own file: the same, with each normalization folded into its convolution.
const FINDER: models::Model = models::Model {
    folder: "beat-finder",
    version: "beat-this-small0-1",
    label: "the beat finder",
    files: &[models::ModelFile {
        name: FINDER_FILE,
        url: "https://huggingface.co/ashudesai/songbird-models/resolve/813eff2f8a91c564783f6194b062ade2b46a3ed6/small0-v2.onnx",
        sha256: "1138c0f1ff13b392accc703819fc85044a2a3cfe5bfc5b68a42ef6287e546354",
        size: 10_499_000,
    }],
};

/// Who finds them.
#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum By {
    Network,
    Ear,
    /// What is kept, or the best that can be had without asking for a download.
    Any,
}

impl By {
    fn name(self) -> &'static str {
        match self {
            By::Network => "network",
            _ => "ear",
        }
    }
}

fn folder(cache: &Path, asset_id: &str, file: &Path) -> PathBuf {
    cache.join(DIR).join(format!(
        "{}-{}",
        media::safe_id(asset_id),
        media::file_key(file)
    ))
}

fn kept(dir: &Path, by: By) -> Option<Value> {
    let read = |by: By| -> Option<Value> {
        let song: Value =
            serde_json::from_slice(&fs::read(dir.join(format!("{}.json", by.name()))).ok()?)
                .ok()?;
        song.get("beats")?.as_array()?;
        Some(song)
    };
    match by {
        By::Any => read(By::Network).or_else(|| read(By::Ear)),
        by => read(by),
    }
}

/// The megabytes the first search downloads; 0 once they are here.
pub fn finder_download_mb() -> u64 {
    models::to_download(&FINDER)
}

/// The beats of an asset's sound: `{bpm, meter, beats, places, clear, by}` (`SongBeats` in beats.ts). None
/// when `only_kept` and nobody looked for them yet. Without `download`, the network fails on a computer
/// that doesn't have it, saying what it weighs.
#[allow(clippy::too_many_arguments)]
pub fn find(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    asset_id: &str,
    by: By,
    download: bool,
    only_kept: bool,
    job: Option<String>,
) -> Result<Option<Value>, String> {
    let project = project::project_dir(workspace, slug)?;
    let (asset, file) = project::find_asset(&project, asset_id)?;
    if !matches!(
        asset.get("kind").and_then(Value::as_str),
        Some("video" | "audio")
    ) {
        return Err(format!("Asset {asset_id:?} has no sound."));
    }
    let dir = folder(&project::cache_dir(workspace, slug)?, asset_id, &file);
    if let Some(song) = kept(&dir, by) {
        return Ok(Some(song));
    }
    if only_kept {
        return Ok(None);
    }
    let missing = finder_download_mb();
    let by = match by {
        By::Any if missing == 0 => By::Network,
        By::Any => By::Ear,
        by => by,
    };
    if by == By::Network && missing > 0 && !download {
        return Err(format!(
            "The beat finder isn't on this computer ({missing} MB to download)."
        ));
    }
    sound_format::check(&runtime::tools_for(app, &project)?, &asset, &file)?;
    let job = job.unwrap_or_else(tools::new_job_id);
    let to = app.clone();
    let steps = turns::Steps::new(&job, "beats", move |p| {
        let _ = to.emit("video-tool-progress", p);
    });
    let turn = sound::Turn {
        job: &job,
        rank: turns::Rank::Short,
        place: &dir,
        resumes: false,
        steps: &steps,
    };
    sound::in_turn(turn, |stop| {
        // Another clip of the same song may have asked for it meanwhile.
        if let Some(song) = kept(&dir, by) {
            return Ok(Some(song));
        }
        let mut request = json!({ "file": file.to_string_lossy() });
        if by == By::Network {
            let ready = models::ensure(&FINDER, stop, &|p| {
                steps.tell(tools::ToolProgress {
                    job_id: job.clone(),
                    stage: "download".into(),
                    progress: Some(p),
                    ..Default::default()
                })
            })?;
            request["model"] = json!(ready.dir.join(FINDER_FILE).to_string_lossy());
            request["ortDir"] = json!(ready.ort.to_string_lossy());
        }
        let runtime = runtime::ready_dir(app)?;
        if stop.load(Ordering::SeqCst) {
            return Err("Cancelled.".into());
        }
        let mut song = tools::run_task(
            tools::Task {
                runtime: &runtime,
                script: SCRIPT,
                project: &project,
                workspace,
                slug,
                job: &job,
                request,
                timeout: TIMEOUT,
            },
            &|p| steps.tell(p),
        )?;
        if let Some(map) = song.as_object_mut() {
            map.remove("type");
            map.remove("elapsedMs");
            map.insert("by".into(), json!(by.name()));
        }
        fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
        project::write_json(&dir.join(format!("{}.json", by.name())), &song)?;
        Ok(Some(song))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_what_each_finder_heard_and_prefers_the_network() {
        let dir = std::env::temp_dir().join(media::new_id("nyxs-beats"));
        fs::create_dir_all(&dir).unwrap();
        assert!(kept(&dir, By::Any).is_none());
        let put = |name: &str, v: Value| project::write_json(&dir.join(name), &v).unwrap();
        put("ear.json", json!({ "beats": [1.0], "by": "ear" }));
        assert_eq!(kept(&dir, By::Any).unwrap()["by"], "ear");
        assert!(kept(&dir, By::Network).is_none());
        put("network.json", json!({ "beats": [1.0], "by": "network" }));
        assert_eq!(kept(&dir, By::Any).unwrap()["by"], "network");
        assert_eq!(kept(&dir, By::Ear).unwrap()["by"], "ear");
        // Half a file is none.
        fs::write(dir.join("network.json"), "{\"bpm\": 1").unwrap();
        assert_eq!(kept(&dir, By::Any).unwrap()["by"], "ear");
        let _ = fs::remove_dir_all(&dir);
    }
}
