//! How loud a file is along it, for the clips that move with the music (`motion.loop.sync` in the timeline):
//! fifty bytes a second, from silence to the loudest it gets, with more weight on the low notes. Read once and
//! kept by source file, in `<cache>/levels/<asset>-<file>.level`, so each song is listened to once.
//!
//! ffmpeg only decodes; what it writes is measured here as it comes, and nothing of the sound stays in memory.

use std::collections::BTreeSet;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter};

use super::{env, media, project, render, runtime, sound, sound_format, tools, turns};

/// Under the project's cache.
pub const DIR: &str = "levels";
/// Values a second: a picture of 60 a second never waits for one more than it shows.
const RATE: usize = 50;
/// Enough for the low notes and the beat, and six times less to go through than the file's own.
const HEARD_HZ: usize = 8000;
const HOP: usize = HEARD_HZ / RATE;
/// Goes in the files' name: up when what they say changes.
const VERSION: u32 = 1;

/// As the engine takes it (`SoundLevel` in motionLook.ts).
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Level {
    rate: usize,
    /// In base64, a byte for each value.
    data: String,
}

/// Measures a sound as it comes, a stretch at a time.
struct Meter {
    /// Two one-pole filters in a row, which leave what is under 160 Hz.
    low: [f32; 2],
    pull: f32,
    low_sum: f32,
    full_sum: f32,
    count: usize,
    steps: Vec<f32>,
}

impl Meter {
    fn new() -> Self {
        Self {
            low: [0.0; 2],
            pull: 1.0 - (-std::f32::consts::TAU * 160.0 / HEARD_HZ as f32).exp(),
            low_sum: 0.0,
            full_sum: 0.0,
            count: 0,
            steps: Vec::new(),
        }
    }

    fn hear(&mut self, sample: i16) {
        let v = f32::from(sample) / 32768.0;
        self.low[0] += self.pull * (v - self.low[0]);
        self.low[1] += self.pull * (self.low[0] - self.low[1]);
        self.low_sum += self.low[1] * self.low[1];
        self.full_sum += v * v;
        self.count += 1;
        if self.count == HOP {
            self.close();
        }
    }

    fn close(&mut self) {
        let n = self.count.max(1) as f32;
        let (low, full) = ((self.low_sum / n).sqrt(), (self.full_sum / n).sqrt());
        self.steps.push(low * 0.75 + full * 0.25);
        (self.low_sum, self.full_sum, self.count) = (0.0, 0.0, 0);
    }

    /// From its quiet to its loud moments, 0 to 255. It goes up at once and comes down in a moment, or
    /// what follows it would tremble.
    fn finish(mut self) -> Vec<u8> {
        if self.count > 0 {
            self.close();
        }
        let steps = self.steps;
        if steps.is_empty() {
            return Vec::new();
        }
        let mut sorted = steps.clone();
        let mut part = |share: f32| {
            let at = ((sorted.len() - 1) as f32 * share).round() as usize;
            *sorted.select_nth_unstable_by(at, f32::total_cmp).1
        };
        let (quiet, loud) = (part(0.2), part(0.98));
        // Under -50 dB there is nothing to go with.
        if loud < 0.0032 {
            return vec![0; steps.len()];
        }
        // A song that is always loud still has its beat: it's told from what never stops sounding. One that
        // hardly changes has none, and what it changes isn't made up.
        let base = if loud - quiet > loud * 0.15 {
            quiet * 0.6
        } else {
            0.0
        };
        let fall = (-1.0 / (RATE as f32 * 0.16)).exp();
        let mut now = 0.0f32;
        steps
            .iter()
            .map(|v| {
                let v = ((v - base) / (loud - base)).clamp(0.0, 1.0);
                now = v.max(now * fall);
                (now * 255.0).round() as u8
            })
            .collect()
    }
}

