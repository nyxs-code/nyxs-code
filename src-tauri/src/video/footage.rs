//! Looking inside the project's footage, on this computer (`nyxs/footage.mjs`): where the shots of a file
//! start, and the moments that show what some words say.
//!
//! What is learned is kept by the source file, in `<cache>/footage/`, so every clip of the file shares it
//! and a replaced file starts from nothing: `<asset>-<file>-shots.json` with the stretches looked at, and
//! `<asset>-<file>-<version>.look` with the numbers of what is seen every couple of seconds.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use super::{light_copy, media, models, project, runtime, tools, turns};

/// Under the project's cache.
pub const DIR: &str = "footage";
const SCRIPT: &str = "footage.mjs";
/// Grows when what is kept changes, so the old ones aren't used.
const SHOTS_VERSION: u32 = 1;
const LOOK_VERSION: u32 = 1;
const SHOTS_TIMEOUT: Duration = Duration::from_secs(2 * 60 * 60);
/// Hours of footage on a slow computer.
const LOOK_TIMEOUT: Duration = Duration::from_secs(12 * 60 * 60);
const FIND_TIMEOUT: Duration = Duration::from_secs(3 * 60);
/// Seconds of work for each second of a file, on a middling computer.
const SHOTS_WORK: f64 = 0.05;
const LOOK_WORK: f64 = 0.12;
const SHOTS_SOON: f64 = 15.0;

const VISION: &str = "vision.onnx";
const TEXT: &str = "text.onnx";
const DENSE: &str = "dense.safetensors";
const VOCABULARY: &str = "vocab.txt";
/// CLIP ViT-B/32 (OpenAI, MIT) for the pictures, and the multilingual text network trained to agree with
/// it (Sentence Transformers, Apache-2.0), so the search works in the user's language.
const EYES: models::Model = models::Model {
    folder: "picture-search",
    version: "clip-vit-b32-multilingual-1",
    label: "what looks at the pictures",
    files: &[
        models::ModelFile {
            name: VISION,
            url: "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/onnx/vision_model_quantized.onnx",
            sha256: "583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299",
            size: 89_117_001,
        },
        models::ModelFile {
            name: TEXT,
            url: "https://huggingface.co/sentence-transformers/clip-ViT-B-32-multilingual-v1/resolve/58edf8cada9e398793dca955574a48cbb7f18be2/onnx/model_quint8_avx2.onnx",
            sha256: "fbc8fbeaa5237d96bd1bf430057c70d34de8334a463e933a5faa305f6caeed9c",
            size: 135_377_779,
        },
        models::ModelFile {
            name: DENSE,
            url: "https://huggingface.co/sentence-transformers/clip-ViT-B-32-multilingual-v1/resolve/58edf8cada9e398793dca955574a48cbb7f18be2/2_Dense/model.safetensors",
            sha256: "d12568dc7300970a4d3dbb49068ad16cd89b99840b74b026f8e48071e9414f74",
            size: 1_572_984,
        },
        models::ModelFile {
            name: VOCABULARY,
            url: "https://huggingface.co/sentence-transformers/clip-ViT-B-32-multilingual-v1/resolve/58edf8cada9e398793dca955574a48cbb7f18be2/vocab.txt",
            sha256: "fe0fda7c425b48c516fc8f160d594c8022a0808447475c1a7c6d6479763f310c",
            size: 995_526,
        },
    ],
};

// Work that waits or downloads, to stop it: by itself, with its project or with the app.

struct Running {
    workspace: String,
    slug: String,
    stop: Arc<AtomicBool>,
}

fn running() -> MutexGuard<'static, HashMap<String, Running>> {
    static R: OnceLock<Mutex<HashMap<String, Running>>> = OnceLock::new();
    R.get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// Stops a job that waits or downloads. The script itself is stopped by `tools::cancel`.
pub fn cancel(job: &str) {
    if let Some(r) = running().get(job) {
        r.stop.store(true, Ordering::SeqCst);
    }
}

pub fn shutdown_all() {
    for r in running().values() {
        r.stop.store(true, Ordering::SeqCst);
    }
}

