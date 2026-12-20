//! The versions of a video: its document and the code of its scenes as they were. The media isn't
//! copied, only told about: a version says which of its files are gone. What two versions share is
//! kept once (`objects/`).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    digest, folder_bytes, head_of, ms, object_path, put_object, read_json_object, read_object,
};
use crate::video::{media, project, scene_source};

const MINUTE: u64 = 60 * 1000;
const HOUR: u64 = 60 * MINUTE;
const DAY: u64 = 24 * HOUR;
/// The automatic ones: all of the last day, then one an hour for a week, then one a day.
const KEEP_HOURLY: u64 = 8 * DAY;
const KEEP_DAILY: u64 = 60 * DAY;
/// What a video's history may weigh; over it, the oldest automatic ones go.
const MOST_BYTES: u64 = 100 * 1000 * 1000;
/// A file of a scene bigger than this isn't code.
const CODE_MAX: u64 = 2 * 1024 * 1024;
const CODE_FILES: usize = 3000;

pub const NAMED: &str = "named";
const AUTO: &str = "auto";
const CLOSE: &str = "close";
const AGENT: &str = "agent";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub id: String,
    /// Milliseconds since the epoch.
    pub at: u64,
    /// `auto`, `close`, `agent` (before its work), `restore` (before restoring another) or `named`.
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// What it has that the one before hadn't.
    #[serde(default)]
    pub changes: Changes,
    doc: String,
    /// Objects: the code files (`{path: object}`) and the media (`[{src, name}]`).
    code: String,
    media: String,
}

/// What changed between two versions, counted.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Changes {
    pub added: usize,
    pub removed: usize,
    pub changed: usize,
    pub texts: usize,
    pub scenes: usize,
    /// The frame's size or rate.
    pub format: bool,
    /// The first one: there is nothing to compare it with.
    pub first: bool,
}

#[derive(Serialize, Debug, Default)]
pub struct Difference {
    pub changes: Changes,
    /// Clip ids; `added`, what the version has and the video no longer.
    pub added: Vec<String>,
    pub removed: Vec<String>,
    pub changed: Vec<String>,
    pub scenes: Vec<String>,
}

#[derive(Serialize, Debug)]
pub struct Listed {
    #[serde(flatten)]
    pub version: Version,
    /// Names of its media that are no longer in the project.
    pub missing: Vec<String>,
    /// It has scenes with code.
    pub scenes: bool,
}

#[derive(Serialize, Debug, Default)]
pub struct Listing {
    /// Newest first.
    pub versions: Vec<Listed>,
    pub bytes: u64,
}

#[derive(Serialize, Debug)]
pub struct Restored {
    /// The version's document.
    pub document: String,
    /// The version with what there was, for undoing.
    pub before: String,
    pub after: String,
    /// Whether any file of the scenes changed.
    pub files: bool,
}

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct FilesBack {
    /// Files left as they are: they changed after the restoration.
    pub skipped: Vec<String>,
}

type Code = BTreeMap<String, String>;

fn index(dir: &Path) -> PathBuf {
    dir.join("versions.json")
}

fn read_index(dir: &Path) -> Vec<Version> {
    let file = index(dir);
    let Ok(text) = fs::read_to_string(&file) else {
        return Vec::new();
    };
    serde_json::from_str(&text).unwrap_or_else(|e| {
        // Put aside, so another list starts; the video itself doesn't depend on it.
        log::warn!(
            "video: {} can't be read ({e}); starting another",
            file.display()
        );
        let _ = fs::rename(&file, file.with_extension("json.corrupt"));
        Vec::new()
    })
}

fn write_index(dir: &Path, list: &[Version]) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    let text = serde_json::to_vec(list).map_err(|e| e.to_string())?;
    crate::agent::text_io::write_atomic(&index(dir), &text)
        .map_err(|e| format!("Couldn't write {}: {e}", index(dir).display()))
}

