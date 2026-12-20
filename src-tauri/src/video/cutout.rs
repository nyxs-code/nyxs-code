//! The people of a video or a photo without what is behind them (`cutout` and `behindPeople` in the
//! timeline). `nyxs/cutout.mjs` makes them; here is what to make, where it is kept and when it is ready.
//!
//! Kept by the source file, in `<cache>/cutout/<asset>-<file>-<version>-<side>/`: each stretch of 4 s the
//! network looked at (`blocks/`), once whatever the clips ask for, and a video put together from them at the
//! file's own times, with the picture above and its matte below. A job that is stopped keeps the blocks it
//! finished. The original is never touched.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use super::{light_copy, media, models, project, runtime, tools, turns};

/// Under the project's cache, and the player server's address for it.
pub const DIR: &str = "cutout";
const SCRIPT: &str = "cutout.mjs";
/// `BLOCK_SECS` in cutout.mjs.
const BLOCK_SECS: f64 = 4.0;
/// Grows when what is kept changes, so the old ones aren't used.
const VERSION: u32 = 1;
/// A long video on a slow computer can take all night.
const TIMEOUT: Duration = Duration::from_secs(12 * 60 * 60);
/// The player may still have the one before open.
const KEEP_PACKS: usize = 2;

const MATTE_FILE: &str = "ppmattingv2-human.onnx";
/// PP-MattingV2 for people (PaddleSeg, Apache-2.0) as an ONNX graph: its weights are byte for byte the
/// ones PaddleSeg publishes.
const MATTE: models::Model = models::Model {
    folder: "people-cutout",
    version: "ppmattingv2-1",
    label: "what finds the people",
    files: &[models::ModelFile {
        name: MATTE_FILE,
        url: "https://huggingface.co/t04glovern/ppmattingv2-human-onnx/resolve/4bf7a0e78b8bd81d1c3e6560a1471d91251374c1/model.onnx",
        sha256: "dd92d01d9696352ad5036f7f9a4c8515cb7de552f2580e29b3556cf5b9f04cc5",
        size: 35_947_281,
    }],
};

/// A stretch of a file, in seconds.
pub type Span = [f64; 2];

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Source {
    pub path: String,
    /// Its address on the project's player server.
    pub url: String,
    /// The stretches of the file that were looked at.
    pub spans: Vec<Span>,
    /// The picture's size; the file is twice as high.
    pub width: u32,
    pub height: u32,
}

/// By asset id, as the engine takes them.
pub type Sources = BTreeMap<String, Source>;

/// What there is for a project, and what is still to be downloaded before making more.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Ready {
    pub sources: Sources,
    pub download_mb: u64,
}

fn blocks_of(spans: &[Span]) -> BTreeSet<u32> {
    let mut out = BTreeSet::new();
    for [from, to] in spans {
        let first = (from.max(0.0) / BLOCK_SECS + 1e-9).floor() as u32;
        // What ends right where a block does doesn't need the next one.
        let last = (to.max(0.0) / BLOCK_SECS - 1e-6).floor() as u32;
        out.extend(first..=last.max(first));
    }
    out
}

/// The blocks as stretches of seconds, together where they touch.
fn spans_of(blocks: &BTreeSet<u32>) -> Vec<Span> {
    let mut out: Vec<Span> = Vec::new();
    for b in blocks {
        let (from, to) = (f64::from(*b) * BLOCK_SECS, f64::from(*b + 1) * BLOCK_SECS);
        match out.last_mut() {
            Some(last) if last[1] == from => last[1] = to,
            _ => out.push([from, to]),
        }
    }
    out
}

fn covers(spans: &[Span], blocks: &BTreeSet<u32>) -> bool {
    spans_of(blocks)
        .iter()
        .all(|want| spans.iter().any(|s| s[0] <= want[0] && s[1] >= want[1]))
}

/// Another file, or the same one changed, has another folder.
fn folder_name(asset_id: &str, file: &Path) -> String {
    format!(
        "{}-{}-{VERSION}-{}",
        media::safe_id(asset_id),
        media::file_key(file),
        light_copy::side()
    )
}

/// The video (or the picture, of a photo) made last in a folder.
fn newest(dir: &Path) -> Option<Source> {
    packs(dir).into_iter().map(|(_, _, s)| s).next()
}

