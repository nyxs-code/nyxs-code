//! What is known of a file from listening to it: its whole transcript, and the moments proposed from it.
//! It is kept in the project's cache by the file itself (its path, size and date), not by a clip, so every
//! clip of the file shares it and a replaced file starts from nothing. The window does the listening
//! (`src/lib/video/assetTranscript.ts`), one piece of sound at a time.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::AppHandle;

use super::{env, media, project, runtime};

/// Kept longer than the rest of the cache: making it again costs minutes and the service's time.
pub const DIR: &str = "transcripts";
/// Reading a file to its end without decoding it takes seconds, also when it's long.
const READ_TIMEOUT: Duration = Duration::from_secs(180);
const KINDS: [&str; 2] = ["words", "moments"];

fn note_path(cache: &Path, asset_id: &str, file: &Path, kind: &str) -> Result<PathBuf, String> {
    if !KINDS.contains(&kind) {
        return Err(format!("Unknown note {kind:?}."));
    }
    Ok(cache.join(DIR).join(format!(
        "{}-{}-{kind}.json",
        media::safe_id(asset_id),
        media::file_key(file)
    )))
}

fn path_of(workspace: &str, slug: &str, asset_id: &str, kind: &str) -> Result<PathBuf, String> {
    let (_, file) = project::find_asset(&project::project_dir(workspace, slug)?, asset_id)?;
    note_path(&project::cache_dir(workspace, slug)?, asset_id, &file, kind)
}

pub fn read(
    workspace: &str,
    slug: &str,
    asset_id: &str,
    kind: &str,
) -> Result<Option<String>, String> {
    match fs::read_to_string(path_of(workspace, slug, asset_id, kind)?) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Couldn't read the transcript: {e}")),
    }
}

pub fn write(
    workspace: &str,
    slug: &str,
    asset_id: &str,
    kind: &str,
    json: &str,
) -> Result<(), String> {
    let path = path_of(workspace, slug, asset_id, kind)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Couldn't create {}: {e}", parent.display()))?;
    }
    crate::agent::text_io::write_atomic(&path, json.as_bytes())
        .map_err(|e| format!("Couldn't save the transcript: {e}"))
}

/// The last time ffmpeg says it reached (`-progress`), in ms.
fn reached_ms(progress: &str) -> Option<u64> {
    // Both names are microseconds; old builds only have the second one.
    progress
        .lines()
        .rev()
        .find_map(|l| {
            l.strip_prefix("out_time_us=")
                .or_else(|| l.strip_prefix("out_time_ms="))
        })
        .and_then(|us| us.trim().parse::<u64>().ok())
        .map(|us| us / 1000)
        .filter(|ms| *ms > 0)
}

/// How long a file is, in ms, for one whose length isn't in the project. A recording written as it was made
/// doesn't say it, and then it's read to the end without decoding it.
pub fn length_ms(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    asset_id: &str,
) -> Result<u64, String> {
    let dir = project::project_dir(workspace, slug)?;
    let (_, file) = project::find_asset(&dir, asset_id)?;
    let tools = runtime::tools_for(app, &dir)?;
    let tc = env::toolchain();
    if let Some(secs) = media::probe(&tc, &tools, &file)?.duration_secs {
        return Ok((secs * 1000.0).round() as u64);
    }
    let mut args: Vec<String> = vec!["ffmpeg".into(), "-v".into(), "error".into(), "-i".into()];
    args.push(file.to_string_lossy().into_owned());
    args.extend(
        [
            "-c",
            "copy",
            "-f",
            "null",
            "-progress",
            "pipe:1",
            "-nostats",
            "-",
        ]
        .map(String::from),
    );
    let out = env::run_capture(tc.remotion(&tools, &args)?, READ_TIMEOUT)?;
    reached_ms(&String::from_utf8_lossy(&out.stdout))
        .ok_or_else(|| format!("Couldn't tell how long {} is.", file.display()))
}

/// Some seconds of a file's sound as the bytes of a 16 kHz mono WAV, with nothing left on disk: two hours
/// in pieces would be 230 MB of cache.
pub fn take_audio(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    asset_id: &str,
    start_ms: u64,
    end_ms: u64,
) -> Result<Vec<u8>, String> {
    let path = media::extract_audio(app, workspace, slug, asset_id, Some(start_ms), Some(end_ms))?;
    let bytes = fs::read(&path).map_err(|e| format!("Couldn't read {path}: {e}"));
    let _ = fs::remove_file(&path);
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_how_far_ffmpeg_got() {
        let said = "out_time_us=1500000\nprogress=continue\nout_time_us=8012000\nout_time_ms=8012000\nprogress=end\n";
        assert_eq!(reached_ms(said), Some(8012));
        assert_eq!(reached_ms("out_time_ms=2000000\n"), Some(2000));
        assert_eq!(reached_ms("out_time_us=N/A\nprogress=end\n"), None);
        assert_eq!(reached_ms(""), None);
    }

    #[test]
    fn a_note_belongs_to_the_file_not_to_its_id() {
        let dir = std::env::temp_dir().join(format!("nyxs-transcripts-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("talk.mp4");
        fs::write(&file, "one").unwrap();
        let first = note_path(&dir, "a/1", &file, "words").unwrap();
        assert_eq!(first, note_path(&dir, "a/1", &file, "words").unwrap());
        assert_ne!(first, note_path(&dir, "a/1", &file, "moments").unwrap());
        assert!(first.starts_with(dir.join(DIR)));
        // Another file under the same name and id.
        fs::write(&file, "another one").unwrap();
        assert_ne!(first, note_path(&dir, "a/1", &file, "words").unwrap());
        assert!(note_path(&dir, "a/1", &file, "../x").is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