/// The files the moving clips of a timeline, or of one of its compositions, go with: `followedSounds` in
/// timelineSchema.ts.
fn followed(timeline: &Value, composition: Option<&str>) -> BTreeSet<String> {
    fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
        v.get(k)
            .and_then(Value::as_array)
            .map_or(&[], Vec::as_slice)
    }
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let mut out = BTreeSet::new();
    for comp in list(timeline, "compositions") {
        if composition.is_some_and(|id| comp.get("id").and_then(Value::as_str) != Some(id)) {
            continue;
        }
        let tracks = list(comp, "tracks");
        // The sound each loop names, when it does.
        let loops: Vec<Option<String>> = tracks
            .iter()
            .flat_map(|t| list(t, "clips"))
            .filter_map(|c| c.get("motion")?.get("loop"))
            .filter(|l| l.get("sync").and_then(Value::as_str) == Some("music"))
            .map(|l| text(l, "sound"))
            .collect();
        if loops.is_empty() {
            continue;
        }
        let is = |t: &Value, k: &str| t.get(k).and_then(Value::as_bool).unwrap_or(false);
        let heard: Vec<&Value> = tracks
            .iter()
            .filter(|t| !is(t, "muted") && !is(t, "hidden"))
            .flat_map(|t| list(t, "clips"))
            .filter(|c| {
                matches!(
                    c.get("type").and_then(Value::as_str),
                    Some("video" | "audio")
                )
            })
            .filter(|c| c.get("volume").and_then(Value::as_f64) != Some(0.0))
            .collect();
        let id = |c: &Value| {
            c.get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        };
        let music = |c: &&&Value| {
            c.get("beats").is_some()
                || (c.get("type").and_then(Value::as_str) == Some("audio")
                    && id(c).starts_with("music-"))
        };
        for sound in loops {
            let named: Vec<&&Value> = heard.iter().filter(|c| Some(id(c)) == sound).collect();
            let of = if !named.is_empty() {
                named
            } else {
                let music: Vec<&&Value> = heard.iter().filter(music).collect();
                if music.is_empty() {
                    heard.iter().collect()
                } else {
                    music
                }
            };
            out.extend(of.into_iter().filter_map(|c| text(c, "assetId")));
        }
    }
    out
}

fn kept_at(cache: &Path, asset_id: &str, file: &Path) -> PathBuf {
    cache.join(DIR).join(format!(
        "{}-{}-{VERSION}.level",
        media::safe_id(asset_id),
        media::file_key(file)
    ))
}

fn as_level(bytes: &[u8]) -> Level {
    Level {
        rate: RATE,
        data: STANDARD.encode(bytes),
    }
}

/// The level of a whole file. One without sound, or in a format that can't be read, is silence: it plays so.
/// `tell` gets the seconds heard so far.
fn listen(
    tools: &Path,
    asset: &Value,
    file: &Path,
    job: &str,
    stop: &AtomicBool,
    tell: &dyn Fn(f64),
) -> Result<Vec<u8>, String> {
    let filter = format!("aresample={HEARD_HZ}:async=1:first_pts=0");
    let path = file.to_string_lossy();
    let args: Vec<String> = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-i",
        &path,
        "-vn",
        "-af",
        &filter,
        "-ac",
        "1",
        "-c:a",
        "pcm_s16le",
        "-f",
        "wav",
        "pipe:1",
    ]
    .iter()
    .map(|a| a.to_string())
    .collect();
    let mut cmd = env::toolchain().remotion(tools, &args)?;
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = render::spawn_render_process(&mut cmd)
        .map_err(|e| format!("Couldn't start ffmpeg: {e}"))?;
    let out = child.stdout.take();
    let errors = child.stderr.take().map(|e| {
        std::thread::spawn(move || {
            let lines: Vec<String> = BufReader::new(e).lines().map_while(Result::ok).collect();
            lines.join("\n")
        })
    });
    let child = Arc::new(Mutex::new(child));
    turns::started(job, &child);
    let mut meter = Meter::new();
    if let Some(mut out) = out {
        let mut buf = vec![0u8; 64 * 1024];
        // The WAV's header until it's whole, then the odd byte a read may leave.
        let mut rest: Vec<u8> = Vec::new();
        let mut started = false;
        let mut told = 0;
        loop {
            if stop.load(Ordering::SeqCst) {
                env::kill_tree(&mut child.lock().unwrap_or_else(|e| e.into_inner()));
                return Err("Cancelled.".into());
            }
            let n = match out.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            rest.extend_from_slice(&buf[..n]);
            if !started {
                let Some(from) = media::wav_data(&rest) else {
                    continue;
                };
                rest.drain(..from);
                started = true;
            }
            let whole = rest.len() / 2 * 2;
            for pair in rest[..whole].as_chunks::<2>().0 {
                meter.hear(i16::from_le_bytes(*pair));
            }
            rest.drain(..whole);
            // Every ten seconds of sound.
            if meter.steps.len() - told >= RATE * 10 {
                told = meter.steps.len();
                tell(told as f64 / RATE as f64);
            }
        }
    }
    turns::ended(job);
    let ended = child
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .wait()
        .map_err(|e| e.to_string())?;
    let errors = errors.and_then(|t| t.join().ok()).unwrap_or_default();
    if ended.success() {
        return Ok(meter.finish());
    }
    if errors.contains("does not contain any stream")
        || errors.contains("matches no streams")
        || sound_format::explain(asset, &errors).is_some()
    {
        return Ok(Vec::new());
    }
    Err(format!(
        "The sound of {} couldn't be read: {}",
        file.display(),
        env::tail_lines(&errors, 6)
    ))
}