fn packs(dir: &Path) -> Vec<(SystemTime, PathBuf, Source)> {
    let mut out: Vec<(SystemTime, PathBuf, Source)> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .filter_map(|p| {
            let source: Source = serde_json::from_slice(&fs::read(&p).ok()?).ok()?;
            let made = fs::metadata(&source.path).and_then(|m| m.modified()).ok()?;
            Some((made, p, source))
        })
        .collect();
    out.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    out
}

/// The blocks a folder already has, looked at and with something in them or not.
fn kept_blocks(dir: &Path) -> BTreeSet<u32> {
    fs::read_dir(dir.join("blocks"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let (n, ext) = name.split_once('.')?;
            matches!(ext, "mp4" | "none").then(|| n.parse().ok())?
        })
        .collect()
}

/// Drops the videos that aren't the newest, and what a stopped job left halfway.
fn tidy(dir: &Path) {
    for (_, info, source) in packs(dir).into_iter().skip(KEEP_PACKS) {
        if fs::remove_file(&source.path).is_ok() {
            let _ = fs::remove_file(info);
        }
    }
    for part in [dir.to_path_buf(), dir.join("blocks")] {
        for e in fs::read_dir(part).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.ends_with(".partial") || name == "blank.mp4" {
                let _ = fs::remove_file(e.path());
            }
        }
    }
}

/// The sweep goes by the folder's own time, which a new file in it moves.
fn mark_used(dir: &Path) {
    let mark = dir.join("used");
    let _ = fs::remove_file(&mark);
    let _ = fs::write(&mark, "");
}

/// A job that waits or works, to stop it: by itself, with its project or with the app.
struct Running {
    workspace: String,
    slug: String,
    stop: Arc<AtomicBool>,
}

fn running() -> MutexGuard<'static, BTreeMap<String, Running>> {
    static R: OnceLock<Mutex<BTreeMap<String, Running>>> = OnceLock::new();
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

/// When its turn comes (`turns.rs`): the others wait and can be stopped meanwhile.
fn in_turn<T>(
    workspace: &str,
    slug: &str,
    steps: &Arc<turns::Steps>,
    ask: (&str, turns::Rank, String),
    mut run: impl FnMut(&AtomicBool) -> Result<T, String>,
) -> Result<T, String> {
    let (job, rank, place) = ask;
    struct Gone<'a>(&'a str);
    impl Drop for Gone<'_> {
        fn drop(&mut self) {
            running().remove(self.0);
        }
    }
    let stop = Arc::new(AtomicBool::new(false));
    running().insert(
        job.to_string(),
        Running {
            workspace: workspace.into(),
            slug: slug.into(),
            stop: stop.clone(),
        },
    );
    let _gone = Gone(job);
    turns::run(
        turns::Ask {
            job,
            rank,
            place,
            resumes: true,
            stop: &stop,
            waits: steps.waits(),
        },
        || {
            steps.start();
            run(&stop)
        },
    )
}

/// What cutting a block takes on a middling computer.
const BLOCK_WORK_SECS: f64 = 10.0;

struct Work<'a> {
    app: &'a AppHandle,
    workspace: &'a str,
    slug: &'a str,
    dir: PathBuf,
    folder: PathBuf,
    name: String,
    asset_id: &'a str,
    file: PathBuf,
    photo: bool,
    job: String,
    steps: Arc<turns::Steps>,
    /// The user was told what the model weighs and said yes.
    download: bool,
}

impl<'a> Work<'a> {
    fn new(
        app: &'a AppHandle,
        workspace: &'a str,
        slug: &'a str,
        asset_id: &'a str,
        job: Option<String>,
        download: bool,
    ) -> Result<Self, String> {
        let dir = project::project_dir(workspace, slug)?;
        let (asset, file) = project::find_asset(&dir, asset_id)?;
        let kind = asset.get("kind").and_then(Value::as_str).unwrap_or("");
        if kind != "video" && kind != "image" {
            return Err(format!("Asset {asset_id:?} has no picture."));
        }
        let name = folder_name(asset_id, &file);
        let job = job.unwrap_or_else(tools::new_job_id);
        let to = app.clone();
        Ok(Self {
            steps: turns::Steps::new(&job, "cutout", move |p| {
                let _ = to.emit("video-tool-progress", p);
            }),
            app,
            workspace,
            slug,
            folder: project::cache_dir(workspace, slug)?.join(DIR).join(&name),
            dir,
            name,
            asset_id,
            file,
            photo: kind == "image",
            job,
            download,
        })
    }

