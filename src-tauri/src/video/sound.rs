//! A clip's sound as the editor plays it (`sound` and `pan` in the timeline): the voice without its
//! noise, at a steady volume, to one side. `nyxs/sound.mjs` makes it; here is what to make, where it
//! is kept and when it is ready.
//!
//! Everything is kept by the source file, in `<cache>/sound/<asset>-<file>/`: the clean voice in blocks
//! of 30 s (`clean/`), made once whatever the clips ask for, and each mix of it as an `.m4a` with the
//! file's own times, beside a `.json` with the stretches it has. The original is never touched.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use super::{media, models, project, runtime, sound_format, tools, turns};

/// Under the project's cache.
pub const DIR: &str = "sound";
const SCRIPT: &str = "sound.mjs";
/// `BLOCK_SECS` in sound.mjs: what is cleaned and mixed at a time.
const BLOCK_SECS: f64 = 30.0;
/// Two hours of voice on a slow computer.
const TIMEOUT: Duration = Duration::from_secs(60 * 60);
/// The mixes kept per file, so a value tried again or undone is there at once.
const KEEP_MIXES: usize = 8;

const CLEANER_FILE: &str = "deepfilter.onnx";
/// DeepFilterNet3 (Hendrik Schröter, MIT or Apache-2.0) as one ONNX graph. Compared with the authors'
/// own export (v0.5.6): the same numbers.
const CLEANER: models::Model = models::Model {
    folder: "voice-cleaner",
    version: "deepfilternet3-0.5.6-1",
    label: "the voice cleaner",
    files: &[models::ModelFile {
        name: CLEANER_FILE,
        url: "https://huggingface.co/soniqo/DeepFilterNet3-ONNX/resolve/63d8ba442ba900143c468b798e94a04009b2f0c9/deepfilter.onnx",
        sha256: "e1157049059434ae0d5857e32c812abea227b975e946b2eb64d001abbce156d3",
        size: 8_608_859,
    }],
};

/// What is done to a sound. Whole numbers, so the same clip always gives the same key here, in the
/// editor and in the engine (`soundKey` in timelineSchema.ts).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Treatment {
    /// How much of the noise goes, in hundredths.
    clean: i64,
    /// Louder or quieter, in tenths of a dB.
    gain: i64,
    /// -100 (left) to 100 (right).
    pan: i64,
}

impl Treatment {
    /// None when there is nothing to do.
    fn new(clean: f64, gain_db: f64, pan: f64) -> Option<Self> {
        let whole = |v: f64| (v + 0.5).floor() as i64;
        let t = Self {
            clean: whole(clean * 100.0),
            gain: whole(gain_db * 10.0),
            pan: whole(pan * 100.0),
        };
        (t.clean != 0 || t.gain != 0 || t.pan != 0).then_some(t)
    }

    fn of_clip(clip: &Value) -> Option<Self> {
        let num = |v: Option<&Value>| v.and_then(Value::as_f64).unwrap_or(0.0);
        let sound = clip.get("sound");
        Self::new(
            num(sound.and_then(|s| s.get("clean"))),
            num(sound.and_then(|s| s.get("gainDb"))),
            num(clip.get("pan")),
        )
    }

    fn key(&self) -> String {
        format!("{}_{}_{}", self.clean, self.gain, self.pan)
    }
}

/// A stretch of a file, in seconds.
pub type Span = [f64; 2];