fn clips(doc: &Value) -> impl Iterator<Item = &Value> {
    doc.get("compositions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|c| c.get("tracks")?.as_array())
        .flatten()
        .filter_map(|t| t.get("clips")?.as_array())
        .flatten()
}

fn text_of(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

/// The object of each file, remembered by size and time: a video's scenes are a hundred files and
/// hardly one changes between two versions.
fn code_object(dir: &Path, file: &Path) -> Option<String> {
    type Seen = HashMap<PathBuf, (u64, Option<SystemTime>, String)>;
    static SEEN: OnceLock<Mutex<Seen>> = OnceLock::new();
    let meta = fs::metadata(file).ok()?;
    let stamp = (meta.len(), meta.modified().ok());
    let seen = || {
        SEEN.get_or_init(Default::default)
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    };
    if let Some((len, at, hash)) = seen().get(file) {
        if (*len, *at) == stamp && object_path(dir, hash).is_file() {
            return Some(hash.clone());
        }
    }
    let bytes = fs::read(file).ok()?;
    let hash = put_object(dir, digest(&bytes), &bytes).ok()?;
    seen().insert(file.to_path_buf(), (stamp.0, stamp.1, hash.clone()));
    Some(hash)
}

/// Everything in `scenes/`, and what the scenes on the timeline import from elsewhere in the project.
fn code_files(project: &Path, doc: &Value) -> Vec<(String, PathBuf)> {
    if !project::is_light(project) {
        // A Remotion project of the user's: its code has a history of its own.
        return Vec::new();
    }
    let rel = |p: &Path| {
        p.strip_prefix(project)
            .ok()
            .map(|r| r.to_string_lossy().replace('\\', "/"))
    };
    let mut out: BTreeMap<String, PathBuf> = walkdir::WalkDir::new(project.join("scenes"))
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            e.depth() == 0 || !(name.starts_with('.') || name == "node_modules")
        })
        .flatten()
        .filter(|e| e.file_type().is_file())
        .filter(|e| e.metadata().is_ok_and(|m| m.len() <= CODE_MAX))
        .take(CODE_FILES)
        .filter_map(|e| Some((rel(e.path())?, e.path().to_path_buf())))
        .collect();
    let mut entries: Vec<String> = clips(doc)
        .filter(|c| c.get("type").and_then(Value::as_str) == Some("scene"))
        .map(|c| text_of(c, "file"))
        .collect();
    entries.sort();
    entries.dedup();
    for name in entries {
        let name = if Path::new(&name).extension().is_some() {
            name
        } else {
            format!("{name}.tsx")
        };
        let entry = project.join("scenes").join(&name);
        if name.contains("..") || !entry.is_file() {
            continue;
        }
        for (path, bytes) in scene_source::sources(project, &entry) {
            if !path.starts_with("media/") && bytes.len() as u64 <= CODE_MAX {
                let file = project.join(&path);
                out.entry(path).or_insert(file);
            }
        }
    }
    out.into_iter().collect()
}

fn store_json(dir: &Path, value: &Value) -> Result<String, String> {
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    put_object(dir, digest(&bytes), &bytes)
}

/// What there is now, kept as objects: the document, the code and the list of media.
struct Now {
    document: Value,
    doc: String,
    code: String,
    media: String,
    code_files: Code,
    at: u64,
}

fn keep_now(workspace: &str, slug: &str, dir: &Path) -> Result<Now, String> {
    let project = project::project_dir(workspace, slug)?;
    let file = project.join(project::TIMELINE);
    let (document, at) = {
        // Not while it is being written.
        let l = crate::agent::text_io::edit_lock(&file.to_string_lossy());
        let _held = l.lock().unwrap_or_else(|e| e.into_inner());
        let at = fs::metadata(&file).and_then(|m| m.modified()).map_or(0, ms);
        (project::read_timeline_value(&project)?, at)
    };
    let bytes = serde_json::to_vec(&document).map_err(|e| e.to_string())?;
    let doc = put_object(dir, head_of(&document), &bytes)?;
    let code_files: Code = code_files(&project, &document)
        .into_iter()
        .filter_map(|(rel, path)| Some((rel, code_object(dir, &path)?)))
        .collect();
    let code = store_json(dir, &serde_json::to_value(&code_files).unwrap_or_default())?;
    let list: Vec<Value> = document
        .get("assets")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|a| !text_of(a, "src").starts_with("http"))
        .map(|a| serde_json::json!({ "src": text_of(a, "src"), "name": text_of(a, "name") }))
        .collect();
    let media = store_json(dir, &Value::Array(list))?;
    Ok(Now {
        document,
        doc,
        code,
        media,
        code_files,
        at,
    })
}