/// The project's folder is going away: its jobs stop, and this waits until nothing holds its files.
pub fn stop(workspace: &str, slug: &str) {
    let mine = || -> Vec<String> {
        running()
            .iter()
            .filter(|(_, r)| r.workspace == workspace && r.slug == slug)
            .map(|(job, _)| job.clone())
            .collect()
    };
    for job in mine() {
        cancel(&job);
        tools::cancel(&job);
    }
    let started = Instant::now();
    while !mine().is_empty() && started.elapsed() < Duration::from_secs(5) {
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// A job on a project, known while it runs.
struct Job<'a> {
    app: &'a AppHandle,
    workspace: &'a str,
    slug: &'a str,
    dir: PathBuf,
    cache: PathBuf,
    id: String,
    stop: Arc<AtomicBool>,
    steps: Arc<turns::Steps>,
}

impl Drop for Job<'_> {
    fn drop(&mut self) {
        running().remove(&self.id);
    }
}

impl<'a> Job<'a> {
    fn start(
        app: &'a AppHandle,
        workspace: &'a str,
        slug: &'a str,
        id: Option<String>,
    ) -> Result<Self, String> {
        let id = id.unwrap_or_else(tools::new_job_id);
        let to = app.clone();
        let job = Self {
            steps: turns::Steps::new(&id, "look", move |p| {
                let _ = to.emit("video-tool-progress", p);
            }),
            app,
            workspace,
            slug,
            dir: project::project_dir(workspace, slug)?,
            cache: project::cache_dir(workspace, slug)?.join(DIR),
            id,
            stop: Arc::new(AtomicBool::new(false)),
        };
        running().insert(
            job.id.clone(),
            Running {
                workspace: workspace.into(),
                slug: slug.into(),
                stop: job.stop.clone(),
            },
        );
        Ok(job)
    }

    fn check(&self) -> Result<(), String> {
        if self.stop.load(Ordering::SeqCst) {
            return Err("Cancelled.".into());
        }
        Ok(())
    }

    /// Runs when its turn comes (`turns.rs`). Stopped for another, it stays where it is: a file is read from its
    /// start, so one that began again would lose what it had read.
    fn in_turn<T>(
        &self,
        rank: turns::Rank,
        work: impl FnMut() -> Result<T, String>,
    ) -> Result<T, String> {
        turns::run(
            turns::Ask {
                job: &self.id,
                rank,
                place: String::new(),
                resumes: false,
                stop: &self.stop,
                waits: self.steps.waits(),
            },
            work,
        )
    }

    fn run(&self, request: Value, timeout: Duration) -> Result<Value, String> {
        let runtime = runtime::ready_dir(self.app)?;
        self.check()?;
        tools::run_task(
            tools::Task {
                runtime: &runtime,
                script: SCRIPT,
                project: &self.dir,
                workspace: self.workspace,
                slug: self.slug,
                job: &self.id,
                request,
                timeout,
            },
            &|p| self.steps.tell(p),
        )
    }

    /// The file to read an asset's pictures from: its light copy has the same ones at the same times, and
    /// is many times faster to read. An HDR original needs its colours brought to a screen's.
    fn source(&self, asset_id: &str, file: &Path, photo: bool) -> Result<Value, String> {
        if photo {
            return Ok(json!({ "file": file.to_string_lossy() }));
        }
        if let Some(light) = light_copy::ready(self.workspace, self.slug, asset_id, file) {
            return Ok(json!({ "file": light.to_string_lossy() }));
        }
        let tools_dir = runtime::tools_for(self.app, &self.dir)?;
        Ok(json!({
            "file": file.to_string_lossy(),
            "hdr": light_copy::to_screen_colors(&tools_dir, file),
        }))
    }
}

// Shots

/// A stretch of a file already looked at, in seconds, and where a new shot starts in it.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
struct Stretch {
    from: f64,
    to: f64,
    cuts: Vec<f64>,
    fades: Vec<f64>,
}

#[derive(Serialize, Deserialize, Default)]
struct ShotsFile {
    version: u32,
    stretches: Vec<Stretch>,
}

/// Where the shots of a stretch of a file start, in seconds of the file.
#[derive(Serialize, Debug, PartialEq)]
pub struct Shots {
    pub cuts: Vec<f64>,
    /// The middle of each fade from one shot to the next.
    pub fades: Vec<f64>,
}