/// What a set of clips needs of a file.
#[derive(Debug, Clone, PartialEq)]
struct Need {
    asset_id: String,
    treatment: Treatment,
    blocks: BTreeSet<u32>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Source {
    pub path: String,
    /// The stretches of the file it has the sound of.
    pub spans: Vec<Span>,
}

/// The ready sounds by asset id and treatment key, as the engine takes them.
pub type Sources = BTreeMap<String, BTreeMap<String, Source>>;

/// The seconds of its file a clip plays, as `soundSpan` in timelineSchema.ts counts them.
fn span_of(clip: &Value, fps: f64) -> Option<Span> {
    let num = |k: &str| clip.get(k).and_then(Value::as_f64);
    let frames = num("durationInFrames")?;
    let start = num("trimStart").unwrap_or(0.0);
    let curve = clip
        .get("speedCurve")
        .and_then(|c| c.get("points"))
        .and_then(Value::as_array)
        .map(|points| -> Vec<(f64, f64)> {
            points
                .iter()
                .filter_map(|p| Some((p.get("frame")?.as_f64()?, p.get("speed")?.as_f64()?)))
                .collect()
        });
    let used = match curve {
        Some(points) => (0..frames as u64)
            .map(|f| speed_at(&points, f as f64))
            .sum(),
        None => frames * num("playbackRate").unwrap_or(1.0),
    };
    (fps > 0.0).then_some([start / fps, (start + used) / fps])
}

/// `speedAtFrame` in timelineSchema.ts.
fn speed_at(points: &[(f64, f64)], frame: f64) -> f64 {
    let (Some(first), Some(last)) = (points.first(), points.last()) else {
        return 1.0;
    };
    if frame <= first.0 {
        return first.1;
    }
    if frame >= last.0 {
        return last.1;
    }
    points
        .windows(2)
        .find(|w| w[1].0 >= frame)
        .map_or(last.1, |w| {
            let gap = w[1].0 - w[0].0;
            let t = (frame - w[0].0) / if gap == 0.0 { 1.0 } else { gap };
            w[0].1 + (w[1].1 - w[0].1) * t
        })
}

fn blocks_of(span: Span) -> std::ops::RangeInclusive<u32> {
    let first = (span[0].max(0.0) / BLOCK_SECS).floor() as u32;
    // A clip that ends right where a block does doesn't need the next one.
    let last = (span[1].max(0.0) / BLOCK_SECS - 1e-6).floor() as u32;
    first..=last.max(first)
}

/// What the clips of a timeline need, or those of one of its compositions. A clip that isn't heard
/// needs nothing.
fn needs(timeline: &Value, composition: Option<&str>) -> Vec<Need> {
    fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
        v.get(k)
            .and_then(Value::as_array)
            .map_or(&[], Vec::as_slice)
    }
    let mut out: BTreeMap<(String, Treatment), BTreeSet<u32>> = BTreeMap::new();
    for comp in list(timeline, "compositions") {
        if composition.is_some_and(|id| comp.get("id").and_then(Value::as_str) != Some(id)) {
            continue;
        }
        let fps = comp.get("fps").and_then(Value::as_f64).unwrap_or(0.0);
        for track in list(comp, "tracks") {
            let is = |k: &str| track.get(k).and_then(Value::as_bool).unwrap_or(false);
            if is("muted") || is("hidden") {
                continue;
            }
            for clip in list(track, "clips") {
                let kind = clip.get("type").and_then(Value::as_str);
                if !matches!(kind, Some("video" | "audio"))
                    || clip.get("volume").and_then(Value::as_f64) == Some(0.0)
                {
                    continue;
                }
                let (Some(treatment), Some(asset), Some(span)) = (
                    Treatment::of_clip(clip),
                    clip.get("assetId").and_then(Value::as_str),
                    span_of(clip, fps),
                ) else {
                    continue;
                };
                out.entry((asset.to_string(), treatment))
                    .or_default()
                    .extend(blocks_of(span));
            }
        }
    }
    out.into_iter()
        .map(|((asset_id, treatment), blocks)| Need {
            asset_id,
            treatment,
            blocks,
        })
        .collect()
}