fn read_code(dir: &Path, hash: &str) -> Code {
    read_json_object(dir, hash)
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

/// What `after` has that `before` hadn't, clip by clip.
fn difference(before: &Value, after: &Value, old: &Code, new: &Code) -> Difference {
    let by_id = |doc: &Value| -> HashMap<String, Value> {
        clips(doc).map(|c| (text_of(c, "id"), c.clone())).collect()
    };
    let (was, is) = (by_id(before), by_id(after));
    let mut out = Difference::default();
    for (id, clip) in &is {
        match was.get(id) {
            None => out.added.push(id.clone()),
            Some(old) if old == clip => {}
            Some(old) => {
                let words = |c: &Value| (c.get("text").cloned(), c.get("props").cloned());
                if words(old) != words(clip) {
                    out.changes.texts += 1;
                } else {
                    out.changes.changed += 1;
                }
                out.changed.push(id.clone());
            }
        }
    }
    out.removed = was
        .keys()
        .filter(|id| !is.contains_key(*id))
        .cloned()
        .collect();
    out.scenes = new
        .iter()
        .filter(|(path, hash)| old.get(*path) != Some(hash))
        .map(|(path, _)| path.clone())
        .chain(old.keys().filter(|p| !new.contains_key(*p)).cloned())
        .collect();
    for list in [
        &mut out.added,
        &mut out.removed,
        &mut out.changed,
        &mut out.scenes,
    ] {
        list.sort();
    }
    let shape = |doc: &Value| -> Vec<(Value, Value, Value)> {
        doc.get("compositions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|c| (c["width"].clone(), c["height"].clone(), c["fps"].clone()))
            .collect()
    };
    out.changes.added = out.added.len();
    out.changes.removed = out.removed.len();
    out.changes.scenes = out.scenes.len();
    out.changes.format = shape(before) != shape(after);
    out
}

fn empty(now: &Now) -> bool {
    now.code_files.is_empty() && clips(&now.document).next().is_none()
}

/// Keeps what there is now as a version, unless the last one is the same. `reason`: `open` is the
/// `close` there was no time for, told with the time the video was last saved.
pub fn save(
    workspace: &str,
    slug: &str,
    dir: &Path,
    reason: &str,
    name: Option<&str>,
    clock: u64,
) -> Result<Option<Version>, String> {
    let now = keep_now(workspace, slug, dir)?;
    let mut list = read_index(dir);
    let name = name.map(str::trim).filter(|n| !n.is_empty());
    if let Some(last) = list.last_mut() {
        if last.doc == now.doc && last.code == now.code {
            // Nothing changed: the one there is takes the name, or the better reason.
            if let Some(name) = name.filter(|_| last.reason != NAMED) {
                last.reason = NAMED.into();
                last.name = Some(name.into());
                last.at = clock;
            } else if reason == AGENT && matches!(last.reason.as_str(), AUTO | CLOSE) {
                last.reason = AGENT.into();
                last.at = clock;
            } else if name.is_none() {
                return Ok(None);
            }
            if name.is_none() || last.name.as_deref() == name {
                let kept = last.clone();
                write_index(dir, &list)?;
                return Ok(Some(kept));
            }
        }
    } else if empty(&now) && name.is_none() {
        return Ok(None);
    }
    let changes = match list.last() {
        None => Changes {
            first: true,
            ..Changes::default()
        },
        Some(last) => match read_json_object(dir, &last.doc) {
            Some(before) => {
                difference(
                    &before,
                    &now.document,
                    &read_code(dir, &last.code),
                    &now.code_files,
                )
                .changes
            }
            None => Changes::default(),
        },
    };
    let version = Version {
        id: media::new_id("v"),
        at: if reason == "open" && now.at > 0 {
            now.at.min(clock)
        } else {
            clock
        },
        reason: match (name, reason) {
            (Some(_), _) => NAMED.into(),
            (None, "open") => CLOSE.into(),
            (None, r) => r.into(),
        },
        name: name.map(str::to_string),
        changes,
        doc: now.doc,
        code: now.code,
        media: now.media,
    };
    list.push(version.clone());
    prune(dir, &mut list, clock);
    write_index(dir, &list)?;
    Ok(Some(version))
}

/// Which of the automatic versions still count, by their age.
pub(super) fn kept(list: &[Version], clock: u64) -> Vec<bool> {
    let mut hours = HashSet::new();
    let mut days = HashSet::new();
    let last = list.len().saturating_sub(1);
    // Newest first, so the one kept of each hour or day is its last.
    let mut keep: Vec<bool> = list
        .iter()
        .enumerate()
        .rev()
        .map(|(i, v)| {
            let age = clock.saturating_sub(v.at);
            if i == last || v.reason == NAMED || age <= DAY {
                true
            } else if age <= KEEP_HOURLY {
                hours.insert(v.at / HOUR)
            } else {
                age <= KEEP_DAILY && days.insert(v.at / DAY)
            }
        })
        .collect();
    keep.reverse();
    keep
}

fn prune(dir: &Path, list: &mut Vec<Version>, clock: u64) {
    let keep = kept(list, clock);
    let mut removed = keep.iter().any(|k| !k);
    let mut it = keep.iter();
    list.retain(|_| *it.next().unwrap_or(&true));
    while folder_bytes(dir) > MOST_BYTES {
        let last = list.len().saturating_sub(1);
        let Some(oldest) = list
            .iter()
            .enumerate()
            .position(|(i, v)| i != last && v.reason != NAMED)
        else {
            break;
        };
        list.remove(oldest);
        removed = true;
        forget_objects(dir, list);
    }
    if removed {
        forget_objects(dir, list);
    }
}

/// Removes the objects no version has any more.
fn forget_objects(dir: &Path, list: &[Version]) {
    let mut used = HashSet::new();
    for v in list {
        used.extend([v.doc.clone(), v.media.clone()]);
        if used.insert(v.code.clone()) {
            used.extend(read_code(dir, &v.code).into_values());
        }
    }
    for e in fs::read_dir(dir.join("objects"))
        .into_iter()
        .flatten()
        .flatten()
    {
        let name = e.file_name().to_string_lossy().into_owned();
        if name
            .strip_suffix(".gz")
            .is_some_and(|hash| !used.contains(hash))
        {
            let _ = fs::remove_file(e.path());
        }
    }
}

pub fn list(project: &Path, dir: &Path) -> Result<Listing, String> {
    let base = project::media_base(project);
    let mut there: HashMap<String, bool> = HashMap::new();
    let mut media: HashMap<String, Vec<(String, String)>> = HashMap::new();
    let versions = read_index(dir)
        .into_iter()
        .rev()
        .map(|version| {
            let files = media.entry(version.media.clone()).or_insert_with(|| {
                read_json_object(dir, &version.media)
                    .and_then(|v| v.as_array().cloned())
                    .into_iter()
                    .flatten()
                    .map(|a| (text_of(&a, "src"), text_of(&a, "name")))
                    .collect()
            });
            let missing = files
                .iter()
                .filter(|(src, _)| {
                    !*there
                        .entry(src.clone())
                        .or_insert_with(|| src.contains("..") || base.join(src).is_file())
                })
                .map(|(src, name)| match src.rsplit_once('/') {
                    Some((_, file)) => file.to_string(),
                    None => name.clone(),
                })
                .collect();
            Listed {
                missing,
                scenes: version.code != digest(b"{}"),
                version,
            }
        })
        .collect();
    Ok(Listing {
        versions,
        bytes: folder_bytes(dir),
    })
}

fn find(dir: &Path, id: &str) -> Result<Version, String> {
    read_index(dir)
        .into_iter()
        .find(|v| v.id == id)
        .ok_or_else(|| "That version is no longer there.".to_string())
}

pub fn document(dir: &Path, id: &str) -> Result<String, String> {
    let v = find(dir, id)?;
    read_object(dir, &v.doc)
        .and_then(|b| String::from_utf8(b).ok())
        .ok_or_else(|| "That version can't be read.".to_string())
}

pub fn compare(workspace: &str, slug: &str, dir: &Path, id: &str) -> Result<Difference, String> {
    let v = find(dir, id)?;
    let then = read_json_object(dir, &v.doc).ok_or("That version can't be read.")?;
    let now = keep_now(workspace, slug, dir)?;
    Ok(difference(
        &now.document,
        &then,
        &now.code_files,
        &read_code(dir, &v.code),
    ))
}

/// A path of a version inside the project, never out of it.
fn target(project: &Path, rel: &str) -> Option<PathBuf> {
    let ok = !rel.contains([':', '\\'])
        && Path::new(rel)
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)));
    ok.then(|| project.join(rel))
}