/// Where a file's level is asked for from.
struct Wanted<'a> {
    tools: &'a Path,
    /// The project's folder.
    dir: &'a Path,
    cache: &'a Path,
    job: &'a str,
    rank: turns::Rank,
    steps: &'a Arc<turns::Steps>,
}

fn level_of(want: &Wanted, asset_id: &str) -> Result<Vec<u8>, String> {
    let (asset, file) = project::find_asset(want.dir, asset_id)?;
    let kept = kept_at(want.cache, asset_id, &file);
    if let Ok(bytes) = fs::read(&kept) {
        return Ok(bytes);
    }
    let secs = asset
        .get("durationInFrames")
        .and_then(Value::as_f64)
        .zip(asset.get("fps").and_then(Value::as_f64))
        .map_or(0.0, |(frames, fps)| frames / fps.max(1.0));
    let turn = sound::Turn {
        job: want.job,
        rank: want.rank,
        place: &kept,
        resumes: false,
        steps: want.steps,
    };
    sound::in_turn(turn, |stop| {
        // Another clip of the same song may have asked for it meanwhile.
        if let Ok(bytes) = fs::read(&kept) {
            return Ok(bytes);
        }
        let bytes = listen(want.tools, &asset, &file, want.job, stop, &|at| {
            want.steps.tell(tools::ToolProgress {
                job_id: want.job.into(),
                stage: "level".into(),
                progress: (secs > 0.0).then(|| (at / secs).min(0.99)),
                ..Default::default()
            })
        })?;
        if let Some(parent) = kept.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Couldn't create {}: {e}", parent.display()))?;
        }
        crate::agent::text_io::write_atomic(&kept, &bytes)
            .map_err(|e| format!("Couldn't keep the level of a sound: {e}"))?;
        Ok(bytes)
    })
}

/// The level of an asset's sound, for the editor's player: at once when it was heard before.
pub fn find(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    asset_id: &str,
    job: Option<String>,
) -> Result<Level, String> {
    let dir = project::project_dir(workspace, slug)?;
    let job = job.unwrap_or_else(tools::new_job_id);
    let to = app.clone();
    let steps = turns::Steps::new(&job, "level", move |p| {
        let _ = to.emit("video-tool-progress", p);
    });
    let want = Wanted {
        tools: &runtime::tools_for(app, &dir)?,
        dir: &dir,
        cache: &project::cache_dir(workspace, slug)?,
        job: &job,
        rank: turns::Rank::Short,
        steps: &steps,
    };
    level_of(&want, asset_id).map(|bytes| as_level(&bytes))
}

