//! Video templates: a video the user keeps to make more like it. Each is a folder of
//! `~/.nyxs/video-templates/`, outside any project, so it serves in every one:
//!
//! - `template.json`: its name, what changes in each video (`slots`, `texts`) and the files that stay;
//! - `timeline.json`: the document, as `src/lib/video/templates.ts` prepared it;
//! - `project/`: what goes into each new video as it is: `media/` and the code its scenes need;
//! - `examples/` and `cover.*`: pictures, to show what goes where.
//!
//! One is written whole in a folder beside it and only then takes its name, so closing the app
//! halfway leaves nothing that looks like a template.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use super::media::{self, Asset};
use super::project::{self, VideoProjectInfo};
use super::{env, export, manage, runtime, scene_source};

const MANIFEST: &str = "template.json";
const CONTENT: &str = "project";
const EXAMPLES: &str = "examples";
const PICTURES: &str = ".pictures";
/// Being written, and what one replaces while it takes its place.
const SAVING: &str = ".saving-";
const OLD: &str = ".old-";
const PICTURE_TIMEOUT: Duration = Duration::from_secs(60);
/// Longer than any save takes: what is left after it belongs to an app that was closed.
const ABANDONED: Duration = Duration::from_secs(60 * 60);
const PICTURES_KEEP: Duration = Duration::from_secs(24 * 60 * 60);

/// A file that stays in every video made from the template.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Fixed {
    /// As in the document: `media/song.mp3`.
    pub src: String,
    pub name: String,
}

/// What `template.json` holds. `slots` and `texts` are the frontend's: kept as they come.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    version: u32,
    name: String,
    created_at: u64,
    slots: Vec<Value>,
    texts: Vec<Value>,
    fixed: Vec<Fixed>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TemplateInfo {
    pub id: String,
    pub name: String,
    pub created_at: u64,
    pub slots: Vec<Value>,
    pub texts: Vec<Value>,
    pub fixed: Vec<Fixed>,
    /// Fixed files that are no longer in its folder.
    pub missing: Vec<Fixed>,
    pub bytes: u64,
    pub cover: Option<String>,
    /// The picture of what each slot had, by the slot's id.
    pub examples: BTreeMap<String, String>,
    pub width: u64,
    pub height: u64,
    pub seconds: f64,
    /// It can't be read: it can only be deleted.
    pub broken: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Example {
    pub slot: String,
    pub asset_id: String,
    pub secs: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTemplate {
    pub name: String,
    /// The template this one takes the place of.
    pub replaces: Option<String>,
    pub timeline: Value,
    pub slots: Vec<Value>,
    pub texts: Vec<Value>,
    pub fixed: Vec<Fixed>,
    /// Files of `scenes/` that its scene clips play.
    pub scenes: Vec<String>,
    pub examples: Vec<Example>,
}

/// What a template of this project would carry, to say what it weighs before saving it.
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TemplateNeeds {
    /// The size of each file of the media folder, by its `src`.
    pub sizes: BTreeMap<String, u64>,
    pub scene_bytes: u64,
    /// Media the scenes' code names.
    pub scene_media: Vec<String>,
}

#[derive(Serialize)]
pub struct FromTemplate {
    pub project: VideoProjectInfo,
    pub missing: Vec<Fixed>,
}

/// A file the user chose for a slot, looked at before any project exists.
#[derive(Serialize)]
pub struct ChosenFile {
    pub path: String,
    /// What it would be as an asset (`src` is its own path); none when it can't be used.
    pub asset: Option<Asset>,
    /// `unsupported`, `unreadable` or `missing`.
    pub error: Option<&'static str>,
    pub picture: Option<String>,
}

pub fn root() -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("NYXS_VIDEO_TEMPLATES").filter(|p| !p.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    crate::project_paths::home_dir()
        .map(|h| h.join(".nyxs").join("video-templates"))
        .ok_or_else(|| "Couldn't find the home folder for the templates.".to_string())
}

fn lock() -> MutexGuard<'static, ()> {
    static L: OnceLock<Mutex<()>> = OnceLock::new();
    L.get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

fn template_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    project::check_slug(id).map_err(|_| format!("Invalid template: {id:?}"))?;
    let dir = root.join(id);
    if dir.is_dir() {
        Ok(dir)
    } else {
        Err(format!("There is no template {id:?}."))
    }
}

/// A path inside a folder, as the document writes it; none when it would leave it.
fn inside(base: &Path, rel: &str) -> Option<PathBuf> {
    let path = Path::new(rel);
    let plain = !rel.is_empty()
        && !rel.contains([':', '\\'])
        && path.components().all(|c| matches!(c, Component::Normal(_)));
    plain.then(|| base.join(path))
}

fn folder_bytes(dir: &Path) -> u64 {
    walkdir::WalkDir::new(dir)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| e.metadata().ok())
        .map(|m| m.len())
        .sum()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn io(what: &Path) -> impl Fn(std::io::Error) -> String + '_ {
    move |e| format!("Couldn't write {}: {e}", what.display())
}

