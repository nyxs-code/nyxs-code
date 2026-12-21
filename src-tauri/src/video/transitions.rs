//! The transitions of the catalogue on api.nyxs.dev: its pages, read here because the webview may
//! not reach the API, and the install of one into a project. A transition is a program (plain data:
//! shaders and numbers) and its pictures, unpacked into the project's `transitions/` so the project
//! renders without a connection. The packs are kept in `~/.nyxs/transitions/` by their hash, so a
//! transition used in several projects is downloaded once.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::Value;
use sha2::{Digest, Sha256};

use super::project;

const API: &str = "https://api.nyxs.dev";
/// The most a pack may weigh, packed and unpacked.
const MAX_PACK: u64 = 64 << 20;
const MAX_UNPACKED: u64 = 256 << 20;
/// A pack holds its program and at most this many pictures.
const MAX_FILES: usize = 600;

fn api_base() -> String {
    std::env::var("NYXS_API_BASE")
        .ok()
        .filter(|v| {
            v.starts_with("https://")
                || v.starts_with("http://127.0.0.1")
                || v.starts_with("http://localhost")
        })
        .map(|v| v.trim_end_matches('/').to_string())
        .unwrap_or_else(|| API.to_string())
}

fn client(timeout: Duration) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(timeout)
        .build()
        .map_err(|e| format!("Couldn't reach the transitions: {e}"))
}

/// A program's id: what its file and folder are named by.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !id.starts_with('-')
}

/// A picture of a program, inside its folder.
fn valid_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        && [".png", ".jpg", ".jpeg", ".webp"]
            .iter()
            .any(|e| lower.ends_with(e))
}

