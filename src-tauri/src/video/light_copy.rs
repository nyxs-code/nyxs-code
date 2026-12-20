//! Light copies of the footage: a small H.264 file with a keyframe every half second that the
//! player plays instead of a video that is heavy to play or that the window can't open at all
//! (4K, HEVC from a phone, ProRes, a keyframe every ten seconds). A render always reads the
//! original. Measured on 24 s of 4K at 60 fps (December 2026): a jump to another point took 284 ms
//! with the original and 13 with its copy, and without hardware decoding 645 and 51.
//!
//! One at a time, in the turn all this work shares (`turns.rs`), below normal priority and with few
//! threads, so a small computer stays usable meanwhile. The project on screen goes first: what another was
//! making stops where it is. A file that is in two projects has its copy made once. They live in `<cache>/light/` and are made again when needed.

use std::collections::{HashSet, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

use super::{env, media, project, runtime, turns};

const EVENT: &str = "video-light-copy";
/// Under the project's cache, and the player server's address for it.
pub const DIR: &str = "light";
/// Grows when what a copy is changes, so the old ones aren't used.
const VERSION: u32 = 2;
const PROBE_TIMEOUT: Duration = Duration::from_secs(60);
/// The copy's short side, and the one for a computer with few cores.
const SIDE: u32 = 720;
const SMALL_SIDE: u32 = 540;
const FEW_CORES: usize = 4;
/// What the player still plays well as it is.
const EASY_SIDE: u64 = 1088;
const EASY_FPS: f64 = 61.0;
const EASY_BITS: f64 = 30_000_000.0;
/// A jump decodes from the keyframe before it: further apart than this, it is felt.
const EASY_KEY_GAP: f64 = 2.0;
/// The sounds the window plays on any computer, besides PCM (tried one by one in WebView2, December
/// 2026). AC-3, E-AC-3, DTS, TrueHD, MP2, ALAC and AMR play in silence, with no error.
const HEARD: [&str; 5] = ["aac", "mp3", "opus", "vorbis", "flac"];
/// How much of the file is read to see how far apart its keyframes are.
const KEYS_LOOK: f64 = 12.0;

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum LightState {
    /// The original plays well, or it has a transparency the copy would lose.
    NotNeeded,
    Waiting,
    Making,
    Ready,
    Failed,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LightCopy {
    pub workspace: String,
    pub slug: String,
    pub asset_id: String,
    pub state: LightState,
    /// 0 to 1 while it is made.
    pub progress: f64,
    /// Its address on the project's player server, once ready.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Where it is, for a picture of the app's own (the shorts' preview).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Clone, Debug)]
struct Job {
    workspace: String,
    slug: String,
    asset_id: String,
    file: PathBuf,
    out: PathBuf,
}

impl Job {
    fn tell(&self, state: LightState, progress: f64) -> LightCopy {
        LightCopy {
            workspace: self.workspace.clone(),
            slug: self.slug.clone(),
            asset_id: self.asset_id.clone(),
            state,
            progress,
            url: (state == LightState::Ready).then(|| url_of(&self.out)),
            path: (state == LightState::Ready).then(|| self.out.to_string_lossy().into_owned()),
        }
    }
}

/// The copies of one project, made one after another.
#[derive(Default)]
struct Lane {
    workspace: String,
    slug: String,
    waiting: VecDeque<Job>,
    running: Option<(Job, f64)>,
    child: Option<Arc<Mutex<Child>>>,
    /// Takes the running one out of the line, if it waits there.
    stop: Arc<AtomicBool>,
    working: bool,
}

#[derive(Default)]
struct Queue {
    lanes: Vec<Lane>,
    /// The project on screen, the last that asked: its copies go before those of any other.
    shown: Option<(String, String)>,
    /// Not tried again until the app restarts or the file changes (its copy has another name then).
    failed: HashSet<PathBuf>,
    closing: bool,
}

impl Queue {
    fn lane(&mut self, workspace: &str, slug: &str) -> &mut Lane {
        let at = self
            .lanes
            .iter()
            .position(|l| l.workspace == workspace && l.slug == slug);
        let at = at.unwrap_or_else(|| {
            self.lanes.push(Lane {
                workspace: workspace.into(),
                slug: slug.into(),
                ..Default::default()
            });
            self.lanes.len() - 1
        });
        &mut self.lanes[at]
    }

    fn rank(&self, workspace: &str, slug: &str) -> turns::Rank {
        if self
            .shown
            .as_ref()
            .is_some_and(|(w, s)| w == workspace && s == slug)
        {
            turns::Rank::Shown
        } else {
            turns::Rank::Copy
        }
    }
}

/// What the turns know a copy by.
fn turn_of(job: &Job) -> String {
    job.out.to_string_lossy().into_owned()
}

/// The project whose copies go first from now on. What another was making stops where it is, and goes on after.
fn show(workspace: &str, slug: &str) {
    let ranks: Vec<(String, turns::Rank)> = {
        let mut q = queue();
        q.shown = Some((workspace.into(), slug.into()));
        q.lanes
            .iter()
            .filter_map(|l| {
                Some((
                    turn_of(&l.running.as_ref()?.0),
                    q.rank(&l.workspace, &l.slug),
                ))
            })
            .collect()
    };
    for (job, rank) in ranks {
        turns::rerank(&job, rank);
    }
}

fn queue() -> MutexGuard<'static, Queue> {
    static Q: OnceLock<Mutex<Queue>> = OnceLock::new();
    Q.get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

fn url_of(out: &Path) -> String {
    let name = out.file_name().unwrap_or_default().to_string_lossy();
    format!("/{DIR}/{name}")
}

/// The shorter side of what the player is given on this computer.
pub(super) fn side() -> u32 {
    let cores = std::thread::available_parallelism().map_or(FEW_CORES, |n| n.get());
    if cores <= FEW_CORES {
        SMALL_SIDE
    } else {
        SIDE
    }
}

/// Where an asset's copy goes: another file, or the same one changed, has another name.
fn target(workspace: &str, slug: &str, asset_id: &str, file: &Path) -> Result<PathBuf, String> {
    let name = format!(
        "{}-{}-{VERSION}-{}.mp4",
        media::safe_id(asset_id),
        media::file_key(file),
        side()
    );
    Ok(project::cache_dir(workspace, slug)?.join(DIR).join(name))
}

/// The asset's copy if it is made: what reads pictures of the footage goes faster from it.
pub(super) fn ready(workspace: &str, slug: &str, asset_id: &str, file: &Path) -> Option<PathBuf> {
    target(workspace, slug, asset_id, file)
        .ok()
        .filter(|p| p.is_file())
}

/// Whether it isn't known yet that the file plays well as it is.
pub(super) fn unsettled(workspace: &str, slug: &str, asset_id: &str, file: &Path) -> bool {
    target(workspace, slug, asset_id, file).is_ok_and(|p| !easy_mark(&p).is_file())
}

/// What is known of each asset's copy, queueing the ones that may need it, in the order given. Answers at
/// once: whether a file needs one is looked at in the background too. Asked by the project on screen.
pub fn request(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    ids: &[String],
) -> Result<Vec<LightCopy>, String> {
    let dir = project::project_dir(workspace, slug)?;
    show(workspace, slug);
    let mut out = Vec::new();
    for id in ids {
        let Ok((asset, file)) = project::find_asset(&dir, id) else {
            continue;
        };
        if asset.get("kind").and_then(Value::as_str) != Some("video") || !file.is_file() {
            continue;
        }
        let job = Job {
            workspace: workspace.into(),
            slug: slug.into(),
            asset_id: id.clone(),
            out: target(workspace, slug, id, &file)?,
            file,
        };
        out.push(ask(app, job));
    }
    let place = |j: &Job| ids.iter().position(|id| *id == j.asset_id);
    queue()
        .lane(workspace, slug)
        .waiting
        .make_contiguous()
        .sort_by_key(place);
    Ok(out)
}

fn ask(app: &AppHandle, job: Job) -> LightCopy {
    if job.out.is_file() {
        // The sweeps go by the file's own time: used now.
        let _ = fs::File::options()
            .append(true)
            .open(&job.out)
            .and_then(|f| f.set_modified(SystemTime::now()));
        if !same_mark(&job.out).is_file() {
            // Made before copies were shared.
            let job = job.clone();
            std::thread::spawn(move || mark_content(&job.out, &job.file));
        }
        return job.tell(LightState::Ready, 1.0);
    }
    if easy_mark(&job.out).is_file() {
        return job.tell(LightState::NotNeeded, 0.0);
    }
    let mut q = queue();
    if q.closing || q.failed.contains(&job.out) {
        return job.tell(LightState::Failed, 0.0);
    }
    let lane = q.lane(&job.workspace, &job.slug);
    if let Some((_, progress)) = lane.running.as_ref().filter(|(r, _)| r.out == job.out) {
        return job.tell(LightState::Making, *progress);
    }
    let told = job.tell(LightState::Waiting, 0.0);
    let (workspace, slug) = (job.workspace.clone(), job.slug.clone());
    if !lane.waiting.iter().any(|w| w.out == job.out) {
        lane.waiting.push_back(job);
    }
    if !lane.working {
        lane.working = true;
        let app = app.clone();
        std::thread::spawn(move || work(&app, &workspace, &slug));
    }
    told
}

/// Remembers that a file plays well as it is. (Those called `.easy` hadn't looked at the sound.)
fn easy_mark(out: &Path) -> PathBuf {
    out.with_extension("plays")
}

fn work(app: &AppHandle, workspace: &str, slug: &str) {
    loop {
        let job = {
            let mut q = queue();
            let closing = q.closing;
            let lane = q.lane(workspace, slug);
            lane.running = None;
            lane.child = None;
            lane.stop = Arc::default();
            match lane.waiting.pop_front().filter(|_| !closing) {
                Some(job) => {
                    lane.running = Some((job.clone(), 0.0));
                    job
                }
                None => {
                    lane.working = false;
                    return;
                }
            }
        };
        let state = match make(app, &job) {
            Ok(state) => state,
            Err(e) => {
                log::info!("video: no light copy of {}: {e}", job.file.display());
                queue().failed.insert(job.out.clone());
                LightState::Failed
            }
        };
        // Stopped because its project is going away: nobody waits for an answer.
        if queue().lane(workspace, slug).running.is_some() {
            let _ = app.emit(EVENT, job.tell(state, 1.0));
        }
    }
}

#[derive(Default, Debug, Clone, PartialEq)]
struct Footage {
    codec: String,
    pix_fmt: String,
    side: u64,
    fps: f64,
    bits: f64,
    secs: f64,
    alpha: bool,
    hdr: bool,
    /// Its first sound's codec.
    sound: Option<String>,
    /// ffprobe's names for the kind of file: "mov,mp4,m4a,3gp,3g2,mj2", "avi"…
    container: String,
}

fn footage(json: &Value) -> Option<Footage> {
    let streams = json.get("streams")?.as_array()?;
    let kind = |k: &str| {
        streams
            .iter()
            .find(|s| s.get("codec_type").and_then(Value::as_str) == Some(k))
    };
    let s = kind("video")?;
    let text = |k: &str| s.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let num = |v: Option<&Value>| -> f64 {
        v.and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse().ok()))
            .unwrap_or(0.0)
    };
    let format = json.get("format");
    let pix_fmt = text("pix_fmt");
    Some(Footage {
        alpha: pix_fmt.starts_with("yuva")
            || pix_fmt.contains("rgba")
            || pix_fmt.contains("bgra")
            || s.get("tags")
                .is_some_and(|t| num(t.get("alpha_mode").or_else(|| t.get("ALPHA_MODE"))) > 0.0),
        codec: text("codec_name"),
        side: (num(s.get("width")) as u64).min(num(s.get("height")) as u64),
        fps: s
            .get("avg_frame_rate")
            .and_then(Value::as_str)
            .and_then(media::parse_rate)
            .unwrap_or(0.0),
        bits: num(s
            .get("bit_rate")
            .or_else(|| format.and_then(|f| f.get("bit_rate")))),
        secs: num(format.and_then(|f| f.get("duration"))),
        sound: kind("audio").map(|a| {
            a.get("codec_name")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string()
        }),
        container: format
            .and_then(|f| f.get("format_name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        hdr: matches!(
            text("color_transfer").as_str(),
            "smpte2084" | "arib-std-b67"
        ),
        pix_fmt,
    })
}

/// Whether the window plays it on any computer. HEVC, 10 bits and the rest depend on the graphics
/// card, or don't play at all.
fn plays(f: &Footage) -> bool {
    let eight = matches!(f.pix_fmt.as_str(), "yuv420p" | "yuvj420p" | "yuva420p");
    eight && matches!(f.codec.as_str(), "h264" | "vp8" | "vp9" | "av1")
}

/// Whether the window opens that kind of file, whatever is inside: not an AVI, an MPEG-TS or an FLV.
fn opens(f: &Footage) -> bool {
    f.container
        .split(',')
        .any(|c| matches!(c, "mp4" | "mov" | "webm" | "matroska" | "ogg"))
}

fn heard(codec: &str) -> bool {
    HEARD.contains(&codec) || codec.starts_with("pcm_")
}

/// Why a file's picture needs a copy, from what it says of itself; None when only its keyframes can
/// tell.
fn heavy(f: &Footage) -> Option<&'static str> {
    if !plays(f) {
        Some("format")
    } else if !opens(f) {
        Some("container")
    } else if f.alpha {
        None
    } else if f.side > EASY_SIDE {
        Some("size")
    } else if f.fps > EASY_FPS {
        Some("fps")
    } else if f.bits > EASY_BITS {
        Some("bitrate")
    } else {
        None
    }
}

/// The longest stretch without a keyframe in ffprobe's `pts_time,flags` lines, in seconds.
fn key_gap(lines: &str) -> f64 {
    let (mut last_key, mut end, mut gap) = (0.0_f64, 0.0_f64, 0.0_f64);
    for line in lines.lines() {
        let mut parts = line.split(',');
        let Some(at) = parts.next().and_then(|t| t.trim().parse::<f64>().ok()) else {
            continue;
        };
        end = end.max(at);
        if parts.next().is_some_and(|f| f.contains('K')) {
            gap = gap.max(at - last_key);
            last_key = at;
        }
    }
    gap.max(end - last_key)
}

fn strings(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| a.to_string()).collect()
}