fn put(file: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(io(parent))?;
    }
    fs::write(file, bytes).map_err(io(file))
}

fn put_copy(from: &Path, to: &Path) -> Result<(), String> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(io(parent))?;
    }
    // A copy, never a link: the template keeps its file whatever happens to the video's.
    fs::copy(from, to).map(|_| ()).map_err(io(to))
}

/// The project's files behind these scenes, and the media their code names.
fn scene_files(dir: &Path, scenes: &[String]) -> (BTreeMap<String, Vec<u8>>, BTreeSet<String>) {
    static MEDIA: OnceLock<regex::Regex> = OnceLock::new();
    let media = MEDIA.get_or_init(|| {
        regex::Regex::new(r#"media/[^"'`\\\n$?#<>|*:]+\.[A-Za-z0-9]+"#).expect("a valid pattern")
    });
    let mut files = BTreeMap::new();
    for scene in scenes {
        let Some(entry) = inside(&dir.join("scenes"), scene) else {
            continue;
        };
        let entry = if entry.is_file() {
            entry
        } else {
            PathBuf::from(format!("{}.tsx", entry.to_string_lossy()))
        };
        // A built-in scene has no file in the project.
        if entry.is_file() {
            files.extend(scene_source::sources(dir, &entry));
        }
    }
    let named = files
        .values()
        .filter_map(|bytes| std::str::from_utf8(bytes).ok())
        .flat_map(|text| media.find_iter(text).map(|m| m.as_str().to_string()))
        .filter(|src| inside(dir, src).is_some_and(|f| f.is_file()))
        .collect();
    (files, named)
}

pub fn needs(workspace: &str, slug: &str, scenes: &[String]) -> Result<TemplateNeeds, String> {
    let dir = project::project_dir(workspace, slug)?;
    let (files, named) = scene_files(&dir, scenes);
    let sizes = media::list_files(&dir)
        .into_iter()
        .map(|f| (f.src, f.size))
        .collect();
    Ok(TemplateNeeds {
        sizes,
        scene_bytes: files.values().map(|b| b.len() as u64).sum(),
        scene_media: named.into_iter().collect(),
    })
}

/// One picture of a video or an image, no bigger than `height`.
fn take_picture(
    tools: &Path,
    file: &Path,
    kind: &str,
    secs: f64,
    height: u32,
    out: &Path,
) -> Result<(), String> {
    if let Some(parent) = out.parent() {
        fs::create_dir_all(parent).map_err(io(parent))?;
    }
    let mut args: Vec<String> = vec!["ffmpeg".into(), "-v".into(), "error".into()];
    if kind == "video" && secs > 0.0 {
        args.extend(["-ss".into(), format!("{secs:.3}")]);
    }
    args.extend([
        "-i".into(),
        file.to_string_lossy().into_owned(),
        "-frames:v".into(),
        "1".into(),
        "-vf".into(),
        format!("scale=-2:min({height}\\,ih)"),
        "-y".into(),
        out.to_string_lossy().into_owned(),
    ]);
    let res = env::run_capture(env::toolchain().remotion(tools, &args)?, PICTURE_TIMEOUT)?;
    if res.ok() && out.is_file() {
        Ok(())
    } else {
        let _ = fs::remove_file(out);
        Err(res.tail())
    }
}

/// Removes what an app closed in the middle of something left behind.
fn tidy(root: &Path) {
    let old = |path: &Path, limit: Duration| {
        fs::metadata(path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| SystemTime::now().duration_since(t).ok())
            .is_some_and(|age| age > limit)
    };
    for e in fs::read_dir(root).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if let Some(rest) = name.strip_prefix(OLD) {
            // Replaced, and closed before the new one took its name: the old one is the template.
            let id = rest.split("--").next().unwrap_or(rest);
            let home = root.join(id);
            if home.exists() {
                let _ = fs::remove_dir_all(e.path());
            } else {
                let _ = fs::rename(e.path(), home);
            }
        } else if name.starts_with(SAVING) && old(&e.path(), ABANDONED) {
            let _ = fs::remove_dir_all(e.path());
        }
    }
    for e in fs::read_dir(root.join(PICTURES))
        .into_iter()
        .flatten()
        .flatten()
    {
        if old(&e.path(), PICTURES_KEEP) {
            let _ = fs::remove_file(e.path());
        }
    }
}