    fn run(&self, mut request: Value, stop: &AtomicBool) -> Result<Value, String> {
        let missing = models::to_download(&MATTE);
        if missing > 0 && !self.download {
            // The editor reads the number from here to ask (`CutoutNeedsDownload` in cutoutJobs.ts).
            return Err(format!(
                "What finds the people isn't on this computer ({missing} MB to download)."
            ));
        }
        let ready = models::ensure(&MATTE, stop, &|p| {
            self.steps.tell(tools::ToolProgress {
                job_id: self.job.clone(),
                stage: "download".into(),
                progress: Some(p),
                ..Default::default()
            })
        })?;
        let runtime = runtime::ready_dir(self.app)?;
        // Its light copy has the same frames at the same times, at the size this works at.
        let light = (!self.photo)
            .then(|| light_copy::ready(self.workspace, self.slug, self.asset_id, &self.file))
            .flatten();
        if light.is_none() && !self.photo {
            let tools_dir = runtime::tools_for(self.app, &self.dir)?;
            if let Some(filter) = light_copy::to_screen_colors(&tools_dir, &self.file) {
                request["hdr"] = json!(filter);
            }
        }
        request["model"] = json!(ready.dir.join(MATTE_FILE).to_string_lossy());
        request["ortDir"] = json!(ready.ort.to_string_lossy());
        request["file"] = json!(light.as_deref().unwrap_or(&self.file).to_string_lossy());
        request["side"] = json!(light_copy::side());
        request["photo"] = json!(self.photo);
        if stop.load(Ordering::SeqCst) {
            return Err("Cancelled.".into());
        }
        tools::run_task(
            tools::Task {
                runtime: &runtime,
                script: SCRIPT,
                project: &self.dir,
                workspace: self.workspace,
                slug: self.slug,
                job: &self.job,
                request,
                timeout: TIMEOUT,
            },
            &|p| self.steps.tell(p),
        )
    }

    fn there(&self, blocks: &BTreeSet<u32>) -> Option<Source> {
        let source = newest(&self.folder).filter(|s| covers(&s.spans, blocks))?;
        mark_used(&self.folder);
        Some(source)
    }
}

/// The people of some stretches of an asset, looking for them now where nobody has. A photo has one
/// stretch, whatever is asked. `waited`: somebody does nothing else until it's there, as an export.
#[allow(clippy::too_many_arguments)]
pub fn prepare(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    asset_id: &str,
    spans: &[Span],
    job: Option<String>,
    download: bool,
    waited: bool,
) -> Result<Source, String> {
    let work = Work::new(app, workspace, slug, asset_id, job, download)?;
    let blocks = if work.photo {
        BTreeSet::from([0])
    } else {
        blocks_of(spans)
    };
    if blocks.is_empty() {
        return Err("There is no stretch to look at.".into());
    }
    if let Some(source) = work.there(&blocks) {
        return Ok(source);
    }
    let missing = blocks.difference(&kept_blocks(&work.folder)).count();
    let rank = if waited {
        turns::Rank::Export
    } else {
        turns::Rank::for_work(missing as f64 * BLOCK_WORK_SECS)
    };
    let place = work.folder.to_string_lossy().into_owned();
    in_turn(
        workspace,
        slug,
        &work.steps,
        (&work.job, rank, place),
        |stop| {
            // Another clip of the same file may have asked for it meanwhile.
            if let Some(source) = work.there(&blocks) {
                return Ok(source);
            }
            fs::create_dir_all(work.folder.join("blocks"))
                .map_err(|e| format!("Couldn't create {}: {e}", work.folder.display()))?;
            tidy(&work.folder);
            // Everything already looked at goes along: it costs nothing, and an undo finds it there.
            let mut all = kept_blocks(&work.folder);
            all.extend(&blocks);
            let name = media::new_id("people");
            let ext = if work.photo { "png" } else { "mp4" };
            let out = work.folder.join(format!("{name}.{ext}"));
            let done = work.run(
                json!({
                    "task": "prepare",
                    "blocks": all,
                    "blocksDir": work.folder.join("blocks").to_string_lossy(),
                    "output": out.to_string_lossy(),
                }),
                stop,
            )?;
            let size = |k: &str| done.get(k).and_then(Value::as_u64).unwrap_or(0) as u32;
            let source = Source {
                path: out.to_string_lossy().into_owned(),
                url: format!("/{DIR}/{}/{name}.{ext}", work.name),
                spans: if work.photo {
                    vec![[0.0, BLOCK_SECS]]
                } else {
                    spans_of(&all)
                },
                width: size("width"),
                height: size("height"),
            };
            project::write_json(&work.folder.join(format!("{name}.json")), &json!(source))?;
            mark_used(&work.folder);
            Ok(source)
        },
    )
}