/// Less than half a frame: the clips of an edit are cut by frames.
const CLOSE: f64 = 0.008;

/// What is known of a stretch that another one covers.
fn known(stretches: &[Stretch], from: f64, to: f64) -> Option<Shots> {
    let s = stretches
        .iter()
        .find(|s| s.from <= from + CLOSE && s.to >= to - CLOSE)?;
    let inside = |list: &[f64]| {
        list.iter()
            .copied()
            .filter(|t| *t > from + CLOSE && *t < to - CLOSE)
            .collect()
    };
    Some(Shots {
        cuts: inside(&s.cuts),
        fades: inside(&s.fades),
    })
}

fn read_shots(path: &Path) -> Vec<Stretch> {
    fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice::<ShotsFile>(&b).ok())
        .filter(|f| f.version == SHOTS_VERSION)
        .map(|f| f.stretches)
        .unwrap_or_default()
}

/// With the new stretch, and without the ones it covers.
fn with_stretch(mut all: Vec<Stretch>, new: Stretch) -> Vec<Stretch> {
    all.retain(|s| s.from < new.from - CLOSE || s.to > new.to + CLOSE);
    all.push(new);
    all
}

pub fn shots(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    asset_id: &str,
    from: f64,
    to: f64,
    job: Option<String>,
) -> Result<Shots, String> {
    let job = Job::start(app, workspace, slug, job)?;
    let (asset, file) = project::find_asset(&job.dir, asset_id)?;
    if asset.get("kind").and_then(Value::as_str) != Some("video") {
        return Err(format!("Asset {asset_id:?} isn't a video."));
    }
    let (from, to) = (from.max(0.0), to.max(0.0));
    if to - from < CLOSE {
        return Err("There is no stretch to look at.".into());
    }
    let path = job.cache.join(format!(
        "{}-{}-shots.json",
        media::safe_id(asset_id),
        media::file_key(&file)
    ));
    if let Some(shots) = known(&read_shots(&path), from, to) {
        return Ok(shots);
    }
    let fps = asset
        .get("fps")
        .and_then(Value::as_f64)
        .filter(|f| *f > 0.0)
        .unwrap_or(30.0);
    let mut request = job.source(asset_id, &file, false)?;
    request["task"] = json!("shots");
    request["fps"] = json!(fps.min(120.0));
    request["fromSecs"] = json!(from);
    request["toSecs"] = json!(to);
    let work = (to - from) * SHOTS_WORK;
    // The clip's menu waits for it: what takes seconds goes before anything in the background.
    let rank = if work <= SHOTS_SOON {
        turns::Rank::Now
    } else {
        turns::Rank::for_work(work)
    };
    let done = job.in_turn(rank, || job.run(request.clone(), SHOTS_TIMEOUT))?;
    let times = |k: &str| -> Vec<f64> {
        done.get(k)
            .and_then(Value::as_array)
            .map(|l| l.iter().filter_map(Value::as_f64).collect())
            .unwrap_or_default()
    };
    let new = Stretch {
        from,
        to,
        cuts: times("cuts"),
        fades: times("fades"),
    };
    let stretches = with_stretch(read_shots(&path), new);
    let shots = known(&stretches, from, to).ok_or("The shots couldn't be read.")?;
    fs::create_dir_all(&job.cache)
        .map_err(|e| format!("Couldn't create {}: {e}", job.cache.display()))?;
    project::write_json(
        &path,
        &json!(ShotsFile {
            version: SHOTS_VERSION,
            stretches,
        }),
    )?;
    Ok(shots)
}

// Pictures

/// What there is to search by picture in a project.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Looked {
    /// The megabytes the first search downloads; 0 once they are here.
    pub download_mb: u64,
    /// The files already looked at whole.
    pub ready: Vec<String>,
}

struct Seen {
    id: String,
    file: PathBuf,
    photo: bool,
    secs: f64,
    /// Where its numbers are or will be.
    out: PathBuf,
}

impl Seen {
    fn is_ready(&self) -> bool {
        let note = PathBuf::from(format!("{}.json", self.out.to_string_lossy()));
        fs::read(note)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .is_some_and(|v| v.get("done") == Some(&json!(true)))
    }
}