fn info(dir: &Path) -> TemplateInfo {
    let id = dir
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let read = || -> Option<(Manifest, Value)> {
        let m = serde_json::from_str(&fs::read_to_string(dir.join(MANIFEST)).ok()?).ok()?;
        Some((m, project::read_timeline_value(dir).ok()?))
    };
    let bytes = folder_bytes(dir);
    let Some((m, timeline)) = read() else {
        return TemplateInfo {
            name: id.clone(),
            id,
            created_at: 0,
            slots: Vec::new(),
            texts: Vec::new(),
            fixed: Vec::new(),
            missing: Vec::new(),
            bytes,
            cover: None,
            examples: BTreeMap::new(),
            width: 0,
            height: 0,
            seconds: 0.0,
            broken: true,
        };
    };
    let first = &timeline["compositions"][0];
    let num = |k: &str| first.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    let content = dir.join(CONTENT);
    let examples: BTreeMap<String, String> = m
        .slots
        .iter()
        .filter_map(|s| s.get("id")?.as_str())
        .filter_map(|slot| {
            let file = example_file(dir, slot);
            file.is_file()
                .then(|| (slot.to_string(), file.to_string_lossy().into_owned()))
        })
        .collect();
    let cover = ["cover.png", "cover.jpg"]
        .iter()
        .map(|n| dir.join(n))
        .find(|p| p.is_file())
        .map(|p| p.to_string_lossy().into_owned());
    TemplateInfo {
        id,
        name: m.name,
        created_at: m.created_at,
        slots: m.slots,
        texts: m.texts,
        missing: m
            .fixed
            .iter()
            .filter(|f| !inside(&content, &f.src).is_some_and(|p| p.is_file()))
            .cloned()
            .collect(),
        fixed: m.fixed,
        bytes,
        cover,
        examples,
        width: num("width") as u64,
        height: num("height") as u64,
        seconds: num("durationInFrames") / num("fps").max(1.0),
        broken: false,
    }
}

fn example_file(dir: &Path, slot: &str) -> PathBuf {
    dir.join(EXAMPLES)
        .join(format!("{}.jpg", media::safe_id(slot)))
}

/// Every template, newest first.
pub fn list() -> Result<Vec<TemplateInfo>, String> {
    let root = root()?;
    {
        let _one = lock();
        tidy(&root);
    }
    let mut out: Vec<TemplateInfo> = fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_dir() && !e.file_name().to_string_lossy().starts_with('.'))
        .map(|e| info(&e.path()))
        .collect();
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(a.name.cmp(&b.name)));
    Ok(out)
}

/// The document of a template, as it was saved.
pub fn timeline(id: &str) -> Result<String, String> {
    project::read_timeline(&template_dir(&root()?, id)?)
}

/// `tools`: the runtime, for the pictures. Without it the template is saved all the same.
pub fn save(
    tools: Option<&Path>,
    workspace: &str,
    slug: &str,
    req: &SaveTemplate,
) -> Result<TemplateInfo, String> {
    let dir = project::project_dir(workspace, slug)?;
    if !project::is_light(&dir) {
        return Err("Only Nyxs projects can be saved as a template.".into());
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err("A template needs a name.".into());
    }
    let root = root()?;
    fs::create_dir_all(&root).map_err(io(&root))?;
    let _one = lock();
    let replaced = match &req.replaces {
        Some(id) => Some((id.clone(), template_dir(&root, id)?)),
        None => None,
    };
    let id = replaced
        .as_ref()
        .map(|(id, _)| id.clone())
        .unwrap_or_else(|| format!("{}-{}", project::slugify(name), media::new_id("t")));
    let staged = root.join(format!("{SAVING}{}", media::new_id("t")));
    let written = write_into(&staged, tools, workspace, slug, &dir, name, req).and_then(|()| {
        take_place(
            &root,
            &staged,
            &id,
            replaced.as_ref().map(|(_, d)| d.as_path()),
        )
    });
    if let Err(e) = written {
        let _ = fs::remove_dir_all(&staged);
        return Err(e);
    }
    Ok(info(&root.join(&id)))
}