fn get_json(path_and_query: &str) -> Result<Value, String> {
    let url = format!("{}{path_and_query}", api_base());
    let res = client(Duration::from_secs(30))?
        .get(&url)
        .send()
        .map_err(|e| format!("Couldn't reach the transitions: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("The transitions answered HTTP {}.", res.status()));
    }
    let body = res
        .bytes()
        .map_err(|e| format!("Couldn't reach the transitions: {e}"))?;
    serde_json::from_slice::<Value>(&body)
        .map_err(|e| format!("The transitions sent something unreadable: {e}"))
}

fn query_part(key: &str, value: &str) -> String {
    let mut out = format!("{key}=");
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// One page of the catalogue, as the server sends it.
pub fn page(
    category: Option<&str>,
    q: Option<&str>,
    offset: u32,
    limit: u32,
    lang: &str,
) -> Result<Value, String> {
    let mut parts = vec![
        format!("offset={offset}"),
        format!("limit={}", limit.clamp(1, 60)),
        query_part("lang", lang),
    ];
    if let Some(c) = category.filter(|c| !c.is_empty()) {
        parts.push(query_part("category", c));
    }
    if let Some(q) = q.filter(|q| !q.trim().is_empty()) {
        parts.push(query_part("q", q));
    }
    get_json(&format!("/api/transitions?{}", parts.join("&")))
}

pub fn categories(lang: &str) -> Result<Value, String> {
    get_json(&format!(
        "/api/transitions/categories?{}",
        query_part("lang", lang)
    ))
}

/// Where a project keeps its transitions: next to its media, where the player and renders read them.
fn project_transitions(workspace: &str, slug: &str) -> Result<PathBuf, String> {
    let dir = project::project_dir(workspace, slug)?;
    Ok(project::media_base(&dir).join("transitions"))
}

/// The ids of the transitions a project already has.
pub fn installed(workspace: &str, slug: &str) -> Result<Vec<String>, String> {
    let dir = project_transitions(workspace, slug)?;
    let Ok(entries) = fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut ids: Vec<String> = entries
        .flatten()
        .filter_map(|e| {
            e.file_name()
                .to_str()?
                .strip_suffix(".json")
                .map(str::to_string)
        })
        .filter(|id| valid_id(id))
        .collect();
    ids.sort();
    Ok(ids)
}

fn cache_dir() -> Result<PathBuf, String> {
    crate::project_paths::nyxs_dir()
        .map(|d| d.join("transitions"))
        .ok_or_else(|| "Couldn't find the home folder.".to_string())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    hex_lower(&h.finalize())
}

fn hex_lower(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The pack, from the cache or downloaded, checked against its hash either way.
fn pack_bytes(pack: &str, sha256: &str) -> Result<Vec<u8>, String> {
    let cached = cache_dir()?.join(format!("{sha256}.zip"));
    if let Ok(bytes) = fs::read(&cached) {
        if sha256_hex(&bytes) == sha256 {
            return Ok(bytes);
        }
    }
    let url = format!("{}/api/transitions/files/{pack}", api_base());
    let res = client(Duration::from_secs(120))?
        .get(&url)
        .send()
        .map_err(|e| {
            format!("Couldn't download the transition: {e}. Check the internet connection.")
        })?;
    if !res.status().is_success() {
        return Err(format!(
            "Couldn't download the transition (HTTP {}).",
            res.status()
        ));
    }
    let mut bytes = Vec::new();
    res.take(MAX_PACK + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Couldn't download the transition: {e}"))?;
    if bytes.len() as u64 > MAX_PACK {
        return Err("The transition is bigger than any should be.".into());
    }
    if sha256_hex(&bytes) != sha256 {
        return Err(
            "What was downloaded isn't the transition it should be. Try again later.".into(),
        );
    }
    if let Some(parent) = cached.parent() {
        let _ = fs::create_dir_all(parent);
        let part = cached.with_extension("part");
        if fs::write(&part, &bytes).is_ok() {
            let _ = fs::rename(&part, &cached);
        }
    }
    Ok(bytes)
}

/// Unpacks a pack into `into` (a project's `transitions/`): only `<id>.json` and pictures in `<id>/`,
/// nothing that could land anywhere else. Written aside first, so a failed one leaves nothing half done.
pub fn unpack(bytes: &[u8], id: &str, into: &Path) -> Result<(), String> {
    let fail = |e: &dyn std::fmt::Display| format!("The transition's pack is broken: {e}");
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| fail(&e))?;
    if zip.len() > MAX_FILES + 1 {
        return Err(fail(&"too many files"));
    }
    let program_name = format!("{id}.json");
    let staged = into.join(format!(".{id}.partial"));
    let _ = fs::remove_dir_all(&staged);
    fs::create_dir_all(staged.join(id)).map_err(|e| fail(&e))?;
    let mut total = 0u64;
    let mut program = None;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| fail(&e))?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().to_string();
        let target = if name == program_name {
            staged.join(&program_name)
        } else if let Some(file) = name
            .strip_prefix(&format!("{id}/"))
            .filter(|f| valid_file(f))
        {
            staged.join(id).join(file)
        } else {
            let _ = fs::remove_dir_all(&staged);
            return Err(fail(&format!("unexpected file {name:?}")));
        };
        let mut data = Vec::new();
        (&mut entry)
            .take(MAX_UNPACKED + 1)
            .read_to_end(&mut data)
            .map_err(|e| fail(&e))?;
        total += data.len() as u64;
        if total > MAX_UNPACKED {
            let _ = fs::remove_dir_all(&staged);
            return Err(fail(&"too big"));
        }
        if name == program_name {
            program = Some(data.clone());
        }
        fs::File::create(&target)
            .and_then(|mut f| f.write_all(&data))
            .map_err(|e| fail(&e))?;
    }
    // The program says it is this one; what's inside is checked again where it's used.
    let ok = program
        .and_then(|p| serde_json::from_slice::<Value>(&p).ok())
        .is_some_and(|v| {
            v.get("format").and_then(Value::as_u64) == Some(1)
                && v.get("id").and_then(Value::as_str) == Some(id)
        });
    if !ok {
        let _ = fs::remove_dir_all(&staged);
        return Err(fail(&"no program for this transition"));
    }
    let _ = fs::remove_dir_all(into.join(id));
    let _ = fs::remove_file(into.join(&program_name));
    fs::rename(staged.join(id), into.join(id)).map_err(|e| fail(&e))?;
    fs::rename(staged.join(&program_name), into.join(&program_name)).map_err(|e| fail(&e))?;
    let _ = fs::remove_dir_all(&staged);
    Ok(())
}

/// Puts a transition of the catalogue into the project, unless it already has it.
pub fn install(
    workspace: &str,
    slug: &str,
    id: &str,
    pack: &str,
    sha256: &str,
) -> Result<(), String> {
    if !valid_id(id) {
        return Err(format!("{id:?} isn't a transition."));
    }
    let pack_ok = pack.strip_prefix("packs/").is_some_and(|f| {
        f.ends_with(".zip")
            && f.len() <= 96
            && f.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    });
    if !pack_ok || sha256.len() != 64 || !sha256.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("That isn't a transition of the catalogue.".into());
    }
    let into = project_transitions(workspace, slug)?;
    if into.join(format!("{id}.json")).is_file() {
        return Ok(());
    }
    // Two clips asking for the same one at once unpack it once.
    static ONE: OnceLock<Mutex<()>> = OnceLock::new();
    let _one = ONE
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if into.join(format!("{id}.json")).is_file() {
        return Ok(());
    }
    let bytes = pack_bytes(pack, &sha256.to_ascii_lowercase())?;
    fs::create_dir_all(&into).map_err(|e| format!("Couldn't create {}: {e}", into.display()))?;
    unpack(&bytes, id, &into)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pack(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut z = zip::ZipWriter::new(&mut buf);
            for (name, data) in files {
                z.start_file(*name, zip::write::SimpleFileOptions::default())
                    .unwrap();
                z.write_all(data).unwrap();
            }
            z.finish().unwrap();
        }
        buf.into_inner()
    }

    fn temp(name: &str) -> PathBuf {
        let d =
            std::env::temp_dir().join(format!("nyxs-transitions-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn unpacks_a_program_and_its_pictures() {
        let into = temp("ok");
        let bytes = pack(&[
            ("swirl.json", br#"{"format":1,"id":"swirl","passes":[]}"#),
            ("swirl/blocks-000.png", b"png"),
        ]);
        unpack(&bytes, "swirl", &into).unwrap();
        assert!(into.join("swirl.json").is_file());
        assert!(into.join("swirl").join("blocks-000.png").is_file());
        // Nothing left from staging.
        let names: Vec<_> = fs::read_dir(&into)
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert_eq!(names.len(), 2);
        let _ = fs::remove_dir_all(&into);
    }

    #[test]
    fn refuses_anything_that_could_land_elsewhere_and_leaves_nothing() {
        let into = temp("bad");
        for files in [
            vec![
                ("swirl.json", br#"{"format":1,"id":"swirl"}"#.as_slice()),
                ("../evil.png", b"x".as_slice()),
            ],
            vec![
                ("swirl.json", br#"{"format":1,"id":"swirl"}"#.as_slice()),
                ("swirl/run.exe", b"x".as_slice()),
            ],
            vec![("swirl.json", br#"{"format":1,"id":"other"}"#.as_slice())],
            vec![("swirl/a.png", b"x".as_slice())],
        ] {
            assert!(unpack(&pack(&files), "swirl", &into).is_err());
            assert_eq!(fs::read_dir(&into).unwrap().count(), 0);
        }
        let _ = fs::remove_dir_all(&into);
    }

    #[test]
    fn names_only_what_a_program_can_be_called() {
        assert!(valid_id("swirl-2"));
        assert!(!valid_id("../x") && !valid_id("Swirl") && !valid_id("-x") && !valid_id(""));
        assert!(valid_file("blocks-000.png") && valid_file("Light.JPG"));
        assert!(
            !valid_file("../a.png")
                && !valid_file(".a.png")
                && !valid_file("a.svg")
                && !valid_file("a/b.png")
        );
        assert_eq!(query_part("q", "corazón rojo"), "q=coraz%C3%B3n%20rojo");
    }
}