fn look(tools: &Path, file: &Path) -> Result<Footage, String> {
    let mut args = strings(&[
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,codec_name,pix_fmt,width,height,avg_frame_rate,bit_rate,color_transfer:stream_tags=alpha_mode:format=format_name,duration,bit_rate",
        "-of",
        "json",
    ]);
    args.push(file.to_string_lossy().into_owned());
    let out = env::run_capture(env::toolchain().remotion(tools, &args)?, PROBE_TIMEOUT)?;
    if !out.ok() {
        return Err(out.tail());
    }
    serde_json::from_slice(&out.stdout)
        .ok()
        .as_ref()
        .and_then(footage)
        .ok_or_else(|| "it has no picture".into())
}

fn far_keys(tools: &Path, file: &Path) -> Result<bool, String> {
    let mut args = strings(&[
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "packet=pts_time,flags",
        "-of",
        "csv=p=0",
        "-read_intervals",
    ]);
    args.push(format!("%+{KEYS_LOOK}"));
    args.push(file.to_string_lossy().into_owned());
    let out = env::run_capture(env::toolchain().remotion(tools, &args)?, PROBE_TIMEOUT)?;
    Ok(out.ok() && key_gap(&String::from_utf8_lossy(&out.stdout)) > EASY_KEY_GAP)
}