/// The project's videos and photos that are on the disk.
fn seen(dir: &Path, cache: &Path) -> Result<Vec<Seen>, String> {
    let timeline = project::read_timeline_value(dir)?;
    let assets = timeline
        .get("assets")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(assets
        .iter()
        .filter_map(|a| {
            let id = a.get("id")?.as_str()?;
            let kind = a.get("kind")?.as_str()?;
            if kind != "video" && kind != "image" {
                return None;
            }
            let (_, file) = project::find_asset(dir, id).ok()?;
            // An SVG is a drawing the bundled ffmpeg can't read.
            let drawing = file
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("svg"));
            if drawing || !file.is_file() {
                return None;
            }
            let frames = a.get("durationInFrames").and_then(Value::as_f64);
            let fps = a.get("fps").and_then(Value::as_f64).filter(|f| *f > 0.0);
            let out = cache.join(format!(
                "{}-{}-{LOOK_VERSION}.look",
                media::safe_id(id),
                media::file_key(&file)
            ));
            Some(Seen {
                id: id.to_string(),
                photo: kind == "image",
                secs: frames.unwrap_or(0.0) / fps.unwrap_or(30.0),
                file,
                out,
            })
        })
        .collect())
}

pub fn status(workspace: &str, slug: &str) -> Result<Looked, String> {
    let dir = project::project_dir(workspace, slug)?;
    let cache = project::cache_dir(workspace, slug)?.join(DIR);
    Ok(Looked {
        download_mb: models::to_download(&EYES),
        ready: seen(&dir, &cache)?
            .into_iter()
            .filter(Seen::is_ready)
            .map(|s| s.id)
            .collect(),
    })
}

/// The models, or an error that says what they weigh when nobody accepted downloading them.
fn eyes(job: &Job, download: bool) -> Result<Value, String> {
    let missing = models::to_download(&EYES);
    if missing > 0 && !download {
        // The editor reads the number from here to ask (`EyesNeedDownload` in pictureSearch.ts).
        return Err(format!(
            "What looks at the pictures isn't on this computer ({missing} MB to download)."
        ));
    }
    let ready = models::ensure(&EYES, &job.stop, &|p| {
        job.steps.tell(tools::ToolProgress {
            job_id: job.id.clone(),
            stage: "download".into(),
            progress: Some(p),
            ..Default::default()
        })
    })?;
    let at = |name: &str| ready.dir.join(name).to_string_lossy().into_owned();
    Ok(json!({
        "ortDir": ready.ort.to_string_lossy(),
        "vision": at(VISION),
        "text": at(TEXT),
        "dense": at(DENSE),
        "vocabulary": at(VOCABULARY),
    }))
}

/// Looks at the files nobody has looked at yet (`only`, at those), when its turn comes.
/// Answers the ones that couldn't be read: `{failed: [{id, error}]}`.
pub fn look(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    only: Option<Vec<String>>,
    job: Option<String>,
    download: bool,
) -> Result<Value, String> {
    let job = Job::start(app, workspace, slug, job)?;
    let wanted = || -> Result<Vec<Seen>, String> {
        Ok(seen(&job.dir, &job.cache)?
            .into_iter()
            .filter(|s| only.as_ref().is_none_or(|ids| ids.contains(&s.id)) && !s.is_ready())
            .collect())
    };
    let secs: f64 = wanted()?.iter().map(|s| s.secs).sum();
    job.in_turn(turns::Rank::for_work(secs * LOOK_WORK), || {
        look_now(&job, wanted()?, download)
    })
}

fn look_now(job: &Job, wanted: Vec<Seen>, download: bool) -> Result<Value, String> {
    if wanted.is_empty() {
        return Ok(json!({ "failed": [] }));
    }
    let mut request = eyes(job, download)?;
    let mut items = Vec::new();
    for s in &wanted {
        let mut item = job.source(&s.id, &s.file, s.photo)?;
        item["id"] = json!(s.id);
        item["photo"] = json!(s.photo);
        item["secs"] = json!(s.secs);
        item["out"] = json!(s.out.to_string_lossy());
        items.push(item);
    }
    request["task"] = json!("look");
    request["items"] = json!(items);
    let done = job.run(request, LOOK_TIMEOUT)?;
    Ok(json!({ "failed": done.get("failed") }))
}

