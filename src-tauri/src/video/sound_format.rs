//! Files whose sound is in a format the runtime's ffmpeg can't read (E-AC-3, DTS, TrueHD, ALAC, MP2,
//! AMR…). They're used as they are, without sound: the editor and the agent say so, and an export
//! leaves them out instead of failing.
//!
//! Only the format counts. A file that is damaged or gone isn't one of these: what needs its sound
//! fails, and says it.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use serde_json::Value;
use tauri::AppHandle;

use super::{env, project, runtime};

const PROBE_TIMEOUT: Duration = Duration::from_secs(60);
/// What ffmpeg says when it has no decoder for a sound.
const NO_DECODER: &str = "no decoder found for:";
/// The ones it has, as ffprobe calls them, besides PCM: nothing to ask about these.
const READ: [&str; 6] = ["aac", "mp3", "opus", "vorbis", "flac", "ac3"];

/// The format as people write it.
fn label(codec: &str) -> String {
    match codec {
        "eac3" => "E-AC-3".into(),
        "truehd" | "mlp" => "TrueHD".into(),
        "amr_nb" | "amr_wb" => "AMR".into(),
        c if c.starts_with("wma") => "WMA".into(),
        c => c.to_uppercase(),
    }
}

/// The error every part of the app gives for one of these files. `soundFormat.ts` knows it by its words.
fn message(name: &str, codec: &str) -> String {
    format!(
        "The sound of \"{name}\" is in a format Nyxs can't read ({}), so it plays and exports without sound.",
        label(codec)
    )
}

/// That error, when it's what `stderr` of an ffmpeg run on the asset says.
pub fn explain(asset: &Value, stderr: &str) -> Option<String> {
    let codec = stderr.split(NO_DECODER).nth(1)?.split_whitespace().next()?;
    let name = asset.get("name").and_then(Value::as_str).unwrap_or("file");
    Some(message(name, codec))
}

/// The codec of a file's sound when it can't be read. `Err` when the file itself can't: that says
/// nothing of its format.
fn look(tools: &Path, file: &Path) -> Result<Option<String>, String> {
    let run = |args: &[&str]| {
        let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
        env::run_capture(env::toolchain().remotion(tools, &args)?, PROBE_TIMEOUT)
    };
    let path = file.to_string_lossy();
    let probed = run(&[
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "stream=codec_name",
        "-of",
        "default=nw=1:nk=1",
        &path,
    ])?;
    if !probed.ok() {
        return Err(probed.tail());
    }
    let said = String::from_utf8_lossy(&probed.stdout);
    let codec = said.trim();
    if codec.is_empty() || codec.starts_with("pcm_") || READ.contains(&codec) {
        return Ok(None);
    }
    let heard = run(&[
        "ffmpeg", "-v", "error", "-nostdin", "-i", &path, "-map", "0:a:0", "-t", "0.2", "-f",
        "null", "-",
    ])?;
    Ok((!heard.ok() && heard.stderr.contains(NO_DECODER)).then(|| codec.to_string()))
}

/// What was found of each file, by its size and time.
type Known = HashMap<PathBuf, (u64, Option<SystemTime>, Option<String>)>;

fn unreadable(tools: &Path, file: &Path) -> Option<String> {
    static KNOWN: OnceLock<Mutex<Known>> = OnceLock::new();
    let known = || {
        KNOWN
            .get_or_init(Default::default)
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    };
    let meta = std::fs::metadata(file).ok()?;
    let stamp = (meta.len(), meta.modified().ok());
    if let Some((len, at, codec)) = known().get(file) {
        if (*len, *at) == stamp {
            return codec.clone();
        }
    }
    match look(tools, file) {
        Ok(codec) => {
            known().insert(file.to_path_buf(), (stamp.0, stamp.1, codec.clone()));
            codec
        }
        Err(e) => {
            log::info!("video: the sound of {}: {e}", file.display());
            None
        }
    }
}

/// The error for an asset whose sound can't be read; `Ok` for any other, also a damaged one.
pub fn check(tools: &Path, asset: &Value, file: &Path) -> Result<(), String> {
    match unreadable(tools, file) {
        Some(codec) => Err(message(
            asset.get("name").and_then(Value::as_str).unwrap_or("file"),
            &codec,
        )),
        None => Ok(()),
    }
}

/// Those of these assets whose sound can't be read, with its format.
pub fn of_assets(
    app: &AppHandle,
    workspace: &str,
    slug: &str,
    ids: &[String],
) -> Result<BTreeMap<String, String>, String> {
    let dir = project::project_dir(workspace, slug)?;
    let mut tools = None;
    let mut out = BTreeMap::new();
    for id in ids {
        let Ok((asset, file)) = project::find_asset(&dir, id) else {
            continue;
        };
        let kind = asset.get("kind").and_then(Value::as_str);
        if !matches!(kind, Some("video" | "audio")) || !file.is_file() {
            continue;
        }
        let tools = match &tools {
            Some(t) => t,
            None => tools.insert(runtime::tools_for(app, &dir)?),
        };
        if let Some(codec) = unreadable(tools, &file) {
            out.insert(id.clone(), label(&codec));
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn knows_a_format_without_decoder_from_any_other_failure() {
        let asset = json!({ "name": "Clase.mkv" });
        let said = "[aist#0:1/eac3 @ 0000020303307c00] Decoding requested, but no decoder found for: eac3\nError opening output file -.";
        assert_eq!(
            explain(&asset, said).as_deref(),
            Some("The sound of \"Clase.mkv\" is in a format Nyxs can't read (E-AC-3), so it plays and exports without sound.")
        );
        for other in [
            "Clase.mkv: No such file or directory",
            "[ac3 @ 0x1] frame sync error\nError while decoding stream #0:1",
            "Output file does not contain any stream",
        ] {
            assert_eq!(explain(&asset, other), None, "{other}");
        }
        assert_eq!(
            ["dts", "truehd", "amr_nb", "wmav2", "alac"].map(label),
            ["DTS", "TrueHD", "AMR", "WMA", "ALAC"]
        );
    }

    /// With real files: `NYXS_VIDEO_TOOLS_RUNTIME` is a runtime's folder, `NYXS_SOUND_FILES` the files
    /// and what is expected of each, as `path=E-AC-3;path=` (nothing: it's read, or isn't known).
    #[test]
    #[ignore]
    fn looks_at_real_files() {
        let tools = PathBuf::from(std::env::var("NYXS_VIDEO_TOOLS_RUNTIME").unwrap());
        for case in std::env::var("NYXS_SOUND_FILES").unwrap().split(';') {
            let (file, want) = case.rsplit_once('=').unwrap();
            let found = unreadable(&tools, Path::new(file)).map(|c| label(&c));
            println!("{file}: {found:?}");
            assert_eq!(found.unwrap_or_default(), want, "{file}");
        }
    }
}