/// The levels a script that draws the saved project needs, by asset id; None when no clip moves with the music.
/// What isn't there is heard now, before the script takes its turn. A sound that can't be read is an error: the
/// clips would go out still, without a word about it.
pub fn for_script(
    tools_dir: &Path,
    workspace: &str,
    slug: &str,
    composition: Option<&str>,
) -> Result<Option<Value>, String> {
    let dir = project::project_dir(workspace, slug)?;
    let assets = followed(&project::read_timeline_value(&dir)?, composition);
    if assets.is_empty() {
        return Ok(None);
    }
    let job = tools::new_job_id();
    let steps = turns::Steps::new(&job, "level", |_| ());
    let want = Wanted {
        tools: tools_dir,
        dir: &dir,
        cache: &project::cache_dir(workspace, slug)?,
        job: &job,
        rank: turns::Rank::Export,
        steps: &steps,
    };
    let mut out = Map::new();
    for asset in assets {
        let level = as_level(&level_of(&want, &asset)?);
        out.insert(asset, json!(level));
    }
    Ok(Some(Value::Object(out)))
}

/// The same for pictures to look at, which may go out without one.
pub fn for_pictures(tools_dir: &Path, workspace: &str, slug: &str) -> Option<Value> {
    for_script(tools_dir, workspace, slug, None).unwrap_or_else(|e| {
        log::info!("video: the level of a sound: {e}");
        None
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two seconds of a note with a hit of 60 Hz every half a second.
    fn song(beat: f32, note: f32) -> Vec<u8> {
        let mut meter = Meter::new();
        for i in 0..HEARD_HZ * 2 {
            let t = i as f32 / HEARD_HZ as f32;
            let since = t % 0.5;
            let hit = (std::f32::consts::TAU * 60.0 * t).sin() * (-since * 18.0).exp() * beat;
            let tune = (std::f32::consts::TAU * 1200.0 * t).sin() * note;
            meter.hear(((hit + tune) * 32000.0) as i16);
        }
        meter.finish()
    }

    #[test]
    fn follows_the_beat_and_not_the_tune() {
        let level = song(0.7, 0.15);
        assert_eq!(level.len(), RATE * 2);
        for beat in [25, 50, 75] {
            let hit = *level[beat..beat + 4].iter().max().unwrap();
            let before = level[beat - 2];
            assert!(hit > 200, "the hit at {beat} is {hit}");
            assert!(before < hit / 2, "before {beat} it is {before}");
        }
    }

    #[test]
    fn a_quiet_song_moves_things_as_much_as_a_loud_one() {
        let (loud, soft) = (song(0.7, 0.15), song(0.07, 0.015));
        let far = loud
            .iter()
            .zip(&soft)
            .map(|(a, b)| a.abs_diff(*b))
            .max()
            .unwrap();
        assert!(far <= 6, "they differ by {far}");
    }

    #[test]
    fn silence_and_nothing_stay_still() {
        let mut meter = Meter::new();
        (0..HEARD_HZ).for_each(|i| meter.hear((i % 3) as i16));
        assert!(meter.finish().iter().all(|v| *v == 0));
        assert!(Meter::new().finish().is_empty());
    }

    #[test]
    fn goes_with_the_same_sounds_as_the_engine() {
        // The same file as `motionLook.test.ts`.
        let cases: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/followed_sounds.json"))
                .unwrap();
        for case in cases.as_array().unwrap() {
            let timeline = json!({ "compositions": [case["composition"]] });
            let want: BTreeSet<String> = case["assets"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_string())
                .collect();
            assert_eq!(followed(&timeline, None), want, "{}", case["name"]);
        }
    }

    /// `NYXS_VIDEO_TOOLS_RUNTIME=<runtime> NYXS_LEVEL_SONG=<file> cargo test --release --lib video::level --
    /// --ignored --nocapture`: a song of 4 minutes has to take under 2 s.
    #[test]
    #[ignore]
    fn a_real_song_is_quick() {
        let tools = PathBuf::from(std::env::var("NYXS_VIDEO_TOOLS_RUNTIME").unwrap());
        let file = PathBuf::from(std::env::var("NYXS_LEVEL_SONG").unwrap());
        let start = std::time::Instant::now();
        let asset = json!({ "name": "song" });
        let level = listen(
            &tools,
            &asset,
            &file,
            "bench",
            &AtomicBool::new(false),
            &|_| (),
        )
        .unwrap();
        let (secs, took) = (level.len() as f64 / RATE as f64, start.elapsed());
        println!("{secs:.0} s of sound in {took:.2?}, {} bytes", level.len());
        assert!(took.as_secs_f64() < 2.0 * (secs / 240.0).max(1.0));
    }
}