/// The moments most like the words, among the files already looked at: `[{id, secs, score}]`.
pub fn find(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    words: &str,
    job: Option<String>,
) -> Result<Value, String> {
    let words = words.trim();
    if words.is_empty() {
        return Err("There is nothing to look for.".into());
    }
    let job = Job::start(app, workspace, slug, job)?;
    let items: Vec<Value> = seen(&job.dir, &job.cache)?
        .into_iter()
        .filter(|s| s.out.is_file())
        .map(|s| json!({ "id": s.id, "out": s.out.to_string_lossy() }))
        .collect();
    if items.is_empty() {
        return Ok(json!([]));
    }
    let mut request = eyes(&job, false)?;
    request["task"] = json!("find");
    request["words"] = json!(words);
    request["items"] = json!(items);
    let done = job.in_turn(turns::Rank::Now, || job.run(request.clone(), FIND_TIMEOUT))?;
    Ok(done.get("moments").cloned().unwrap_or_else(|| json!([])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stretch(from: f64, to: f64, cuts: &[f64]) -> Stretch {
        Stretch {
            from,
            to,
            cuts: cuts.to_vec(),
            fades: vec![],
        }
    }

    #[test]
    fn a_stretch_inside_another_isnt_looked_at_again() {
        let all = with_stretch(vec![], stretch(10.0, 40.0, &[15.0, 22.0, 38.0]));
        let inside = known(&all, 14.0, 38.0).unwrap();
        // A cut where the clip starts or ends isn't one of its cuts.
        assert_eq!(inside.cuts, [15.0, 22.0]);
        assert_eq!(known(&all, 15.0, 23.0).unwrap().cuts, [22.0]);
        assert!(known(&all, 9.0, 20.0).is_none());
        assert!(known(&all, 39.0, 41.0).is_none());
    }

    #[test]
    fn a_longer_stretch_takes_the_place_of_the_ones_it_covers() {
        let all = with_stretch(vec![stretch(5.0, 9.0, &[7.0])], stretch(20.0, 30.0, &[]));
        assert_eq!(all.len(), 2);
        let all = with_stretch(all, stretch(0.0, 10.0, &[7.0]));
        assert_eq!(all.len(), 2);
        assert_eq!(known(&all, 5.0, 9.0).unwrap().cuts, [7.0]);
    }

    #[test]
    fn only_files_on_the_disk_are_looked_at() {
        let root = std::env::temp_dir().join(media::new_id("nyxs-footage"));
        let media_dir = root.join("media");
        fs::create_dir_all(&media_dir).unwrap();
        for f in ["a.mp4", "b.svg", "c.png", "d.wav"] {
            fs::write(media_dir.join(f), "x").unwrap();
        }
        let asset = |id: &str, kind: &str| json!({ "id": id, "kind": kind, "src": format!("media/{id}"), "name": id, "fps": 25, "durationInFrames": 50 });
        let timeline = json!({ "version": 1, "compositions": [], "assets": [
            asset("a.mp4", "video"), asset("b.svg", "image"), asset("c.png", "image"), asset("d.wav", "audio"), asset("gone.mp4", "video"),
        ] });
        fs::write(root.join("timeline.json"), timeline.to_string()).unwrap();
        let cache = root.join("cache");
        let list = seen(&root, &cache).unwrap();
        let ids: Vec<&str> = list.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, ["a.mp4", "c.png"]);
        assert_eq!(list[0].secs, 2.0);
        assert!(list[1].photo);
        assert!(!list[0].is_ready());
        fs::create_dir_all(&cache).unwrap();
        let note = format!("{}.json", list[0].out.to_string_lossy());
        fs::write(&note, r#"{"done":false,"times":[0]}"#).unwrap();
        assert!(!list[0].is_ready());
        fs::write(&note, r#"{"done":true,"times":[0]}"#).unwrap();
        assert!(list[0].is_ready());
        let _ = fs::remove_dir_all(&root);
    }
}