/// One frame with only its people, how much of it they take, and what a frame costs on this computer.
pub fn attempt(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    asset_id: &str,
    at_secs: f64,
    job: Option<String>,
    download: bool,
) -> Result<Value, String> {
    let work = Work::new(app, workspace, slug, asset_id, job, download)?;
    let ask = (work.job.as_str(), turns::Rank::Now, String::new());
    in_turn(workspace, slug, &work.steps, ask, |stop| {
        fs::create_dir_all(&work.folder)
            .map_err(|e| format!("Couldn't create {}: {e}", work.folder.display()))?;
        // A new name each time: the window keeps pictures by theirs.
        for e in fs::read_dir(&work.folder).into_iter().flatten().flatten() {
            if e.file_name().to_string_lossy().starts_with("try-") {
                let _ = fs::remove_file(e.path());
            }
        }
        let out = work.folder.join(format!("{}.png", media::new_id("try")));
        let mut done = work.run(
            json!({ "task": "try", "atSecs": at_secs.max(0.0), "output": out.to_string_lossy() }),
            stop,
        )?;
        mark_used(&work.folder);
        if let Some(map) = done.as_object_mut() {
            map.remove("type");
        }
        Ok(done)
    })
}

/// What is ready of every asset of the project. Nothing is made.
pub fn ready(workspace: &str, slug: &str) -> Sources {
    let found = || -> Result<Sources, String> {
        let dir = project::project_dir(workspace, slug)?;
        if !project::is_light(&dir) {
            return Ok(Sources::new());
        }
        let root = project::cache_dir(workspace, slug)?.join(DIR);
        if !root.is_dir() {
            return Ok(Sources::new());
        }
        let timeline = project::read_timeline_value(&dir)?;
        let assets = timeline.get("assets").and_then(Value::as_array);
        Ok(assets
            .into_iter()
            .flatten()
            .filter_map(|a| a.get("id").and_then(Value::as_str))
            .filter_map(|id| {
                let (_, file) = project::find_asset(&dir, id).ok()?;
                Some((id.to_string(), newest(&root.join(folder_name(id, &file)))?))
            })
            .collect())
    };
    found().unwrap_or_default()
}

pub fn status(workspace: &str, slug: &str) -> Ready {
    Ready {
        sources: ready(workspace, slug),
        download_mb: models::to_download(&MATTE),
    }
}

/// What a script that draws the project needs of them; None when there are none.
pub fn for_script(workspace: &str, slug: &str) -> Option<Value> {
    let sources = ready(workspace, slug);
    (!sources.is_empty()).then(|| json!(sources))
}

/// `CUTOUT_DIR` in nyxs/lib/cutoutFiles.mjs.
const COPY_DIR: &str = "nyxs-cutout";

/// For a copy of the project that runs on its own: the files go to its `public/`, and the answer is what
/// its document says of them (`CutoutSources` in engine/cutout.tsx).
pub fn for_copy(workspace: &str, slug: &str, public: &Path) -> Result<Option<Value>, String> {
    put_copies(&ready(workspace, slug), public)
}