/// Makes the project's code that of `code`: files written, and those of `scenes/` it hasn't removed.
/// `now`, what there is, is already kept in a version. Files in `leave` aren't touched.
fn put_code(
    project: &Path,
    dir: &Path,
    now: &Code,
    code: &Code,
    leave: &HashSet<String>,
) -> Result<bool, String> {
    // All read before the first is written: a version that isn't whole changes nothing.
    let mut writes = Vec::new();
    for (rel, hash) in code {
        if now.get(rel) == Some(hash) || leave.contains(rel) {
            continue;
        }
        let bytes = read_object(dir, hash).ok_or("That version can't be read.")?;
        if let Some(to) = target(project, rel) {
            writes.push((to, bytes));
        }
    }
    let removes: Vec<PathBuf> = now
        .keys()
        .filter(|rel| {
            rel.starts_with("scenes/") && !code.contains_key(*rel) && !leave.contains(*rel)
        })
        .filter_map(|rel| target(project, rel))
        .collect();
    let changed = !writes.is_empty() || !removes.is_empty();
    for (to, bytes) in writes {
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Couldn't create {}: {e}", parent.display()))?;
        }
        crate::agent::text_io::write_atomic(&to, &bytes)
            .map_err(|e| format!("Couldn't write {}: {e}", to.display()))?;
    }
    for gone in removes {
        let _ = fs::remove_file(gone);
    }
    Ok(changed)
}