/// The assets the clips of a timeline, or of one of its compositions, take their sound from.
fn played(timeline: &Value, composition: Option<&str>) -> Vec<String> {
    let list = |v: &Value, k: &str| {
        v.get(k)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let mut out = BTreeSet::new();
    for comp in list(timeline, "compositions") {
        if composition.is_some_and(|id| comp.get("id").and_then(Value::as_str) != Some(id)) {
            continue;
        }
        for clip in list(&comp, "tracks").iter().flat_map(|t| list(t, "clips")) {
            let kind = clip.get("type").and_then(Value::as_str);
            if let (Some("video" | "audio"), Some(id)) =
                (kind, clip.get("assetId").and_then(Value::as_str))
            {
                out.insert(id.to_string());
            }
        }
    }
    out.into_iter().collect()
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

/// Where what is made of a file goes: another file, or the same one changed, has another folder.
fn folder(cache: &Path, asset_id: &str, file: &Path) -> PathBuf {
    // `-2`: sounds with one channel used to be read 3 dB lower.
    cache.join(DIR).join(format!(
        "{}-{}-2",
        media::safe_id(asset_id),
        media::file_key(file)
    ))
}

/// A mix on disk: when it was made, its `.json` and what that says.
type Mix = (SystemTime, PathBuf, Source);

/// The mixes of a treatment, or all of them, newest first.
fn mixes(dir: &Path, key: Option<&str>) -> Vec<Mix> {
    let mut out: Vec<Mix> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .filter(|p| {
            let name = p.file_stem().unwrap_or_default().to_string_lossy();
            key.is_none_or(|k| name.split("--").next() == Some(k))
        })
        .filter_map(|p| {
            let source: Source = serde_json::from_slice(&fs::read(&p).ok()?).ok()?;
            let made = fs::metadata(&source.path).and_then(|m| m.modified()).ok()?;
            Some((made, p, source))
        })
        .collect();
    out.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    out
}

fn ready(dir: &Path, need: &Need) -> Option<Source> {
    mixes(dir, Some(&need.treatment.key()))
        .into_iter()
        .map(|(_, _, s)| s)
        .find(|s| covers(&s.spans, &need.blocks))
}

/// Keeps the newest mixes and drops the rest, and what a stopped job left halfway.
fn tidy(dir: &Path) {
    for (_, info, source) in mixes(dir, None).into_iter().skip(KEEP_MIXES) {
        let _ = fs::remove_file(&source.path);
        let _ = fs::remove_file(info);
    }
    for part in [dir.to_path_buf(), dir.join("clean")] {
        for e in fs::read_dir(part).into_iter().flatten().flatten() {
            if e.file_name().to_string_lossy().ends_with(".partial") {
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

/// Jobs that can be asked to stop before their script runs: while they wait for another or download
/// the model.
fn waiting() -> &'static Mutex<BTreeMap<String, Arc<AtomicBool>>> {
    static W: OnceLock<Mutex<BTreeMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    W.get_or_init(Default::default)
}

/// Stops a job that is waiting or downloading. The script itself is stopped by `tools::cancel`.
pub fn cancel(job: &str) {
    if let Some(flag) = waiting().lock().unwrap_or_else(|e| e.into_inner()).get(job) {
        flag.store(true, Ordering::SeqCst);
    }
}

pub fn shutdown_all() {
    for flag in waiting().lock().unwrap_or_else(|e| e.into_inner()).values() {
        flag.store(true, Ordering::SeqCst);
    }
}

/// What a sound, or a song listened to (`beats.rs`), asks for to get its turn (`turns.rs`).
pub(super) struct Turn<'a> {
    pub job: &'a str,
    pub rank: turns::Rank,
    /// The folder it writes to.
    pub place: &'a Path,
    /// What it finishes is kept, so it goes on from there.
    pub resumes: bool,
    pub steps: &'a Arc<turns::Steps>,
}

/// Runs a job when its turn comes: the others wait, and can be cancelled meanwhile.
pub(super) fn in_turn<T>(
    turn: Turn,
    mut run: impl FnMut(&AtomicBool) -> Result<T, String>,
) -> Result<T, String> {
    let job = turn.job;
    let flag = Arc::new(AtomicBool::new(false));
    let list = || waiting().lock().unwrap_or_else(|e| e.into_inner());
    list().insert(job.to_string(), flag.clone());
    let result = turns::run(
        turns::Ask {
            job,
            rank: turn.rank,
            place: turn.place.to_string_lossy().into_owned(),
            resumes: turn.resumes,
            stop: &flag,
            waits: turn.steps.waits(),
        },
        || {
            turn.steps.start();
            run(&flag)
        },
    );
    list().remove(job);
    result
}

/// A job and the project it works on.
struct Work<'a> {
    app: &'a AppHandle,
    workspace: &'a str,
    slug: &'a str,
    dir: PathBuf,
    cache: PathBuf,
    job: String,
    steps: Arc<turns::Steps>,
    /// The user was told what the cleaner weighs and said yes.
    download: bool,
}

/// What cleaning a block of 30 s takes on a middling computer.
const BLOCK_WORK_SECS: f64 = 5.0;

impl<'a> Work<'a> {
    fn new(
        app: &'a AppHandle,
        workspace: &'a str,
        slug: &'a str,
        job: Option<String>,
        download: bool,
    ) -> Result<Self, String> {
        let job = job.unwrap_or_else(tools::new_job_id);
        let to = app.clone();
        Ok(Self {
            app,
            workspace,
            slug,
            dir: project::project_dir(workspace, slug)?,
            cache: project::cache_dir(workspace, slug)?,
            steps: turns::Steps::new(&job, "clean", move |p| {
                let _ = to.emit("video-tool-progress", p);
            }),
            job,
            download,
        })
    }

    /// What the script needs to read an asset's sound, and the folder for what is made of it.
    fn source(&self, asset_id: &str) -> Result<(Value, PathBuf), String> {
        let (asset, file) = project::find_asset(&self.dir, asset_id)?;
        let kind = asset.get("kind").and_then(Value::as_str).unwrap_or("");
        if kind != "video" && kind != "audio" {
            return Err(format!("Asset {asset_id:?} has no sound."));
        }
        sound_format::check(&runtime::tools_for(self.app, &self.dir)?, &asset, &file)?;
        let folder = folder(&self.cache, asset_id, &file);
        fs::create_dir_all(&folder)
            .map_err(|e| format!("Couldn't create {}: {e}", folder.display()))?;
        let request = json!({
            "file": file.to_string_lossy(),
            "kind": kind,
            "cleanDir": folder.join("clean").to_string_lossy(),
        });
        Ok((request, folder))
    }

    fn run(&self, mut request: Value, clean: bool, stop: &AtomicBool) -> Result<Value, String> {
        if clean {
            let missing = cleaner_download_mb();
            if missing > 0 && !self.download {
                // The editor reads the number from here to ask (`SoundNeedsDownload` in clipSound.ts).
                return Err(format!(
                    "The voice cleaner isn't on this computer ({missing} MB to download)."
                ));
            }
            let ready = models::ensure(&CLEANER, stop, &|p| {
                self.steps.tell(tools::ToolProgress {
                    job_id: self.job.clone(),
                    stage: "download".into(),
                    progress: Some(p),
                    ..Default::default()
                })
            })?;
            request["model"] = json!(ready.dir.join(CLEANER_FILE).to_string_lossy());
            request["ortDir"] = json!(ready.ort.to_string_lossy());
        }
        let runtime = runtime::ready_dir(self.app)?;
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

    /// `blocks` of a voice to clean, at most; only mixing one is nothing.
    fn turn<'b>(&'b self, waited: bool, clean: bool, blocks: usize, folder: &'b Path) -> Turn<'b> {
        let work = if clean {
            blocks as f64 * BLOCK_WORK_SECS
        } else {
            0.0
        };
        Turn {
            job: &self.job,
            rank: if waited {
                turns::Rank::Export
            } else {
                turns::Rank::for_work(work)
            },
            place: folder,
            resumes: true,
            steps: &self.steps,
        }
    }

    /// The sound a need asks for, made now when it isn't there. `waited`: an export is waiting for it.
    fn make(&self, need: &Need, waited: bool) -> Result<Source, String> {
        let (request, folder) = self.source(&need.asset_id)?;
        if let Some(source) = ready(&folder, need) {
            mark_used(&folder);
            return Ok(source);
        }
        let turn = self.turn(waited, need.treatment.clean > 0, need.blocks.len(), &folder);
        in_turn(turn, |stop| {
            let mut request = request.clone();
            // Another clip of the same file may have asked for it meanwhile.
            if let Some(source) = ready(&folder, need) {
                return Ok(source);
            }
            tidy(&folder);
            let t = need.treatment;
            let name = format!("{}--{}", t.key(), media::new_id("mix"));
            let out = folder.join(format!("{name}.m4a"));
            request["task"] = json!("prepare");
            request["blocks"] = json!(need.blocks);
            request["clean"] = json!(t.clean as f64 / 100.0);
            request["gainDb"] = json!(t.gain as f64 / 10.0);
            request["pan"] = json!(t.pan as f64 / 100.0);
            request["output"] = json!(out.to_string_lossy());
            self.run(request, t.clean > 0, stop)?;
            let source = Source {
                path: out.to_string_lossy().into_owned(),
                spans: spans_of(&need.blocks),
            };
            project::write_json(&folder.join(format!("{name}.json")), &json!(source))?;
            mark_used(&folder);
            Ok(source)
        })
    }
}

/// The megabytes the first cleaning downloads; 0 once they are here.
pub fn cleaner_download_mb() -> u64 {
    models::to_download(&CLEANER)
}

/// The sounds the clips of `timeline` need, making what is missing. The editor gives the document as
/// it is on screen, saved or not. With a `composition`, for an export, the files whose sound can't be
/// read are left out; otherwise they are an error.
pub fn prepare(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    timeline: &Value,
    composition: Option<&str>,
    job: Option<String>,
    download: bool,
) -> Result<Sources, String> {
    let work = Work::new(app, workspace, slug, job, download)?;
    let mut out = Sources::new();
    let needs = needs(timeline, composition);
    let silent = if composition.is_some() && !needs.is_empty() {
        let ids: Vec<String> = needs.iter().map(|n| n.asset_id.clone()).collect();
        sound_format::of_assets(app, workspace, slug, &ids)?
    } else {
        BTreeMap::new()
    };
    for need in needs {
        if silent.contains_key(&need.asset_id) {
            continue;
        }
        let source = work.make(&need, composition.is_some())?;
        out.entry(need.asset_id.clone())
            .or_default()
            .insert(need.treatment.key(), source);
    }
    Ok(out)
}

/// Among the sounds of a render, an asset without any: its format can't be read (`sound_format.rs`), and
/// its clips go out in silence (`isSilent` in engine/assets.ts).
const SILENT: &str = "silent";

/// The sounds a render of the saved timeline needs, for its options; None when no clip asks for any.
/// A sound that can't be made stops the render: it never goes out with another sound and no word
/// about it. One whose format can't be read was told before, and is marked.
pub fn for_render(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    composition: Option<&str>,
) -> Result<Option<Value>, String> {
    let dir = project::project_dir(workspace, slug)?;
    if !project::is_light(&dir) {
        return Ok(None);
    }
    let timeline = project::read_timeline_value(&dir)?;
    let silent = sound_format::of_assets(app, workspace, slug, &played(&timeline, composition))?;
    let mut sources = Sources::new();
    let comps = timeline.get("compositions").and_then(Value::as_array);
    // One by one, so a whole project (`for_copy`) leaves the same files out as one composition.
    for comp in comps.into_iter().flatten() {
        let Some(id) = comp.get("id").and_then(Value::as_str) else {
            continue;
        };
        if composition.is_some_and(|c| c != id) || needs(&timeline, Some(id)).is_empty() {
            continue;
        }
        let made = prepare(app, workspace, slug, &timeline, Some(id), None, false)
            .map_err(|e| format!("The sound of a clip couldn't be prepared: {e}"))?;
        for (asset, by_key) in made {
            sources.entry(asset).or_default().extend(by_key);
        }
    }
    for asset in silent.into_keys() {
        let mark = Source {
            path: String::new(),
            spans: Vec::new(),
        };
        sources.insert(asset, BTreeMap::from([(SILENT.to_string(), mark)]));
    }
    Ok((!sources.is_empty()).then(|| json!(sources)))
}

/// The same for a copy of the project that runs on its own: the files go to its `public/`, and the answer
/// is what its document says of them (`SoundSources` in engine/assets.ts).
pub fn for_copy(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    public: &Path,
) -> Result<Option<Value>, String> {
    let Some(sounds) = for_render(app, workspace, slug, None)? else {
        return Ok(None);
    };
    let sources: Sources = serde_json::from_value(sounds).map_err(|e| e.to_string())?;
    put_copies(&sources, public).map(Some)
}

/// `SOUND_DIR` in nyxs/lib/soundFiles.mjs.
const COPY_DIR: &str = "nyxs-sound";

fn put_copies(sources: &Sources, public: &Path) -> Result<Value, String> {
    let dir = public.join(COPY_DIR);
    fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    let mut out = json!({});
    for (asset, by_key) in sources {
        for (key, source) in by_key {
            if key == SILENT {
                out[asset][key] = json!({ "url": "", "spans": [] });
                continue;
            }
            let from = Path::new(&source.path);
            let name = from.file_name().unwrap_or_default().to_string_lossy();
            fs::copy(from, dir.join(&*name))
                .map_err(|e| format!("Couldn't copy the sound of a clip ({name}): {e}"))?;
            out[asset][key] = json!({ "url": format!("{COPY_DIR}/{name}"), "spans": source.spans });
        }
    }
    Ok(out)
}

/// How loud a stretch of a file is, and the gain that takes it to the volume every clip goes to:
/// `{lufs, peakDb, gainDb}`, with no gain when there is nothing to hear.
#[allow(clippy::too_many_arguments)]
pub fn measure(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    asset_id: &str,
    span: Span,
    clean: bool,
    job: Option<String>,
    download: bool,
) -> Result<Value, String> {
    let [from, to] = span;
    if !(from >= 0.0 && to > from) {
        return Err(format!("Empty stretch of sound: {from} to {to} s."));
    }
    let work = Work::new(app, workspace, slug, job, download)?;
    let (mut request, folder) = work.source(asset_id)?;
    request["task"] = json!("measure");
    request["fromSecs"] = json!(from);
    request["toSecs"] = json!(to);
    request["clean"] = json!(if clean { 1.0 } else { 0.0 });
    let blocks = ((to - from) / BLOCK_SECS).ceil() as usize;
    let turn = work.turn(false, clean, blocks, &folder);
    let mut done = in_turn(turn, |stop| work.run(request.clone(), clean, stop))?;
    mark_used(&folder);
    if let Some(map) = done.as_object_mut() {
        map.remove("type");
    }
    Ok(done)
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
        let dir = std::env::temp_dir().join(media::new_id("nyxs-sound"));
        fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }

    /// The same clips `clipSound.test.ts` gives the editor's side.
    #[test]
    fn gives_each_clip_the_key_and_the_stretch_the_editor_gives_it() {
        let cases: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/clip_sound.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let key = Treatment::of_clip(&case["clip"]).map(|t| t.key());
            assert_eq!(key.as_deref(), case["key"].as_str(), "{name}");
            let [from, to] = span_of(&case["clip"], case["fps"].as_f64().unwrap()).unwrap();
            let want = |i: usize| case["span"][i].as_f64().unwrap();
            assert!((from - want(0)).abs() < 1e-6, "{name}: from {from}");
            assert!((to - want(1)).abs() < 1e-6, "{name}: to {to}");
        }
    }

    fn timeline(mut track: Value, clips: Value) -> Value {
        track["clips"] = clips;
        json!({ "compositions": [
            { "id": "Main", "fps": 30, "tracks": [track] },
            { "id": "Other", "fps": 30, "tracks": [{ "clips": [
                { "type": "audio", "assetId": "b", "trimStart": 0, "durationInFrames": 30, "pan": -1 }
            ] }] }
        ] })
    }

    #[test]
    fn asks_once_for_what_several_clips_share() {
        let clean = json!({ "clean": 0.85, "gainDb": 6 });
        let clips = json!([
            { "type": "audio", "assetId": "a", "trimStart": 0, "durationInFrames": 300, "sound": clean },
            // Over the edge of two blocks of the same file.
            { "type": "audio", "assetId": "a", "trimStart": 3500, "durationInFrames": 200, "sound": clean },
            { "type": "audio", "assetId": "a", "trimStart": 0, "durationInFrames": 300 },
            { "type": "video", "assetId": "a", "trimStart": 0, "durationInFrames": 300, "sound": clean, "volume": 0 },
            { "type": "text", "pan": 1, "durationInFrames": 300 }
        ]);
        let tl = timeline(json!({}), clips.clone());
        let list = needs(&tl, Some("Main"));
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].treatment.key(), "85_60_0");
        assert_eq!(list[0].blocks, BTreeSet::from([0, 3, 4]));
        assert_eq!(spans_of(&list[0].blocks), [[0.0, 30.0], [90.0, 150.0]]);
        assert_eq!(needs(&tl, None).len(), 2);
        // Nobody hears a muted track.
        let muted = timeline(json!({ "muted": true }), clips);
        assert!(needs(&muted, Some("Main")).is_empty());
    }

    #[test]
    fn a_clip_that_ends_with_a_block_stays_in_it() {
        assert_eq!(blocks_of([0.0, 30.0]), 0..=0);
        assert_eq!(blocks_of([29.0, 30.5]), 0..=1);
        assert_eq!(blocks_of([60.0, 60.0]), 2..=2);
    }

    fn put(dir: &Path, key: &str, n: u64, spans: &[Span]) -> PathBuf {
        let out = dir.join(format!("{key}--mix{n}.m4a"));
        fs::write(&out, "x").unwrap();
        let at = SystemTime::now() - Duration::from_secs(1000 - n);
        fs::File::options()
            .append(true)
            .open(&out)
            .and_then(|f| f.set_modified(at))
            .unwrap();
        let source = Source {
            path: out.to_string_lossy().into_owned(),
            spans: spans.to_vec(),
        };
        project::write_json(&dir.join(format!("{key}--mix{n}.json")), &json!(source)).unwrap();
        out
    }

    #[test]
    fn finds_a_mix_that_has_every_stretch_and_tidies_the_old_ones() {
        let tmp = temp();
        let need = |blocks: &[u32]| Need {
            asset_id: "a".into(),
            treatment: Treatment::new(0.85, 0.0, 0.0).unwrap(),
            blocks: blocks.iter().copied().collect(),
        };
        put(&tmp.0, "85_0_0", 0, &[[0.0, 60.0]]);
        put(&tmp.0, "8_0_0", 1, &[[0.0, 900.0]]);
        assert!(ready(&tmp.0, &need(&[0, 1])).is_some());
        assert!(ready(&tmp.0, &need(&[1, 2])).is_none());
        let out = put(&tmp.0, "85_0_0", 2, &[[30.0, 90.0]]);
        assert!(ready(&tmp.0, &need(&[1, 2])).is_some());
        // Its file gone, it isn't ready.
        fs::remove_file(out).unwrap();
        assert!(ready(&tmp.0, &need(&[1, 2])).is_none());

        for n in 10..20 {
            put(&tmp.0, "50_0_0", n, &[[0.0, 30.0]]);
        }
        fs::write(tmp.0.join("half.m4a.partial"), "x").unwrap();
        tidy(&tmp.0);
        let left = mixes(&tmp.0, None);
        assert_eq!(left.len(), KEEP_MIXES);
        assert!(left[0].2.path.ends_with("mix19.m4a"));
        assert!(!tmp.0.join("half.m4a.partial").exists());
    }

    #[test]
    fn a_copy_of_the_project_takes_its_sounds_along() {
        let tmp = temp();
        let file = put(&tmp.0, "85_0_0", 1, &[[0.0, 30.0]]);
        let source = Source {
            path: file.to_string_lossy().into_owned(),
            spans: vec![[0.0, 30.0]],
        };
        let sources = Sources::from([(
            "a".to_string(),
            BTreeMap::from([("85_0_0".to_string(), source)]),
        )]);
        let public = tmp.0.join("public");
        let said = put_copies(&sources, &public).unwrap();
        let url = said["a"]["85_0_0"]["url"].as_str().unwrap();
        assert_eq!(url, "nyxs-sound/85_0_0--mix1.m4a");
        assert!(public.join(url).is_file());
        assert_eq!(said["a"]["85_0_0"]["spans"], json!([[0.0, 30.0]]));
    }

    #[test]
    fn a_file_that_cannot_be_read_goes_as_silence() {
        let temp = temp();
        let mark = Source {
            path: String::new(),
            spans: Vec::new(),
        };
        let sources = Sources::from([(
            "a".to_string(),
            BTreeMap::from([(SILENT.to_string(), mark)]),
        )]);
        // No file to copy: only the word the engine knows it by.
        let said = put_copies(&sources, &temp.0).unwrap();
        assert_eq!(
            said,
            json!({ "a": { "silent": { "url": "", "spans": [] } } })
        );
        let tl = timeline(
            json!({}),
            json!([
                { "type": "video", "assetId": "a" },
                { "type": "image", "assetId": "c" },
                { "type": "video", "assetId": "a" }
            ]),
        );
        assert_eq!(played(&tl, Some("Main")), ["a"]);
        assert_eq!(played(&tl, None), ["a", "b"]);
    }

    #[test]
    fn a_waiting_job_can_be_cancelled() {
        let steps = turns::Steps::new("", "clean", |_| ());
        let place = Path::new("");
        let turn = |job: &'static str| Turn {
            job,
            rank: turns::Rank::Short,
            place,
            resumes: true,
            steps: &steps,
        };
        let inside = in_turn(turn("first"), |_| {
            std::thread::scope(|s| {
                let second = s.spawn(|| in_turn(turn("second"), |_| Ok(())));
                while !waiting().lock().unwrap().contains_key("second") {
                    std::thread::yield_now();
                }
                cancel("second");
                Ok(second.join().unwrap())
            })
        });
        assert_eq!(inside.unwrap(), Err("Cancelled.".to_string()));
        assert_eq!(in_turn(turn("third"), |_| Ok(3)), Ok(3));
    }
}