/// Whether this ffmpeg reads the file's sound. It's a small one: of those the window doesn't play it
/// knows AC-3 (December 2026).
fn reads_sound(tools: &Path, file: &Path) -> Result<bool, String> {
    let mut args = strings(&["ffmpeg", "-v", "error", "-nostdin", "-i"]);
    args.push(file.to_string_lossy().into_owned());
    args.extend(strings(&["-map", "0:a:0", "-t", "0.2", "-f", "null", "-"]));
    Ok(env::run_capture(env::toolchain().remotion(tools, &args)?, PROBE_TIMEOUT)?.ok())
}

/// The ways to make a file's copy, best first; none when it plays as well as it can be made to.
/// `far`: its keyframes are far apart. `deaf`: its sound isn't heard, and it can be converted.
fn plan(f: &Footage, far: bool, deaf: bool) -> Vec<Way> {
    if heavy(f).is_some() || (far && !f.alpha) {
        ways()
    } else if deaf && !f.alpha {
        let mut all = vec![Way::Sound];
        all.extend(ways());
        all
    } else {
        Vec::new()
    }
}

fn make(app: &AppHandle, job: &Job) -> Result<LightState, String> {
    let dir = project::project_dir(&job.workspace, &job.slug)?;
    let tools = runtime::tools_for(app, &dir)?;
    let parent = job.out.parent().ok_or("no folder for it")?;
    fs::create_dir_all(parent).map_err(|e| format!("couldn't create {}: {e}", parent.display()))?;
    if take_another(job) {
        return Ok(LightState::Ready);
    }
    let mut f = look(&tools, &job.file)?;
    let mut deaf = f.sound.as_deref().is_some_and(|s| !heard(s));
    if deaf && !reads_sound(&tools, &job.file)? {
        // A copy with the picture alone is still worth making; one only for the sound isn't.
        log::info!(
            "video: the sound of {} ({}) can't be read",
            job.file.display(),
            f.sound.take().unwrap_or_default()
        );
        deaf = false;
    }
    let far = heavy(&f).is_none() && !f.alpha && far_keys(&tools, &job.file)?;
    let ways = plan(&f, far, deaf);
    if ways.is_empty() {
        let _ = fs::remove_file(job.out.with_extension("easy"));
        let _ = fs::write(easy_mark(&job.out), "");
        return Ok(LightState::NotNeeded);
    }
    let partial = job.out.with_extension("partial.mp4");
    let mut last = String::new();
    for how in ways {
        if queue().lane(&job.workspace, &job.slug).running.is_none() {
            return Err("its project is closing".into());
        }
        let tell = |progress: f64| {
            let mut q = queue();
            let Some((_, at)) = q.lane(&job.workspace, &job.slug).running.as_mut() else {
                return false;
            };
            *at = progress;
            drop(q);
            let _ = app.emit(EVENT, job.tell(LightState::Making, progress));
            true
        };
        let tell_waiting = {
            let (app, job) = (app.clone(), job.clone());
            move || {
                let at = queue()
                    .lane(&job.workspace, &job.slug)
                    .running
                    .as_ref()
                    .map(|(_, at)| *at);
                if let Some(at) = at {
                    let _ = app.emit(EVENT, job.tell(LightState::Waiting, at));
                }
            }
        };
        let name = turn_of(job);
        let (rank, stop) = {
            let mut q = queue();
            let rank = q.rank(&job.workspace, &job.slug);
            (rank, q.lane(&job.workspace, &job.slug).stop.clone())
        };
        let made = turns::run(
            turns::Ask {
                job: &name,
                rank,
                place: String::new(),
                resumes: false,
                stop: &stop,
                waits: Arc::new(tell_waiting),
            },
            || encode(&tools, (&name, job), &f, how, &partial, &tell),
        );
        match made {
            Ok(()) => {
                fs::rename(&partial, &job.out)
                    .map_err(|e| format!("couldn't write {}: {e}", job.out.display()))?;
                forget_older(&job.out);
                mark_content(&job.out, &job.file);
                return Ok(LightState::Ready);
            }
            Err(e) => {
                log::info!("video: light copy with {how:?}: {e}");
                last = e;
                if how == Way::Card {
                    card_works(Some(false));
                }
            }
        }
        let _ = fs::remove_file(&partial);
    }
    Err(last)
}