fn write_into(
    staged: &Path,
    tools: Option<&Path>,
    workspace: &str,
    slug: &str,
    dir: &Path,
    name: &str,
    req: &SaveTemplate,
) -> Result<(), String> {
    let content = staged.join(CONTENT);
    let (code, named) = scene_files(dir, &req.scenes);
    for (rel, bytes) in &code {
        if let Some(to) = inside(&content, rel) {
            put(&to, bytes)?;
        }
    }
    let wanted: BTreeSet<&str> = req
        .fixed
        .iter()
        .map(|f| f.src.as_str())
        .chain(named.iter().map(String::as_str))
        .collect();
    for src in wanted {
        // One the project itself lost is told as missing when the template is used.
        if let (Some(from), Some(to)) = (inside(dir, src), inside(&content, src)) {
            if from.is_file() {
                put_copy(&from, &to)?;
            }
        }
    }
    if let Some(tools) = tools {
        for e in &req.examples {
            let taken = project::find_asset(dir, &e.asset_id).and_then(|(asset, file)| {
                let kind = asset.get("kind").and_then(Value::as_str).unwrap_or("");
                take_picture(
                    tools,
                    &file,
                    kind,
                    e.secs,
                    720,
                    &example_file(staged, &e.slot),
                )
            });
            if let Err(why) = taken {
                log::info!("video: no picture for a template's slot: {why}");
            }
        }
    }
    let poster = project::auto_poster_path(workspace, slug)
        .ok()
        .filter(|p| p.is_file());
    if let Some(p) = poster {
        put_copy(&p, &staged.join("cover.png"))?;
    } else if let Some(first) = req
        .examples
        .iter()
        .map(|e| example_file(staged, &e.slot))
        .find(|p| p.is_file())
    {
        put_copy(&first, &staged.join("cover.jpg"))?;
    }
    fs::create_dir_all(staged).map_err(io(staged))?;
    project::write_json(&staged.join(project::TIMELINE), &req.timeline)?;
    let manifest = Manifest {
        version: 1,
        name: name.to_string(),
        created_at: now_ms(),
        slots: req.slots.clone(),
        texts: req.texts.clone(),
        fixed: req.fixed.clone(),
    };
    let manifest = serde_json::to_value(&manifest).map_err(|e| e.to_string())?;
    project::write_json(&staged.join(MANIFEST), &manifest)
}

/// A folder that was just written can be held for a moment by an antivirus on Windows.
fn move_folder(from: &Path, to: &Path) -> Result<(), String> {
    let mut result = fs::rename(from, to);
    for wait in [100, 300, 900] {
        if result.is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(wait));
        result = fs::rename(from, to);
    }
    result.map_err(|e| format!("Couldn't move {}: {e}", from.display()))
}

fn take_place(root: &Path, staged: &Path, id: &str, old: Option<&Path>) -> Result<(), String> {
    let home = root.join(id);
    let Some(old) = old else {
        return move_folder(staged, &home);
    };
    let aside = root.join(format!("{OLD}{id}--{}", media::new_id("t")));
    move_folder(old, &aside)?;
    if let Err(e) = move_folder(staged, &home) {
        let _ = move_folder(&aside, old);
        return Err(e);
    }
    let _ = fs::remove_dir_all(&aside);
    Ok(())
}

pub fn rename(id: &str, name: &str) -> Result<TemplateInfo, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("A template needs a name.".into());
    }
    let _one = lock();
    let dir = template_dir(&root()?, id)?;
    let file = dir.join(MANIFEST);
    let mut m: Value = fs::read_to_string(&file)
        .map_err(|e| format!("Couldn't read {}: {e}", file.display()))
        .and_then(|t| serde_json::from_str(&t).map_err(|e| format!("{}: {e}", file.display())))?;
    m["name"] = Value::String(name.to_string());
    project::write_json(&file, &m)?;
    Ok(info(&dir))
}