fn put_copies(sources: &Sources, public: &Path) -> Result<Option<Value>, String> {
    if sources.is_empty() {
        return Ok(None);
    }
    let dir = public.join(COPY_DIR);
    fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    let mut out = json!({});
    for (asset, source) in sources {
        let from = Path::new(&source.path);
        let name = from.file_name().unwrap_or_default().to_string_lossy();
        fs::copy(from, dir.join(&*name))
            .map_err(|e| format!("Couldn't copy the people of a clip ({name}): {e}"))?;
        let mut one = json!(source);
        one["url"] = json!(format!("{COPY_DIR}/{name}"));
        if let Some(map) = one.as_object_mut() {
            map.remove("path");
        }
        out[asset] = one;
    }
    Ok(Some(out))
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
        let dir = std::env::temp_dir().join(media::new_id("nyxs-cutout"));
        fs::create_dir_all(dir.join("blocks")).unwrap();
        Temp(dir)
    }

    #[test]
    fn asks_for_the_blocks_a_stretch_touches_and_no_more() {
        assert_eq!(blocks_of(&[[0.0, 4.0]]), BTreeSet::from([0]));
        assert_eq!(blocks_of(&[[3.9, 4.1]]), BTreeSet::from([0, 1]));
        assert_eq!(blocks_of(&[[8.0, 8.0]]), BTreeSet::from([2]));
        let two = blocks_of(&[[0.0, 5.0], [40.0, 41.0]]);
        assert_eq!(two, BTreeSet::from([0, 1, 10]));
        assert_eq!(spans_of(&two), [[0.0, 8.0], [40.0, 44.0]]);
        assert!(covers(&[[0.0, 8.0], [36.0, 48.0]], &two));
        assert!(!covers(&[[0.0, 44.0 - 1.0]], &two));
    }

    fn put(dir: &Path, name: &str, age: u64, spans: &[Span]) -> PathBuf {
        let out = dir.join(format!("{name}.mp4"));
        fs::write(&out, "x").unwrap();
        fs::File::options()
            .append(true)
            .open(&out)
            .and_then(|f| f.set_modified(SystemTime::now() - Duration::from_secs(age)))
            .unwrap();
        let source = Source {
            path: out.to_string_lossy().into_owned(),
            url: format!("/{DIR}/f/{name}.mp4"),
            spans: spans.to_vec(),
            width: 1280,
            height: 720,
        };
        project::write_json(&dir.join(format!("{name}.json")), &json!(source)).unwrap();
        out
    }

    #[test]
    fn the_newest_counts_and_a_stopped_job_keeps_what_it_finished() {
        let tmp = temp();
        for (n, age) in [("a", 30), ("b", 20), ("c", 10)] {
            put(&tmp.0, n, age, &[[0.0, 4.0]]);
        }
        for f in ["0.mp4", "1.none", "2.mp4.partial", "blank.mp4"] {
            fs::write(tmp.0.join("blocks").join(f), "x").unwrap();
        }
        assert_eq!(kept_blocks(&tmp.0), BTreeSet::from([0, 1]));
        tidy(&tmp.0);
        assert_eq!(packs(&tmp.0).len(), KEEP_PACKS);
        assert!(newest(&tmp.0).unwrap().path.ends_with("c.mp4"));
        assert_eq!(kept_blocks(&tmp.0), BTreeSet::from([0, 1]));
        assert!(!tmp.0.join("blocks").join("2.mp4.partial").exists());
        assert!(!tmp.0.join("blocks").join("blank.mp4").exists());
        // Its file gone, it isn't ready.
        fs::remove_file(tmp.0.join("c.mp4")).unwrap();
        assert!(newest(&tmp.0).unwrap().path.ends_with("b.mp4"));
    }

    #[test]
    fn a_copy_of_the_project_takes_them_along() {
        let tmp = temp();
        put(&tmp.0, "a", 1, &[[0.0, 4.0]]);
        let sources = Sources::from([("clip".to_string(), newest(&tmp.0).unwrap())]);
        let public = tmp.0.join("public");
        let said = put_copies(&sources, &public).unwrap().unwrap();
        assert_eq!(said["clip"]["url"], "nyxs-cutout/a.mp4");
        assert!(said["clip"].get("path").is_none());
        assert!(public.join("nyxs-cutout").join("a.mp4").is_file());
        assert_eq!(put_copies(&Sources::new(), &public).unwrap(), None);
    }

    #[test]
    fn a_project_that_goes_away_stops_its_jobs_waiting_or_not() {
        let quiet = |job: &str| turns::Steps::new(job, "cutout", |_| ());
        let ask = |job| (job, turns::Rank::Short, String::new());
        let inside = in_turn("w", "other", &quiet("cut-1"), ask("cut-1"), |_| {
            let steps = quiet("cut-2");
            let second = std::thread::spawn(move || {
                let ask = ("cut-2", turns::Rank::Short, String::new());
                in_turn("w", "gone", &steps, ask, |_| Ok::<_, String>(()))
            });
            while !running().contains_key("cut-2") {
                std::thread::yield_now();
            }
            stop("w", "gone");
            assert!(running().contains_key("cut-1"));
            Ok(second.join().unwrap())
        });
        assert_eq!(inside.unwrap(), Err("Cancelled.".to_string()));
        assert!(!running().contains_key("cut-1"));
    }

    /// With real footage of half a minute or more: `NYXS_VIDEO_TOOLS_RUNTIME` is a runtime's folder whose
    /// `nyxs/` is current and `NYXS_CUTOUT_FOOTAGE` the file. `cargo test --lib video::cutout -- --ignored`
    #[test]
    #[ignore]
    fn stopped_halfway_leaves_nothing_behind_and_goes_on_from_there() {
        let runtime = PathBuf::from(std::env::var("NYXS_VIDEO_TOOLS_RUNTIME").unwrap());
        let footage = std::env::var("NYXS_CUTOUT_FOOTAGE").unwrap();
        let tmp = temp();
        std::env::set_var("NYXS_PROJECTS_ROOT", tmp.0.join("projects"));
        let dir = tmp.0.join("ws").join("videos").join("demo");
        fs::create_dir_all(&dir).unwrap();
        let workspace = tmp.0.join("ws").to_string_lossy().into_owned();
        project::write_json(
            &dir.join(project::TIMELINE),
            &json!({ "version": 1, "assets": [], "compositions": [] }),
        )
        .unwrap();
        let (folder, blocks) = (tmp.0.clone(), tmp.0.join("blocks"));
        let wanted: BTreeSet<u32> = (0..7).collect();
        let cut = |job: &str, name: &str| {
            tools::run_task(
                tools::Task {
                    runtime: &runtime,
                    script: SCRIPT,
                    project: &dir,
                    workspace: &workspace,
                    slug: "demo",
                    job,
                    request: json!({
                        "task": "prepare", "file": footage, "side": 720, "photo": false, "testMatte": true,
                        "blocks": wanted, "blocksDir": blocks.to_string_lossy(), "output": folder.join(name).to_string_lossy(),
                    }),
                    timeout: Duration::from_secs(600),
                },
                &|_| {},
            )
        };
        std::thread::scope(|s| {
            let first = s.spawn(|| cut("half", "a.mp4"));
            while kept_blocks(&folder).len() < 2 {
                assert!(!first.is_finished(), "{:?}", first.join());
                std::thread::sleep(Duration::from_millis(20));
            }
            tools::cancel("half");
            assert_eq!(first.join().unwrap().unwrap_err(), "Cancelled.");
        });
        let kept = kept_blocks(&folder);
        assert!(kept.len() >= 2 && kept.len() < wanted.len(), "{kept:?}");
        assert!(!folder.join("a.mp4").exists());
        // Nothing holds its files any more, or Windows wouldn't let them go.
        tidy(&folder);
        let left = |dir: &Path| {
            fs::read_dir(dir)
                .unwrap()
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n.ends_with(".partial"))
                .count()
        };
        assert_eq!(left(&blocks), 0);
        let made = |n: &u32| {
            fs::metadata(blocks.join(format!("{n}.mp4")))
                .and_then(|m| m.modified())
                .unwrap()
        };
        let before: Vec<SystemTime> = kept.iter().map(made).collect();
        cut("rest", "b.mp4").unwrap();
        assert_eq!(kept_blocks(&folder), wanted);
        assert_eq!(kept.iter().map(made).collect::<Vec<_>>(), before);
        assert!(folder.join("b.mp4").is_file());
        assert_eq!(left(&blocks) + left(&folder), 0);
    }
}