pub fn restore(
    workspace: &str,
    slug: &str,
    dir: &Path,
    id: &str,
    clock: u64,
) -> Result<Restored, String> {
    let wanted = find(dir, id)?;
    let document = document(dir, id)?;
    save(workspace, slug, dir, "restore", None, clock)?;
    let before = read_index(dir)
        .pop()
        .ok_or("What there was couldn't be kept.")?;
    let project = project::project_dir(workspace, slug)?;
    let now = read_code(dir, &before.code);
    let files = put_code(
        &project,
        dir,
        &now,
        &read_code(dir, &wanted.code),
        &HashSet::new(),
    )?;
    Ok(Restored {
        document,
        before: before.id,
        after: wanted.id,
        files,
    })
}

pub fn files_back(
    workspace: &str,
    slug: &str,
    dir: &Path,
    to: &str,
    expect: &str,
) -> Result<FilesBack, String> {
    let (to, expect) = (find(dir, to)?, find(dir, expect)?);
    let project = project::project_dir(workspace, slug)?;
    let now = keep_now(workspace, slug, dir)?.code_files;
    let (left, code) = (read_code(dir, &expect.code), read_code(dir, &to.code));
    let names: HashSet<&String> = now.keys().chain(left.keys()).chain(code.keys()).collect();
    let mut skipped: Vec<String> = names
        .into_iter()
        // It isn't as the restoration left it, nor already as it should be.
        .filter(|rel| now.get(*rel) != left.get(*rel) && now.get(*rel) != code.get(*rel))
        .cloned()
        .collect();
    skipped.sort();
    put_code(
        &project,
        dir,
        &now,
        &code,
        &skipped.iter().cloned().collect(),
    )?;
    Ok(FilesBack { skipped })
}

pub fn name(dir: &Path, id: &str, name: &str) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("A version needs a name.".into());
    }
    let mut list = read_index(dir);
    let v = list
        .iter_mut()
        .find(|v| v.id == id)
        .ok_or("That version is no longer there.")?;
    v.reason = NAMED.into();
    v.name = Some(name.into());
    write_index(dir, &list)
}

pub fn delete(dir: &Path, id: &str) -> Result<(), String> {
    let mut list = read_index(dir);
    list.retain(|v| v.id != id);
    write_index(dir, &list)?;
    forget_objects(dir, &list);
    Ok(())
}