/// To the OS trash, as projects go.
pub fn delete(id: &str) -> Result<(), String> {
    let _one = lock();
    let dir = template_dir(&root()?, id)?;
    manage::trash_with_retries(&dir).map_err(|e| format!("Couldn't delete {}: {e}", dir.display()))
}

/// A new project with the template's files and `document`, which the caller made from its timeline.
/// It isn't a project until its timeline.json is there, which is the last thing written.
pub fn create(
    runtime: Option<&Path>,
    workspace: &str,
    id: &str,
    name: &str,
    document: &Value,
) -> Result<FromTemplate, String> {
    let template = template_dir(&root()?, id)?;
    let missing = info(&template).missing;
    let videos = project::check_workspace(workspace)?.join(project::VIDEOS_DIR);
    fs::create_dir_all(&videos).map_err(io(&videos))?;
    let name = Some(name.trim())
        .filter(|n| !n.is_empty())
        .unwrap_or("Video");
    let slug = project::free_slug(workspace, &videos, name);
    let dir = videos.join(&slug);
    super::history::set_aside(workspace, &slug);
    let fill = || -> Result<(), String> {
        for sub in ["scenes", "media"] {
            fs::create_dir_all(dir.join(sub)).map_err(io(&dir))?;
        }
        let content = template.join(CONTENT);
        if content.is_dir() {
            export::copy_tree(&content, &dir, &[])
                .map_err(|e| format!("Couldn't copy the template: {e}"))?;
        }
        fs::write(dir.join(".gitignore"), "out/\n").map_err(io(&dir))?;
        if let Some(rt) = runtime {
            project::write_tsconfig(&dir, rt)?;
        }
        project::write_name(&dir, name)?;
        project::write_json(&dir.join(project::TIMELINE), document)
    };
    if let Err(e) = fill() {
        let _ = fs::remove_dir_all(&dir);
        return Err(e);
    }
    Ok(FromTemplate {
        project: project::project_info(workspace, &slug, &dir),
        missing,
    })
}

/// Looks at the files chosen for the slots, each on its own: a damaged one doesn't stop the others.
pub fn look_at(tools: Option<&Path>, paths: &[String]) -> Result<Vec<ChosenFile>, String> {
    let pictures = root()?.join(PICTURES);
    let tc = env::toolchain();
    Ok(paths
        .iter()
        .map(|p| {
            let file = Path::new(p);
            let refuse = |why| ChosenFile {
                path: p.clone(),
                asset: None,
                error: Some(why),
                picture: None,
            };
            if !file.is_file() {
                return refuse("missing");
            }
            let Some(kind) = media::media_kind(file).filter(|k| *k != "font") else {
                return refuse("unsupported");
            };
            if let Some(t) = tools.filter(|_| kind != "image") {
                if !media::readable(&tc, t, file) {
                    return refuse("unreadable");
                }
            }
            let probed = tools
                .and_then(|t| media::probe(&tc, t, file).ok())
                .unwrap_or_default();
            let name = file
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let picture = tools.filter(|_| kind != "audio").and_then(|t| {
                let out = pictures.join(format!("{}.jpg", media::file_key(file)));
                let at = probed.duration_secs.unwrap_or(0.0) * 0.1;
                (out.is_file() || take_picture(t, file, kind, at, 240, &out).is_ok())
                    .then(|| out.to_string_lossy().into_owned())
            });
            if kind == "image" && tools.is_some() && picture.is_none() {
                return refuse("unreadable");
            }
            ChosenFile {
                path: p.clone(),
                asset: Some(media::asset_from_probe(
                    media::new_id("file"),
                    kind,
                    p.clone(),
                    name,
                    &probed,
                )),
                error: None,
                picture,
            }
        })
        .collect())
}

/// The runtime these pictures and probes need, when it's installed.
pub fn tools(app: &AppHandle) -> Option<PathBuf> {
    runtime::tools_for(app, Path::new("")).ok()
}

#[cfg(test)]
#[path = "templates_tests.rs"]
mod tests;