/// The asset's copies of a file that changed since.
fn forget_older(out: &Path) {
    let name = out
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    // <asset>-<file>-<version>-<side>.mp4
    let Some(asset) = name.rsplitn(4, '-').nth(3) else {
        return;
    };
    for e in fs::read_dir(out.parent().unwrap_or(out))
        .into_iter()
        .flatten()
        .flatten()
    {
        let other = e.file_name().to_string_lossy().into_owned();
        if other != name && other.rsplitn(4, '-').nth(3) == Some(asset) {
            let _ = fs::remove_file(e.path());
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Way {
    /// The picture as it is, and only the sound converted: seconds for an hour of video.
    Sound,
    /// The graphics card encodes.
    Card,
    Processor,
    /// Nothing that depends on the card or on the file's colours.
    Plain,
}

/// Whether the card's encoder works here, remembered after the first time it doesn't.
fn card_works(set: Option<bool>) -> bool {
    static WORKS: Mutex<bool> = Mutex::new(cfg!(any(windows, target_os = "linux")));
    let mut w = WORKS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(v) = set {
        *w = v;
    }
    *w
}

fn ways() -> Vec<Way> {
    if card_works(None) {
        vec![Way::Card, Way::Processor, Way::Plain]
    } else {
        vec![Way::Processor, Way::Plain]
    }
}

/// A third of the computer at most: the rest is for the window and the player.
fn threads() -> usize {
    let cores = std::thread::available_parallelism().map_or(2, |n| n.get());
    (cores / 3).clamp(1, 4)
}

/// HDR to the colours a screen shows, as a render does; without it they look washed out.
const TO_SCREEN: &str = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv";

/// The filter an HDR file needs to be looked at; None for any other.
pub(super) fn to_screen_colors(tools: &Path, file: &Path) -> Option<&'static str> {
    look(tools, file).ok().filter(|f| f.hdr).map(|_| TO_SCREEN)
}

fn encode_args(
    f: &Footage,
    how: Way,
    side: u32,
    threads: usize,
    file: &Path,
    out: &Path,
) -> Vec<String> {
    let threads = threads.to_string();
    let mut a = strings(&[
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-y",
        "-nostats",
        "-progress",
        "pipe:1",
    ]);
    if how == Way::Sound {
        // As the file has them: ffmpeg starts at the first sound, often a moment before the picture.
        a.push("-copyts".into());
    } else if how != Way::Plain {
        // Falls back to the processor by itself when the card can't decode the file.
        a.extend(strings(&["-hwaccel", "auto"]));
    }
    a.extend(strings(&["-threads", &threads, "-i"]));
    a.push(file.to_string_lossy().into_owned());
    a.extend(strings(&["-map", "0:v:0"]));
    if f.sound.is_some() {
        a.extend(strings(&["-map", "0:a:0"]));
    }
    if how == Way::Sound {
        a.extend(strings(&["-c:v", "copy"]));
    } else {
        a.extend(picture_args(f, how, side, &threads));
    }
    a.extend(strings(&[
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        // Two channels at most, and one stays alone: made into two here, it would lose 3 dB.
        "-af",
        "aformat=channel_layouts=stereo|mono",
        "-movflags",
        "+faststart",
    ]));
    a.push(out.to_string_lossy().into_owned());
    a
}

/// What makes the picture light.
fn picture_args(f: &Footage, how: Way, side: u32, threads: &str) -> Vec<String> {
    // Its own short side at most, the other one even.
    let mut filter = format!(
        "scale=w='if(gt(iw,ih),-2,min(iw,{side}))':h='if(gt(iw,ih),min(ih,{side}),-2)':flags=fast_bilinear"
    );
    if f.hdr && how != Way::Plain {
        filter += ",";
        filter += TO_SCREEN;
    }
    filter += ",format=yuv420p";
    // The same frames at the same times, also when they aren't evenly spaced (phones): a cut lands
    // on the same picture with the copy and with the original.
    let mut a = strings(&[
        "-vf",
        &filter,
        "-fps_mode",
        "passthrough",
        "-enc_time_base",
        "-1",
    ]);
    a.extend(strings(if how == Way::Card {
        &[
            "-c:v",
            "h264_nvenc",
            "-preset",
            "p1",
            "-rc",
            "vbr",
            "-cq",
            "27",
            "-b:v",
            "0",
            // Without it the card only makes the keyframes of `-g`, one every two seconds at 30 fps.
            "-forced-idr",
            "1",
        ]
    } else {
        &[
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-tune",
            "fastdecode",
            "-crf",
            "24",
        ]
    }));
    a.extend(strings(&[
        "-threads",
        threads,
        "-g",
        "60",
        "-bf",
        "0",
        "-force_key_frames",
        "expr:gte(t,n_forced*0.5)",
    ]));
    a
}

/// `tell` gets how far it is, and answers whether to go on.
fn encode(
    tools: &Path,
    (name, job): (&str, &Job),
    f: &Footage,
    how: Way,
    out: &Path,
    tell: &dyn Fn(f64) -> bool,
) -> Result<(), String> {
    let args = encode_args(f, how, side(), threads(), &job.file, out);
    let mut cmd = env::toolchain().remotion(tools, &args)?;
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = super::render::spawn_render_process(&mut cmd)
        .map_err(|e| format!("couldn't start ffmpeg: {e}"))?;
    let stdout = child.stdout.take();
    let errors = child.stderr.take().map(|e| {
        std::thread::spawn(move || {
            let lines: Vec<String> = BufReader::new(e).lines().map_while(Result::ok).collect();
            env::tail_lines(&lines.join("\n"), 6)
        })
    });
    let child = Arc::new(Mutex::new(child));
    queue().lane(&job.workspace, &job.slug).child = Some(child.clone());
    turns::started(name, &child);
    let mut told = 0.0;
    for line in stdout
        .into_iter()
        .flat_map(|o| BufReader::new(o).lines())
        .map_while(Result::ok)
    {
        let Some(progress) = progress_of(&line, f.secs) else {
            continue;
        };
        // Every few percent: each one repaints the media panel.
        if progress - told >= 0.04 {
            told = progress;
            if !tell(progress) {
                break;
            }
        }
    }
    turns::ended(name);
    let ended = child
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .wait()
        .map_err(|e| e.to_string())?;
    let errors = errors.and_then(|t| t.join().ok()).unwrap_or_default();
    if ended.success() && out.is_file() {
        Ok(())
    } else {
        Err(errors)
    }
}

/// How far ffmpeg's `out_time_us=…` line says it is.
fn progress_of(line: &str, secs: f64) -> Option<f64> {
    let us: f64 = line.strip_prefix("out_time_us=")?.trim().parse().ok()?;
    (secs > 0.0).then(|| (us / 1_000_000.0 / secs).clamp(0.0, 0.99))
}

/// The project's folder is going away: its copies stop, so nothing holds its files.
pub fn stop(workspace: &str, slug: &str) {
    let child = {
        let mut q = queue();
        let lane = q.lane(workspace, slug);
        lane.waiting.clear();
        lane.running = None;
        lane.stop.store(true, Ordering::SeqCst);
        lane.child.take()
    };
    kill(child);
}

pub fn shutdown_all() {
    let children: Vec<_> = {
        let mut q = queue();
        q.closing = true;
        q.lanes
            .iter_mut()
            .map(|lane| {
                lane.waiting.clear();
                lane.running = None;
                lane.stop.store(true, Ordering::SeqCst);
                lane.child.take()
            })
            .collect()
    };
    children.into_iter().for_each(kill);
}

// The same file in two projects: its copy is made once, and each has it.

/// How much of a file tells it from any other, besides its size: pieces all along it, read in a moment also
/// from one of several gigabytes. An edit changes the size, and a copy is only to look at.
const PIECES: u64 = 16;
const PIECE: usize = 64 * 1024;

fn content_key(file: &Path) -> Option<String> {
    let mut f = fs::File::open(file).ok()?;
    let size = f.metadata().ok()?.len();
    let mut h = Sha256::new();
    h.update(size.to_le_bytes());
    let mut piece = vec![0; PIECE];
    for i in 0..PIECES {
        let at = size.saturating_sub(PIECE as u64) / (PIECES - 1) * i;
        f.seek(SeekFrom::Start(at)).ok()?;
        let mut had = 0;
        while had < PIECE {
            match f.read(&mut piece[had..]).ok()? {
                0 => break,
                n => had += n,
            }
        }
        h.update(&piece[..had]);
    }
    Some(format!("{size:x}-{:x}", h.finalize()))
}

/// Beside a copy, what its original holds.
fn same_mark(out: &Path) -> PathBuf {
    out.with_extension("same")
}

fn mark_content(out: &Path, file: &Path) {
    if let Some(key) = content_key(file) {
        let _ = fs::write(same_mark(out), key);
    }
}

/// Takes the copy another project has of the same file. True when there was one.
fn take_another(job: &Job) -> bool {
    // <projects>/<workspace>/video/<project>/light/<copy>
    let Some(projects) = job.out.ancestors().nth(5) else {
        return false;
    };
    let mut key = None;
    for copy in copies_in(projects) {
        let mine = key.get_or_insert_with(|| content_key(&job.file));
        let Some(mine) = mine else { return false };
        if copy != job.out
            && fs::read_to_string(same_mark(&copy)).is_ok_and(|k| k == *mine)
            && (fs::hard_link(&copy, &job.out).is_ok() || fs::copy(&copy, &job.out).is_ok())
        {
            forget_older(&job.out);
            let _ = fs::write(same_mark(&job.out), mine);
            return true;
        }
    }
    false
}

/// The copies every project has, made as they are made now, that say what they are of.
fn copies_in(projects: &Path) -> Vec<PathBuf> {
    let inside = |dir: PathBuf| {
        fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
    };
    let made = format!("-{VERSION}-{}", side());
    inside(projects.to_path_buf())
        .flat_map(|w| inside(w.join("video")))
        .flat_map(|p| inside(p.join(DIR)))
        .filter(|f| f.extension().is_some_and(|x| x == "same"))
        .filter(|f| {
            f.file_stem()
                .is_some_and(|s| s.to_string_lossy().ends_with(&made))
        })
        .map(|f| f.with_extension("mp4"))
        .filter(|f| f.is_file())
        .collect()
}

fn kill(child: Option<Arc<Mutex<Child>>>) {
    if let Some(c) = child {
        env::kill_tree(&mut c.lock().unwrap_or_else(|e| e.into_inner()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn phone() -> Footage {
        Footage {
            codec: "h264".into(),
            pix_fmt: "yuv420p".into(),
            side: 1080,
            fps: 30.0,
            bits: 12_000_000.0,
            secs: 20.0,
            sound: Some("aac".into()),
            container: "mov,mp4,m4a,3gp,3g2,mj2".into(),
            ..Footage::default()
        }
    }

    #[test]
    fn makes_a_copy_for_what_is_not_heard_or_opened() {
        let with = |sound: &str, container: &str| Footage {
            sound: Some(sound.into()),
            container: container.into(),
            ..phone()
        };
        for s in ["aac", "opus", "pcm_s24le"] {
            assert!(heard(s), "{s}");
        }
        for s in ["ac3", "eac3", "dts", "truehd", "mp2", "alac", "amr_nb"] {
            assert!(!heard(s), "{s}");
        }
        assert_eq!(heavy(&with("aac", "matroska,webm")), None);
        for c in ["avi", "mpegts", "flv"] {
            assert_eq!(heavy(&with("aac", c)), Some("container"), "{c}");
        }
        assert!(plan(&phone(), false, false).is_empty());
        // Only the sound: the picture is copied first, and made again if that can't be.
        let sound = plan(&with("ac3", "matroska,webm"), false, true);
        assert_eq!((sound[0], sound.len() > 1), (Way::Sound, true));
        // The picture needs one anyway: it is made whole.
        assert!(!plan(&phone(), true, true).contains(&Way::Sound));
        assert!(!plan(&with("ac3", "avi"), false, true).contains(&Way::Sound));
        // An overlay would lose its transparency.
        let overlay = Footage {
            alpha: true,
            ..phone()
        };
        assert!(plan(&overlay, true, true).is_empty());
    }

    #[test]
    fn copies_the_picture_when_only_the_sound_is_converted() {
        let args = |f: &Footage, how| {
            encode_args(f, how, 720, 2, Path::new("in.mkv"), Path::new("out.mp4")).join(" ")
        };
        let a = args(&phone(), Way::Sound);
        assert!(a.contains("-copyts -threads 2 -i in.mkv") && a.contains("-c:v copy -c:a aac"));
        assert!(!a.contains("-vf") && !a.contains("libx264"));
        let silent = Footage {
            sound: None,
            ..phone()
        };
        assert!(!args(&silent, Way::Plain).contains("0:a:0"));
    }

    #[test]
    fn says_which_footage_is_heavy() {
        assert_eq!(heavy(&phone()), None);
        assert_eq!(
            heavy(&Footage {
                side: 2160,
                ..phone()
            }),
            Some("size")
        );
        assert_eq!(
            heavy(&Footage {
                fps: 120.0,
                ..phone()
            }),
            Some("fps")
        );
        assert_eq!(
            heavy(&Footage {
                bits: 60_000_000.0,
                ..phone()
            }),
            Some("bitrate")
        );
        assert_eq!(
            heavy(&Footage {
                codec: "hevc".into(),
                ..phone()
            }),
            Some("format")
        );
        assert_eq!(
            heavy(&Footage {
                pix_fmt: "yuv420p10le".into(),
                ..phone()
            }),
            Some("format")
        );
        // H.264 has no transparency: an overlay keeps its own file, however big.
        let overlay = Footage {
            codec: "vp9".into(),
            side: 2160,
            alpha: true,
            ..phone()
        };
        assert_eq!(heavy(&overlay), None);
    }

    #[test]
    fn reads_what_ffprobe_says() {
        let f = footage(&json!({
            "streams": [{ "codec_type": "audio", "codec_name": "eac3" }, { "codec_type": "video", "codec_name": "hevc", "pix_fmt": "yuv420p10le", "width": 2160, "height": 3840,
                "avg_frame_rate": "60000/1001", "color_transfer": "arib-std-b67" }],
            "format": { "format_name": "matroska,webm", "duration": "12.5", "bit_rate": "41000000" }
        }))
        .unwrap();
        assert_eq!(
            (f.side, f.hdr, f.alpha, f.secs, f.bits),
            (2160, true, false, 12.5, 41_000_000.0)
        );
        assert!((f.fps - 59.94).abs() < 0.01);
        assert_eq!(
            (f.sound.as_deref(), f.container.as_str()),
            (Some("eac3"), "matroska,webm")
        );
        let vp9 = footage(&json!({ "streams": [{ "codec_type": "video", "codec_name": "vp9", "pix_fmt": "yuv420p", "tags": { "alpha_mode": "1" } }] })).unwrap();
        assert!(vp9.alpha);
        assert!(footage(&json!({ "streams": [] })).is_none());
    }

    #[test]
    fn measures_the_space_between_keyframes() {
        assert_eq!(key_gap("0.0,K__\n0.5,___\n1.0,K__\n1.5,___\n"), 1.0);
        // One keyframe in all that was read.
        assert_eq!(key_gap("0.0,K__\n4.0,___\n12.0,___\n"), 12.0);
        assert_eq!(key_gap("N/A,K__\n"), 0.0);
    }

    #[test]
    fn keeps_the_frames_and_their_times() {
        let a = encode_args(
            &phone(),
            Way::Processor,
            720,
            2,
            Path::new("in.mp4"),
            Path::new("out.mp4"),
        )
        .join(" ");
        assert!(
            a.contains("-fps_mode passthrough") && a.contains("-bf 0") && a.contains("libx264")
        );
        assert!(!a.contains("tonemap"));
        let hdr = Footage {
            hdr: true,
            ..phone()
        };
        assert!(
            encode_args(&hdr, Way::Card, 720, 2, Path::new("i"), Path::new("o"))
                .join(" ")
                .contains("tonemap")
        );
        assert!(
            encode_args(&phone(), Way::Card, 720, 2, Path::new("i"), Path::new("o"))
                .join(" ")
                .contains("-forced-idr 1")
        );
        // The last try depends on nothing of the computer's.
        let plain = encode_args(&hdr, Way::Plain, 720, 2, Path::new("i"), Path::new("o")).join(" ");
        assert!(
            !plain.contains("hwaccel") && !plain.contains("tonemap") && !plain.contains("nvenc")
        );
    }

    /// With real footage: `NYXS_VIDEO_TOOLS_RUNTIME` is a runtime's folder and `NYXS_LIGHT_FOOTAGE` the
    /// heavy files, separated by `;`. Every way gives a file the window plays, with the same pictures.
    #[test]
    #[ignore]
    fn copies_real_footage() {
        let tools = PathBuf::from(std::env::var("NYXS_VIDEO_TOOLS_RUNTIME").unwrap());
        let times = |file: &Path| -> Vec<f64> {
            let mut args = strings(&[
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                // An AVI's packets say no time; its frames do.
                "frame=best_effort_timestamp_time",
                "-of",
                "csv=p=0",
            ]);
            args.push(file.to_string_lossy().into_owned());
            let out = env::run_capture(
                env::toolchain().remotion(&tools, &args).unwrap(),
                PROBE_TIMEOUT,
            )
            .unwrap();
            let mut t: Vec<f64> = String::from_utf8_lossy(&out.stdout)
                .lines()
                .filter_map(|l| l.trim().trim_end_matches(',').parse().ok())
                .collect();
            t.sort_by(f64::total_cmp);
            let first = t[0];
            t.iter().map(|x| x - first).collect()
        };
        for file in std::env::var("NYXS_LIGHT_FOOTAGE")
            .unwrap()
            .split(';')
            .map(PathBuf::from)
        {
            let mut f = look(&tools, &file).unwrap();
            let mut deaf = f.sound.as_deref().is_some_and(|s| !heard(s));
            if deaf && !reads_sound(&tools, &file).unwrap() {
                println!("{:?} can't be read", f.sound.take());
                deaf = false;
            }
            println!(
                "{}: {f:?} -> {:?}, keyframes far apart: {}",
                file.display(),
                heavy(&f),
                far_keys(&tools, &file).unwrap()
            );
            let all = if deaf && opens(&f) && plays(&f) {
                vec![Way::Sound, Way::Card, Way::Processor, Way::Plain]
            } else {
                vec![Way::Card, Way::Processor, Way::Plain]
            };
            for how in all {
                let out = std::env::temp_dir()
                    .join(format!("nyxs-light-{how:?}-{}.mp4", std::process::id()));
                let start = std::time::Instant::now();
                if let Err(e) = encode(&tools, ("", &job_for(&file, &out)), &f, how, &out, &|_| {
                    true
                }) {
                    println!("  {how:?}: {e}");
                    assert_eq!(how, Way::Card, "only the card may be missing");
                    continue;
                }
                let copy = look(&tools, &out).unwrap();
                println!(
                    "  {how:?}: {:.1} s, {} KB, {}p {}",
                    start.elapsed().as_secs_f64(),
                    fs::metadata(&out).unwrap().len() / 1024,
                    copy.side,
                    copy.codec
                );
                assert!(plays(&copy) && opens(&copy));
                assert!(
                    how == Way::Sound
                        || (heavy(&copy).is_none() && !far_keys(&tools, &out).unwrap())
                );
                assert_eq!(copy.sound.as_deref(), f.sound.as_ref().map(|_| "aac"));
                let (a, b) = (times(&file), times(&out));
                // An AVI doesn't tell the time of its last frames when they were coded out of order.
                let untold = if f.container == "avi" {
                    b.len() - a.len()
                } else {
                    0
                };
                assert!(untold < 4);
                assert_eq!(a.len() + untold, b.len(), "{how:?} lost or repeated frames");
                assert!(
                    a.iter().zip(&b).all(|(x, y)| (x - y).abs() < 0.002),
                    "{how:?} moved frames"
                );
                let _ = fs::remove_file(&out);
            }
        }
    }

    #[test]
    fn follows_ffmpegs_progress() {
        assert_eq!(progress_of("out_time_us=5000000", 20.0), Some(0.25));
        assert_eq!(progress_of("out_time_us=99000000", 20.0), Some(0.99));
        assert_eq!(progress_of("out_time_us=N/A", 20.0), None);
        assert_eq!(progress_of("speed=3x", 20.0), None);
    }

    #[test]
    fn drops_the_copies_of_a_file_that_changed() {
        let dir = std::env::temp_dir().join(format!("nyxs-light-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        for n in [
            "asset-a-0001-1-720.mp4",
            "asset-a-0002-1-720.mp4",
            "asset-b-0001-1-720.mp4",
        ] {
            fs::write(dir.join(n), "").unwrap();
        }
        forget_older(&dir.join("asset-a-0002-1-720.mp4"));
        let mut left: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(left, ["asset-a-0002-1-720.mp4", "asset-b-0001-1-720.mp4"]);
        let _ = fs::remove_dir_all(&dir);
    }

    fn job_for(file: &Path, out: &Path) -> Job {
        Job {
            workspace: "w".into(),
            slug: "s".into(),
            asset_id: "a".into(),
            file: file.into(),
            out: out.into(),
        }
    }

    #[test]
    fn a_file_in_two_projects_has_its_copy_made_once() {
        let root = std::env::temp_dir().join(media::new_id("nyxs-light-same"));
        let light = |project: &str| {
            let dir = root.join("ws").join("video").join(project).join(DIR);
            fs::create_dir_all(&dir).unwrap();
            dir
        };
        let name = |asset: &str| format!("{asset}-0123-{VERSION}-{}.mp4", side());
        let film: Vec<u8> = (0..3_000_000u32).map(|i| (i / 7) as u8).collect();
        let (file, same, other) = (root.join("a.mkv"), root.join("b.mkv"), root.join("c.mkv"));
        fs::create_dir_all(&root).unwrap();
        fs::write(&file, &film).unwrap();
        fs::write(&same, &film).unwrap();
        let mut changed = film;
        changed[1_400_000..1_600_000].fill(9);
        fs::write(&other, &changed).unwrap();

        let made = light("one").join(name("x"));
        fs::write(&made, "the copy").unwrap();
        // One that doesn't say what it is of isn't taken.
        let wanted = job_for(&same, &light("two").join(name("y")));
        assert!(!take_another(&wanted));
        mark_content(&made, &file);
        assert!(take_another(&wanted));
        assert_eq!(fs::read_to_string(&wanted.out).unwrap(), "the copy");
        // And it serves others, also when the first project goes away.
        fs::remove_dir_all(root.join("ws").join("video").join("one")).unwrap();
        assert!(take_another(&job_for(
            &file,
            &light("three").join(name("z"))
        )));
        assert!(!take_another(&job_for(
            &other,
            &light("four").join(name("w"))
        )));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn the_project_on_screen_goes_first() {
        let mut q = Queue::default();
        q.lane("w", "a");
        q.lane("w", "b");
        q.lane("w", "a");
        assert_eq!(q.lanes.len(), 2);
        q.shown = Some(("w".into(), "b".into()));
        assert_eq!(q.rank("w", "b"), turns::Rank::Shown);
        assert_eq!(q.rank("w", "a"), turns::Rank::Copy);
    }
}
