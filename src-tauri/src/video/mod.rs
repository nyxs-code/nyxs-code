//! Nyxs Video: light video projects under `<workspace>/videos/<slug>/` (data only) played and
//! rendered through one shared runtime (`~/.nyxs/video-runtime/<version>/`), plus adopted
//! Remotion projects. The contract with the frontend is `docs/video-editor-spec.md`; the typed
//! wrappers are `src/lib/video/videoApi.ts`.

mod asset_library;
mod beats;
mod channel;
mod convert;
mod cutout;
#[cfg(test)]
mod e2e_tests;
mod env;
mod export;
mod foley;
mod footage;
mod history;
mod kept;
mod level;
mod light_copy;
mod manage;
mod marks;
mod media;
mod models;
mod player;
mod playing;
mod posters;
mod project;
mod publish;
mod publish_check;
mod publish_upload;
mod recording;
mod reframe;
mod render;
mod runtime;
mod scene_check;
mod scene_preview;
#[cfg(test)]
mod scene_preview_e2e_tests;
mod scene_source;
mod sfx_library;
mod sketchfab_key;
mod sound;
mod sound_format;
mod sources;
mod storage;
mod strip;
mod subtitles;
mod sweep;
mod templates;
mod tools;
#[cfg(test)]
mod tools_e2e_tests;
mod transcripts;
mod transitions;
mod turns;
mod voice;
mod voice_choices;
#[cfg(test)]
mod voice_e2e_tests;
mod voice_engine;
mod voice_keys;
mod voice_onsets;
mod voice_plan;
mod voice_services;

use crate::error::CmdError;
use tauri::AppHandle;

pub use channel::*;
pub use env::VideoEnv;
pub use light_copy::LightCopy;
pub use marks::*;
pub use media::Asset;
pub use player::PlayerInfo;
pub use project::{Preset, VideoProjectInfo};
pub use publish::*;
pub use render::RenderOpts;
pub use runtime::RuntimeStatus;
pub use scene_check::SceneCheck;
pub use scene_preview::{ScenePreviewRequest, ScenePreviewStatus};
pub use templates::{ChosenFile, FromTemplate, SaveTemplate, TemplateInfo, TemplateNeeds};

async fn blocking<T: Send + 'static, E: From<String> + Send + 'static>(
    f: impl FnOnce() -> Result<T, E> + Send + 'static,
) -> Result<T, E> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("The video task stopped: {e}"))?
}

#[tauri::command(async)]
pub async fn video_check_env() -> Result<VideoEnv, String> {
    blocking(|| Ok(env::check_env())).await
}

#[tauri::command(async)]
pub async fn video_runtime_status(app: AppHandle) -> Result<RuntimeStatus, String> {
    blocking(move || runtime::status(&app)).await
}

/// Installs the shared runtime once (npm install + the headless browser), with
/// `video-runtime-progress` events. Calls while it installs wait for that same install.
#[tauri::command(async)]
pub async fn video_runtime_install(app: AppHandle) -> Result<RuntimeStatus, String> {
    blocking(move || runtime::install(&app)).await
}

/// Instant: thumbnails whose timeline changed are rendered afterwards in the background and
/// announced with `video-thumbnail-ready { slug, path }`, and the most recent project's player
/// is pre-started.
#[tauri::command(async)]
pub async fn video_list_projects(
    app: AppHandle,
    workspace: String,
) -> Result<Vec<VideoProjectInfo>, String> {
    blocking(move || {
        let list = project::list(&workspace)?;
        posters::refresh(&app, &workspace, &list);
        player::warm_up(&app, &workspace, &list);
        let ws = workspace.clone();
        std::thread::spawn(move || sweep::sweep_workspace(&ws));
        Ok(list)
    })
    .await
}

/// Moves a project under `videos/` to the OS trash (an adopted one is only forgotten), after
/// stopping its player; its cache goes too.
#[tauri::command(async)]
pub async fn video_delete_project(workspace: String, slug: String) -> Result<(), CmdError> {
    blocking(move || manage::delete(&workspace, &slug)).await
}

/// What the folder's videos keep on disk, and how much of their media no video uses (Settings ›
/// Storage).
#[tauri::command(async)]
pub async fn video_storage_usage(workspace: String) -> Result<storage::StorageUsage, String> {
    blocking(move || storage::usage(&workspace)).await
}

/// Deletes the media files inside the folder's videos that none of them uses any more.
#[tauri::command(async)]
pub async fn video_free_space(workspace: String) -> Result<storage::Freed, String> {
    blocking(move || storage::free_space(&workspace)).await
}

/// Moves a finished export to the folder Settings › Export chose; answers its new path.
#[tauri::command(async)]
pub async fn video_export_move(
    workspace: String,
    slug: String,
    path: String,
    folder: String,
) -> Result<String, String> {
    blocking(move || storage::move_export(&workspace, &slug, &path, &folder)).await
}

/// New display name; the folder follows it when that slug is free.
#[tauri::command(async)]
pub async fn video_rename_project(
    workspace: String,
    slug: String,
    name: String,
) -> Result<VideoProjectInfo, String> {
    blocking(move || manage::rename(&workspace, &slug, &name)).await
}

/// A copy of a light project; `name` defaults to "<name> (copy)".
#[tauri::command(async)]
pub async fn video_duplicate_project(
    workspace: String,
    slug: String,
    name: Option<String>,
) -> Result<VideoProjectInfo, String> {
    blocking(move || manage::duplicate(&workspace, &slug, name.as_deref())).await
}

#[tauri::command(async)]
pub async fn video_reveal_project(workspace: String, slug: String) -> Result<(), String> {
    blocking(move || manage::reveal(&workspace, &slug)).await
}

/// Writes a light project (no npm): instant.
#[tauri::command(async)]
pub async fn video_create_project(
    app: AppHandle,
    workspace: String,
    name: String,
    preset: Preset,
) -> Result<VideoProjectInfo, String> {
    blocking(move || project::create(&app, &workspace, &name, preset)).await
}

/// Makes a project playable: the shared runtime for a Nyxs project, `npm install` in an adopted
/// Remotion project's own folder (with `video-install-progress` events).
#[tauri::command(async)]
pub async fn video_install(
    app: AppHandle,
    workspace: String,
    slug: String,
) -> Result<VideoProjectInfo, String> {
    blocking(move || {
        let dir = project::project_dir(&workspace, &slug)?;
        if project::is_light(&dir) {
            runtime::install(&app)?;
        } else {
            project::install_own(&app, &slug, &dir)?;
        }
        Ok(project::project_info(&workspace, &slug, &dir))
    })
    .await
}

#[tauri::command(async)]
pub async fn video_player_start(
    app: AppHandle,
    workspace: String,
    slug: String,
) -> Result<PlayerInfo, String> {
    blocking(move || player::start(&app, &workspace, &slug)).await
}

/// The panel let go of the project: its server stays warm for a while (see `player.rs`).
#[tauri::command(async)]
pub async fn video_player_stop(workspace: String, slug: String) -> Result<(), String> {
    blocking(move || player::release(&workspace, &slug)).await
}

/// Really stops the server, for a Retry: the next start gets a new one.
#[tauri::command(async)]
pub async fn video_player_kill(workspace: String, slug: String) -> Result<(), String> {
    blocking(move || player::kill(&workspace, &slug)).await
}

/// The window says every few seconds that its player is running (`since`, ms since the epoch), and
/// once that it stopped (none): see `playing.rs`.
#[tauri::command(async)]
pub async fn video_playing(window: tauri::WebviewWindow, since: Option<f64>) -> Result<(), String> {
    let label = window.label().to_string();
    blocking(move || playing::set(&label, since)).await
}

/// A scene clip's smooth preview as the clip is saved now: what there is at once, and the rest in
/// `video-scene-preview` events while it's drawn in the background (`src/lib/video/scenePreview.ts`).
#[tauri::command(async)]
pub async fn video_scene_preview(
    app: AppHandle,
    workspace: String,
    slug: String,
    request: ScenePreviewRequest,
) -> Result<ScenePreviewStatus, String> {
    let host: std::sync::Arc<dyn scene_preview::Host> = std::sync::Arc::new(app);
    blocking(move || scene_preview::request(&host, &workspace, &slug, &request)).await
}

/// The project was closed: none of its scenes is drawn any more. What is ready stays on disk.
#[tauri::command(async)]
pub async fn video_scene_preview_stop(workspace: String, slug: String) -> Result<(), String> {
    blocking(move || {
        scene_preview::stop(&workspace, &slug);
        Ok(())
    })
    .await
}

/// The page is reloading (Ctrl+R): see `player::mark_all_idle`.
pub fn player_mark_all_idle() {
    player::mark_all_idle();
}

/// Compiles a scene without writing anything: `code` checks a candidate before it replaces the
/// file, and no code checks the file already in `scenes/`.
#[tauri::command(async)]
pub async fn video_check_scene(
    app: AppHandle,
    workspace: String,
    slug: String,
    file: String,
    code: Option<String>,
) -> Result<SceneCheck, String> {
    blocking(move || scene_check::check(&app, &workspace, &slug, &file, code.as_deref())).await
}

/// A timeline.json's text and `timeline_hash` of it.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct TimelineText {
    pub text: String,
    pub hash: String,
}

/// What `video_read_timeline` answers: the text alone, or, asked with `known`, `null` when the
/// file is one of those or else the text and its hash.
#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(untagged)]
pub enum TimelineRead {
    Text(String),
    Checked(Option<TimelineText>),
}

/// Stands for a timeline.json's content in `known`: the open editor re-reads the file on every
/// change on disk, and most are the echo of its own save. Only compared within one run.
fn timeline_hash(text: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    format!("{:016x}-{}", h.finish(), text.len())
}

fn read_timeline_checked(text: String, known: Option<&[String]>) -> TimelineRead {
    let Some(known) = known else {
        return TimelineRead::Text(text);
    };
    let hash = timeline_hash(&text);
    TimelineRead::Checked((!known.contains(&hash)).then_some(TimelineText { text, hash }))
}

/// `known`: hashes of contents the caller already has (from earlier reads and from
/// `video_write_timeline`). With them a file that is one of those costs the page a `null`
/// instead of the whole document over IPC.
#[tauri::command(async)]
pub async fn video_read_timeline(
    workspace: String,
    slug: String,
    known: Option<Vec<String>>,
) -> Result<TimelineRead, String> {
    blocking(move || {
        let text = project::read_timeline(&project::project_dir(&workspace, &slug)?)?;
        Ok(read_timeline_checked(text, known.as_deref()))
    })
    .await
}

/// What `video_write_timeline` answers: the hash alone, or with the undo steps it was given, what
/// became of them too.
#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum TimelineWritten {
    Hash(String),
    WithSteps {
        hash: String,
        steps: Option<history::Appended>,
    },
}

/// Off the main thread: a document of a few MB is parsed and fsynced here, every save while
/// the user edits. Writes to the file go one at a time (`edit_lock`), and the editor sends its
/// next save only once this one has answered (`flushSave` in `timelineStore.ts`), so an older
/// document never lands after a newer one. Answers the hash of what it wrote. `steps`: what changed
/// in the undo history, written down just before (see `history/steps.rs`); it never stops a save.
#[tauri::command(async)]
pub async fn video_write_timeline(
    workspace: String,
    slug: String,
    json: String,
    steps: Option<history::Delta>,
) -> Result<TimelineWritten, String> {
    blocking(move || {
        let dir = project::project_dir(&workspace, &slug)?;
        let lock = crate::agent::text_io::edit_lock(&dir.join(project::TIMELINE).to_string_lossy());
        let _held = lock.lock().unwrap_or_else(|e| e.into_inner());
        let kept = steps.map(|delta| {
            serde_json::from_str(&json)
                .ok()
                .and_then(|doc| history::append(&workspace, &slug, &doc, &delta))
        });
        project::write_timeline(&dir, &json)?;
        let hash = timeline_hash(&json);
        Ok(match kept {
            Some(steps) => TimelineWritten::WithSteps { hash, steps },
            None => TimelineWritten::Hash(hash),
        })
    })
    .await
}

#[tauri::command(async)]
pub async fn video_import_media(
    app: AppHandle,
    workspace: String,
    slug: String,
    paths: Vec<String>,
) -> Result<Vec<Asset>, CmdError> {
    blocking(move || media::import(&app, &workspace, &slug, &paths)).await
}

/// The files in the project's media folder, registered in the timeline or not.
#[tauri::command(async)]
pub async fn video_list_media(
    workspace: String,
    slug: String,
) -> Result<Vec<media::MediaFile>, String> {
    blocking(move || Ok(media::list_files(&project::project_dir(&workspace, &slug)?))).await
}

#[tauri::command(async)]
pub async fn video_thumbnails(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    count: u32,
) -> Result<Vec<String>, String> {
    blocking(move || media::thumbnails(&app, &workspace, &slug, &asset_id, count)).await
}

/// One page of the transitions catalogue (api.nyxs.dev), as the server sends it.
#[tauri::command(async)]
pub async fn video_transition_page(
    category: Option<String>,
    q: Option<String>,
    offset: u32,
    limit: u32,
    lang: String,
) -> Result<serde_json::Value, String> {
    blocking(move || transitions::page(category.as_deref(), q.as_deref(), offset, limit, &lang))
        .await
}

/// The transitions catalogue's categories, named in `lang`, with how many each holds.
#[tauri::command(async)]
pub async fn video_transition_categories(lang: String) -> Result<serde_json::Value, String> {
    blocking(move || transitions::categories(&lang)).await
}

/// The ids of the transitions of the catalogue a project already has.
#[tauri::command(async)]
pub async fn video_transitions_installed(
    workspace: String,
    slug: String,
) -> Result<Vec<String>, String> {
    blocking(move || transitions::installed(&workspace, &slug)).await
}

/// Puts a transition of the catalogue into the project (its program and pictures in `transitions/`).
#[tauri::command(async)]
pub async fn video_transition_install(
    workspace: String,
    slug: String,
    id: String,
    pack: String,
    sha256: String,
) -> Result<(), String> {
    blocking(move || transitions::install(&workspace, &slug, &id, &pack, &sha256)).await
}

/// The pictures of some moments of a video asset, for the part of the timeline on screen.
#[tauri::command(async)]
pub async fn video_pictures(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    times: Vec<u32>,
    exact: bool,
) -> Result<Vec<strip::Picture>, String> {
    blocking(move || strip::pictures(&app, &workspace, &slug, &asset_id, &times, exact)).await
}

/// Consecutive frames of a video asset (the timeline's frame strip), cached outside the project.
#[tauri::command(async)]
pub async fn video_frames(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    from: u32,
    count: u32,
) -> Result<Vec<String>, String> {
    blocking(move || media::frames(&app, &workspace, &slug, &asset_id, from, count)).await
}

/// The sounds the clips of `timeline` need (the voice clean, leveled, to one side), made now when they
/// aren't there. Progress arrives as `video-tool-progress`; `video_tool_cancel` stops it. Without
/// `download` it fails when the voice cleaner isn't on this computer yet, saying what it weighs.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub async fn video_prepare_sounds(
    app: AppHandle,
    workspace: String,
    slug: String,
    timeline: serde_json::Value,
    composition_id: Option<String>,
    job_id: Option<String>,
    download: bool,
) -> Result<sound::Sources, String> {
    blocking(move || {
        sound::prepare(
            &app,
            &workspace,
            &slug,
            &timeline,
            composition_id.as_deref(),
            job_id,
            download,
        )
    })
    .await
}

/// The megabytes cleaning a voice downloads the first time; 0 once they are here.
#[tauri::command(async)]
pub async fn video_voice_cleaner_mb() -> Result<u64, String> {
    blocking(|| Ok(sound::cleaner_download_mb())).await
}

/// The people of some stretches of an asset (seconds of its file) without what is behind them, made now
/// when they aren't there. Progress arrives as `video-tool-progress`; `video_tool_cancel` stops it, and
/// what was finished is kept. Without `download` it fails when the model isn't on this computer yet.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub async fn video_cutout_prepare(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    spans: Vec<cutout::Span>,
    job_id: Option<String>,
    download: bool,
    waited: bool,
) -> Result<cutout::Source, String> {
    blocking(move || {
        cutout::prepare(
            &app, &workspace, &slug, &asset_id, &spans, job_id, download, waited,
        )
    })
    .await
}

/// One frame of an asset with only its people, and what a frame costs on this computer.
#[tauri::command(async)]
pub async fn video_cutout_try(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    at_secs: f64,
    job_id: Option<String>,
    download: bool,
) -> Result<serde_json::Value, String> {
    blocking(move || {
        cutout::attempt(
            &app, &workspace, &slug, &asset_id, at_secs, job_id, download,
        )
    })
    .await
}

/// The cutouts a project already has, and the megabytes making more would download.
#[tauri::command(async)]
pub async fn video_cutouts(workspace: String, slug: String) -> Result<cutout::Ready, String> {
    blocking(move || Ok(cutout::status(&workspace, &slug))).await
}

/// Those of these assets whose sound is in a format that can't be read, with its name.
#[tauri::command(async)]
pub async fn video_unreadable_sounds(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_ids: Vec<String>,
) -> Result<std::collections::BTreeMap<String, String>, String> {
    blocking(move || sound_format::of_assets(&app, &workspace, &slug, &asset_ids)).await
}

/// The beats of an asset's sound (`beats::find`). Null when `only_kept` and nobody looked for them yet.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub async fn video_beats(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    by: beats::By,
    download: bool,
    only_kept: bool,
    job_id: Option<String>,
) -> Result<Option<serde_json::Value>, String> {
    blocking(move || {
        beats::find(
            &app, &workspace, &slug, &asset_id, by, download, only_kept, job_id,
        )
    })
    .await
}

/// The megabytes the beat finder downloads the first time; 0 once they are here.
#[tauri::command(async)]
pub async fn video_beat_finder_mb() -> Result<u64, String> {
    blocking(|| Ok(beats::finder_download_mb())).await
}

/// How loud an asset is along it (`level::find`), for the clips that move with the music.
#[tauri::command(async)]
pub async fn video_sound_level(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    job_id: Option<String>,
) -> Result<level::Level, String> {
    blocking(move || level::find(&app, &workspace, &slug, &asset_id, job_id)).await
}

/// How loud a stretch of an asset is (seconds of its file), and the gain to the common volume.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub async fn video_measure_sound(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    span: sound::Span,
    clean: bool,
    job_id: Option<String>,
    download: bool,
) -> Result<serde_json::Value, String> {
    blocking(move || {
        sound::measure(
            &app, &workspace, &slug, &asset_id, span, clean, job_id, download,
        )
    })
    .await
}

#[tauri::command(async)]
pub async fn video_waveform(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    buckets: u32,
) -> Result<Vec<f32>, String> {
    blocking(move || media::waveform(&app, &workspace, &slug, &asset_id, buckets)).await
}

/// Starts a render and returns its id at once; progress comes as `video-render-progress`.
#[tauri::command(async)]
pub async fn video_render(
    app: AppHandle,
    workspace: String,
    slug: String,
    opts: RenderOpts,
) -> Result<String, String> {
    blocking(move || render::start(&app, &workspace, &slug, opts)).await
}

/// Off the main thread: killing a process tree takes `taskkill` a moment.
#[tauri::command(async)]
pub async fn video_render_cancel(render_id: String) -> Result<(), String> {
    blocking(move || render::cancel(&render_id)).await
}

#[tauri::command(async)]
pub async fn video_still(
    app: AppHandle,
    workspace: String,
    slug: String,
    composition_id: String,
    frame: u32,
    output_name: Option<String>,
) -> Result<String, String> {
    blocking(move || {
        render::still(
            &app,
            &workspace,
            &slug,
            &composition_id,
            frame,
            output_name.as_deref(),
        )
    })
    .await
}

#[tauri::command(async)]
pub async fn video_open_output(path: String) -> Result<(), String> {
    crate::agent::agent_reveal_path(path)
}

/// Turns a project of the first design (own node_modules, engine copy) into a light one; the old
/// code goes to a backup in the cache.
#[tauri::command(async)]
pub async fn video_convert_to_light(
    app: AppHandle,
    workspace: String,
    slug: String,
) -> Result<VideoProjectInfo, String> {
    blocking(move || convert::convert(&app, &workspace, &slug)).await
}

/// Copies a Nyxs project with the runtime's sources into `dest`, so it runs outside Nyxs.
#[tauri::command(async)]
pub async fn video_export_standalone(
    app: AppHandle,
    workspace: String,
    slug: String,
    dest: String,
) -> Result<String, String> {
    blocking(move || export::export_standalone(&app, &workspace, &slug, &dest)).await
}

/// A new project from existing files: sized after the first video, the files on its tracks.
#[tauri::command(async)]
pub async fn video_create_from_media(
    app: AppHandle,
    workspace: String,
    paths: Vec<String>,
    name: Option<String>,
) -> Result<VideoProjectInfo, CmdError> {
    blocking(move || sources::create_from_media(&app, &workspace, &paths, name.as_deref())).await
}

/// The undo steps of a video as it is on disk.
#[tauri::command(async)]
pub async fn video_history_open(
    workspace: String,
    slug: String,
) -> Result<history::Stored, String> {
    blocking(move || history::open(&workspace, &slug)).await
}

/// Steps that led to a document somebody else wrote: there is nothing to save with them.
#[tauri::command(async)]
pub async fn video_history_append(
    workspace: String,
    slug: String,
    json: String,
    steps: history::Delta,
) -> Result<Option<history::Appended>, String> {
    blocking(move || {
        let doc = serde_json::from_str(&json).map_err(|e| e.to_string())?;
        Ok(history::append(&workspace, &slug, &doc, &steps))
    })
    .await
}

/// Keeps the video as it is on disk as a version; nothing when it's the last one again.
#[tauri::command(async)]
pub async fn video_version_save(
    workspace: String,
    slug: String,
    reason: String,
    name: Option<String>,
) -> Result<Option<history::Version>, String> {
    blocking(move || history::save(&workspace, &slug, &reason, name.as_deref())).await
}

#[tauri::command(async)]
pub async fn video_versions(workspace: String, slug: String) -> Result<history::Listing, String> {
    blocking(move || history::list(&workspace, &slug)).await
}

#[tauri::command(async)]
pub async fn video_version_document(
    workspace: String,
    slug: String,
    id: String,
) -> Result<String, String> {
    blocking(move || history::document(&workspace, &slug, &id)).await
}

#[tauri::command(async)]
pub async fn video_version_compare(
    workspace: String,
    slug: String,
    id: String,
) -> Result<history::Difference, String> {
    blocking(move || history::compare(&workspace, &slug, &id)).await
}

#[tauri::command(async)]
pub async fn video_version_restore(
    workspace: String,
    slug: String,
    id: String,
) -> Result<history::Restored, String> {
    blocking(move || history::restore(&workspace, &slug, &id)).await
}

/// The code of the scenes as in version `to`, after a restoration that left it as in `expect`.
#[tauri::command(async)]
pub async fn video_version_files(
    workspace: String,
    slug: String,
    to: String,
    expect: String,
) -> Result<history::FilesBack, String> {
    blocking(move || history::files_back(&workspace, &slug, &to, &expect)).await
}

#[tauri::command(async)]
pub async fn video_version_name(
    workspace: String,
    slug: String,
    id: String,
    name: String,
) -> Result<(), String> {
    blocking(move || history::name(&workspace, &slug, &id, &name)).await
}

#[tauri::command(async)]
pub async fn video_version_delete(
    workspace: String,
    slug: String,
    id: String,
) -> Result<(), String> {
    blocking(move || history::delete(&workspace, &slug, &id)).await
}

/// The user's video templates (`~/.nyxs/video-templates/`), newest first.
#[tauri::command(async)]
pub async fn video_templates() -> Result<Vec<TemplateInfo>, String> {
    blocking(templates::list).await
}

#[tauri::command(async)]
pub async fn video_template_timeline(id: String) -> Result<String, String> {
    blocking(move || templates::timeline(&id)).await
}

/// What a template of this project would take with it: sizes, to tell them before saving.
#[tauri::command(async)]
pub async fn video_template_needs(
    workspace: String,
    slug: String,
    scenes: Vec<String>,
) -> Result<TemplateNeeds, String> {
    blocking(move || templates::needs(&workspace, &slug, &scenes)).await
}

#[tauri::command(async)]
pub async fn video_template_save(
    app: AppHandle,
    workspace: String,
    slug: String,
    template: SaveTemplate,
) -> Result<TemplateInfo, String> {
    blocking(move || {
        templates::save(
            templates::tools(&app).as_deref(),
            &workspace,
            &slug,
            &template,
        )
    })
    .await
}

#[tauri::command(async)]
pub async fn video_template_rename(id: String, name: String) -> Result<TemplateInfo, String> {
    blocking(move || templates::rename(&id, &name)).await
}

#[tauri::command(async)]
pub async fn video_template_delete(id: String) -> Result<(), String> {
    blocking(move || templates::delete(&id)).await
}

/// A project with a template's files and the document made from its timeline.
#[tauri::command(async)]
pub async fn video_template_create(
    app: AppHandle,
    workspace: String,
    id: String,
    name: String,
    timeline: serde_json::Value,
) -> Result<FromTemplate, String> {
    blocking(move || {
        templates::create(
            templates::tools(&app).as_deref(),
            &workspace,
            &id,
            &name,
            &timeline,
        )
    })
    .await
}

/// The files chosen to fill a template, each looked at on its own.
#[tauri::command(async)]
pub async fn video_look_at_files(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<ChosenFile>, String> {
    blocking(move || templates::look_at(templates::tools(&app).as_deref(), &paths)).await
}

#[tauri::command(async)]
pub async fn video_adopt_project(
    app: AppHandle,
    workspace: String,
    path: String,
) -> Result<VideoProjectInfo, String> {
    blocking(move || sources::adopt(&app, &workspace, &path)).await
}

#[tauri::command(async)]
pub async fn video_detect_silences(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    threshold_db: f64,
    min_duration_ms: u64,
) -> Result<Vec<[u32; 2]>, String> {
    blocking(move || {
        media::detect_silences(
            &app,
            &workspace,
            &slug,
            &asset_id,
            threshold_db,
            min_duration_ms,
        )
    })
    .await
}

/// What was learned from listening to an asset: `kind` is "words" (its transcript) or "moments".
#[tauri::command(async)]
pub async fn video_read_transcript(
    workspace: String,
    slug: String,
    asset_id: String,
    kind: String,
) -> Result<Option<String>, String> {
    blocking(move || transcripts::read(&workspace, &slug, &asset_id, &kind)).await
}

#[tauri::command(async)]
pub async fn video_write_transcript(
    workspace: String,
    slug: String,
    asset_id: String,
    kind: String,
    json: String,
) -> Result<(), String> {
    blocking(move || transcripts::write(&workspace, &slug, &asset_id, &kind, &json)).await
}

/// How long an asset is, in ms, read from its file: for one the project doesn't have the length of.
#[tauri::command(async)]
pub async fn video_asset_length(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
) -> Result<u64, String> {
    blocking(move || transcripts::length_ms(&app, &workspace, &slug, &asset_id)).await
}

/// Some seconds of an asset's sound: a 16 kHz mono WAV, not kept on disk.
#[tauri::command(async)]
pub async fn video_take_audio(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    start_ms: u64,
    end_ms: u64,
) -> Result<tauri::ipc::Response, String> {
    blocking(move || transcripts::take_audio(&app, &workspace, &slug, &asset_id, start_ms, end_ms))
        .await
        .map(tauri::ipc::Response::new)
}

/// A subtitle file's bytes, from any folder the user names, as `video_import_media` takes footage.
#[tauri::command(async)]
pub async fn video_read_subtitles(path: String) -> Result<tauri::ipc::Response, String> {
    blocking(move || subtitles::read(&path))
        .await
        .map(tauri::ipc::Response::new)
}

/// Saves a subtitle file. `picked`: the user chose where, in the system's dialog.
#[tauri::command(async)]
pub async fn video_write_subtitles(
    path: String,
    content: String,
    picked: bool,
) -> Result<(), String> {
    blocking(move || subtitles::write(&path, &content, picked)).await
}

#[tauri::command(async)]
pub async fn video_extract_audio(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    start_ms: Option<u64>,
    end_ms: Option<u64>,
) -> Result<String, String> {
    blocking(move || media::extract_audio(&app, &workspace, &slug, &asset_id, start_ms, end_ms))
        .await
}

#[tauri::command(async)]
pub async fn video_asset_frame(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    time_secs: f64,
    small: Option<bool>,
) -> Result<String, String> {
    blocking(move || {
        media::asset_frame(
            &app,
            &workspace,
            &slug,
            &asset_id,
            time_secs,
            small.unwrap_or(false),
        )
    })
    .await
}

/// `%E2%82%AC` → `€`. Header values are ASCII, so the panel percent-encodes paths and names.
pub(crate) fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// What is known of the light copies of these assets, making the ones that are needed in the
/// background (`video-light-copy` events say how they go).
#[tauri::command(async)]
pub async fn video_light_copies(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_ids: Vec<String>,
) -> Result<Vec<LightCopy>, String> {
    blocking(move || light_copy::request(&app, &workspace, &slug, &asset_ids)).await
}

/// A piece of a file dropped from the OS, sent as a raw body with `x-workspace` and `x-name` headers
/// (no JSON, and never the whole file at once: a video is hundreds of MB). The first piece answers
/// with the path of the copy; the next ones bring it in `x-append`.
#[tauri::command]
pub async fn video_stage_file(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("video_stage_file expects the file's bytes as a raw body.".into());
    };
    let header = |k: &str| {
        request
            .headers()
            .get(k)
            .and_then(|v| v.to_str().ok())
            .map(percent_decode)
            .ok_or_else(|| format!("video_stage_file is missing the {k} header."))
    };
    let workspace = header("x-workspace")?;
    let name = header("x-name")?;
    let append = header("x-append").ok();
    let bytes = bytes.clone();
    blocking(move || match append {
        Some(path) => media::stage_more(&workspace, &path, &bytes),
        None => media::stage_file(&workspace, &name, &bytes),
    })
    .await
}

/// Gets a recording of the user's (their voice, the screen, the camera) ready to receive its pieces, and
/// answers its id. Fails with `DISK_FULL` when there isn't room to start.
#[tauri::command(async)]
pub async fn video_record_start(
    workspace: String,
    slug: String,
    info: recording::Info,
) -> Result<String, String> {
    blocking(move || recording::start(&workspace, &slug, &info)).await
}

/// Adds a piece to a recording: the bytes as the raw body; `x-workspace`, `x-slug` and `x-id` say which.
#[tauri::command(async)]
pub async fn video_record_write(
    request: tauri::ipc::Request<'_>,
) -> Result<recording::Space, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("video_record_write expects the piece's bytes as a raw body.".into());
    };
    let header = |k: &str| {
        request
            .headers()
            .get(k)
            .and_then(|v| v.to_str().ok())
            .map(percent_decode)
            .ok_or_else(|| format!("video_record_write is missing the {k} header."))
    };
    let (workspace, slug, id) = (header("x-workspace")?, header("x-slug")?, header("x-id")?);
    let bytes = bytes.clone();
    blocking(move || recording::write(&workspace, &slug, &id, &bytes)).await
}

/// Where a voice starts: the frame of the composition, and the samples heard before it was on screen.
#[tauri::command(async)]
pub async fn video_record_note(
    workspace: String,
    slug: String,
    id: String,
    frame: u64,
    skip: u64,
) -> Result<(), String> {
    blocking(move || recording::note(&workspace, &slug, &id, frame, skip)).await
}

/// Makes a recording a file of the project, with its asset (not in the timeline yet) and where it goes.
#[tauri::command(async)]
pub async fn video_record_finish(
    app: AppHandle,
    workspace: String,
    slug: String,
    id: String,
) -> Result<recording::Finished, CmdError> {
    blocking(move || recording::finish(&app, &workspace, &slug, &id)).await
}

#[tauri::command(async)]
pub async fn video_record_discard(
    workspace: String,
    slug: String,
    id: String,
) -> Result<(), String> {
    blocking(move || recording::discard(&workspace, &slug, &id)).await
}

/// The recordings that were never finished (the app closed), but the one being made now.
#[tauri::command(async)]
pub async fn video_recordings_left(
    workspace: String,
    slug: String,
    live: Option<String>,
) -> Result<Vec<recording::Left>, String> {
    blocking(move || recording::left(&workspace, &slug, live.as_deref())).await
}

/// N frames of a composition or a media asset as one labeled image in the cache.
#[tauri::command(async)]
pub async fn video_contact_sheet(
    app: AppHandle,
    workspace: String,
    slug: String,
    request: serde_json::Value,
    job_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || {
        tools::run(
            &app,
            tools::Kind::ContactSheet,
            &workspace,
            &slug,
            request,
            job_id,
        )
    })
    .await
}

/// Every frame drawn once, and the faults found in them.
#[tauri::command(async)]
pub async fn video_check(
    app: AppHandle,
    workspace: String,
    slug: String,
    request: serde_json::Value,
    job_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || tools::run(&app, tools::Kind::Check, &workspace, &slug, request, job_id)).await
}

/// A small, low-fps review clip of a frame range, in the cache.
#[tauri::command(async)]
pub async fn video_proxy(
    app: AppHandle,
    workspace: String,
    slug: String,
    request: serde_json::Value,
    job_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || tools::run(&app, tools::Kind::Proxy, &workspace, &slug, request, job_id)).await
}

/// Films a web page through scripted steps into `media/`; read-only unless writes are allowed.
#[tauri::command(async)]
pub async fn video_record(
    app: AppHandle,
    workspace: String,
    slug: String,
    request: serde_json::Value,
    job_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || {
        tools::run(
            &app,
            tools::Kind::Record,
            &workspace,
            &slug,
            request,
            job_id,
        )
    })
    .await
}

/// Writes an original music bed into `media/`.
#[tauri::command(async)]
pub async fn video_music(
    app: AppHandle,
    workspace: String,
    slug: String,
    request: serde_json::Value,
    job_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || tools::run(&app, tools::Kind::Music, &workspace, &slug, request, job_id)).await
}

/// Writes sound effects into `media/`: recordings from the user's sound library (made with their
/// ElevenLabs key the first time a kind is asked for, see `sfx_library.rs`), else synthesized.
#[tauri::command(async)]
pub async fn video_sfx(
    app: AppHandle,
    workspace: String,
    slug: String,
    mut request: serde_json::Value,
    user_id: Option<String>,
    job_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || {
        let cancelled = std::sync::atomic::AtomicBool::new(false);
        let access = sfx_library::access(&app, user_id.as_deref(), &cancelled)?;
        let sounds = request["sounds"].as_array().cloned().unwrap_or_default();
        let mut warnings = Vec::new();
        let recordings = sfx_library::recordings_for(
            &sfx_library::library_dir()?,
            access.as_ref(),
            &sounds,
            &mut warnings,
        );
        if let Some(map) = request.as_object_mut() {
            map.insert("recordings".into(), serde_json::json!(recordings));
        }
        let mut made = tools::run(&app, tools::Kind::Sfx, &workspace, &slug, request, job_id)?;
        if !warnings.is_empty() {
            made["warnings"] = serde_json::json!(warnings);
        }
        Ok(made)
    })
    .await
}

/// Generated sound effects into `media/` (`foley.rs`): one-shots for `sfx` and walks given step
/// by step. Nothing recorded or paid for.
#[tauri::command(async)]
pub async fn video_foley(
    workspace: String,
    slug: String,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    blocking(move || {
        let fps = request
            .get("fps")
            .and_then(serde_json::Value::as_f64)
            .filter(|f| *f > 0.0)
            .unwrap_or(30.0);
        foley::make(&workspace, &slug, fps, &request)
    })
    .await
}

/// A generated step for every landing of the cast of a composition's directed scenes, read from
/// the scenes themselves (`review.mjs` `steps`), one file per walk (`foley.rs`).
#[tauri::command(async)]
pub async fn video_footsteps(
    app: AppHandle,
    workspace: String,
    slug: String,
    request: serde_json::Value,
    job_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || {
        let ask = serde_json::json!({ "compositionId": request.get("compositionId") });
        let found = tools::run(&app, tools::Kind::Steps, &workspace, &slug, ask, job_id)?;
        foley::auto_steps(
            &workspace,
            &slug,
            &found,
            &request,
            &runtime::ready_dir(&app)?,
        )
    })
    .await
}

/// The user's sound library: what it has, making the takes it lacks, removing the ones they
/// didn't like (see `sfx_library.rs`).
#[tauri::command(async)]
pub async fn video_sound_library(
    app: AppHandle,
    request: serde_json::Value,
    user_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || sfx_library::run(&app, user_id.as_deref(), request)).await
}

/// The user's library of 3D models, textures and HDR skies: search it, search Poly Haven and
/// Sketchfab, import, review and remove (see `asset_library.rs`).
#[tauri::command(async)]
pub async fn video_asset_library(
    app: AppHandle,
    request: serde_json::Value,
    user_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || asset_library::run(request, || sketchfab_key::get(&app, user_id.as_deref())))
        .await
}

/// Whether the user's Sketchfab token is saved.
#[tauri::command(async)]
pub async fn video_sketchfab_connected(
    app: AppHandle,
    user_id: Option<String>,
) -> Result<bool, String> {
    blocking(move || Ok(sketchfab_key::get(&app, user_id.as_deref())?.is_some())).await
}

#[tauri::command(async)]
pub fn video_sketchfab_connect(
    app: AppHandle,
    token: String,
    user_id: Option<String>,
) -> Result<(), crate::error::CmdError> {
    sketchfab_key::connect(&app, user_id.as_deref(), &token)
}

#[tauri::command(async)]
pub fn video_sketchfab_disconnect(
    app: AppHandle,
    user_id: Option<String>,
) -> Result<(), crate::error::CmdError> {
    sketchfab_key::disconnect(&app, user_id.as_deref())
}

/// Measures a finished render's loudness and brings it to a target, in place.
#[tauri::command(async)]
pub async fn video_loudness(
    app: AppHandle,
    workspace: String,
    slug: String,
    request: serde_json::Value,
    job_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || {
        tools::run(
            &app,
            tools::Kind::Loudness,
            &workspace,
            &slug,
            request,
            job_id,
        )
    })
    .await
}

/// Says a narration into `media/` with the time of every word (see `voice.rs`).
#[tauri::command(async)]
pub async fn video_voice(
    app: AppHandle,
    workspace: String,
    slug: String,
    request: voice::VoiceRequest,
    user_id: Option<String>,
    job_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || voice::run(&app, &workspace, &slug, request, user_id.as_deref(), job_id)).await
}

/// What a narration was made from, to redo a line or caption it; null when it isn't known here.
#[tauri::command(async)]
pub async fn video_voice_recall(
    workspace: String,
    slug: String,
    src: String,
) -> Result<serde_json::Value, String> {
    blocking(move || voice::recall(&workspace, &slug, &src)).await
}

#[tauri::command(async)]
pub async fn video_voice_library(
    app: AppHandle,
    query: String,
    gender: String,
    language: String,
    user_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || {
        voice::library(&app, &query, &gender, &language, user_id.as_deref())
            .map(|v| serde_json::json!(v))
    })
    .await
}

#[tauri::command(async)]
pub async fn video_voice_add(
    app: AppHandle,
    voice: String,
    query: String,
    user_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || voice::add(&app, &voice, &query, user_id.as_deref())).await
}

/// The voice services that have a key saved.
#[tauri::command(async)]
pub async fn video_voice_connected(
    app: AppHandle,
    user_id: Option<String>,
) -> Result<Vec<&'static str>, String> {
    blocking(move || voice_keys::connected(&app, user_id.as_deref())).await
}

#[tauri::command(async)]
pub fn video_voice_connect(
    app: AppHandle,
    service: String,
    key: String,
    user_id: Option<String>,
) -> Result<(), crate::error::CmdError> {
    voice_keys::connect(&app, user_id.as_deref(), &service, &key)
}

#[tauri::command(async)]
pub fn video_voice_disconnect(
    app: AppHandle,
    service: String,
    user_id: Option<String>,
) -> Result<(), crate::error::CmdError> {
    voice_keys::disconnect(&app, user_id.as_deref(), &service)
}

/// Keeps what the user decided about a voice they heard.
#[tauri::command(async)]
pub async fn video_voice_mark(
    engine: String,
    voice: String,
    status: voice_choices::Status,
    note: String,
) -> Result<(), String> {
    blocking(move || voice_choices::mark(&engine, &voice, status, &note)).await
}

#[tauri::command(async)]
pub async fn video_voice_list(
    app: AppHandle,
    engine: String,
    query: String,
    gender: String,
    language: String,
    user_id: Option<String>,
) -> Result<voice::VoiceList, String> {
    blocking(move || {
        voice::list(
            &app,
            &engine,
            &query,
            &gender,
            &language,
            user_id.as_deref(),
        )
    })
    .await
}

/// Finds the faces of a video asset between two times, for the 9:16 reframe. Progress and errors
/// as any tool: `video-tool-progress` under `job_id`.
#[tauri::command(async)]
pub async fn video_reframe_detect(
    app: AppHandle,
    workspace: String,
    slug: String,
    request: serde_json::Value,
    job_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || reframe::detect(&app, &workspace, &slug, &request, job_id)).await
}

/// Where the shots of a stretch of a video start, in seconds of the file. Progress and errors as any tool.
#[tauri::command(async)]
pub async fn video_shots(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_id: String,
    from_secs: f64,
    to_secs: f64,
    job_id: Option<String>,
) -> Result<footage::Shots, String> {
    blocking(move || {
        footage::shots(
            &app, &workspace, &slug, &asset_id, from_secs, to_secs, job_id,
        )
    })
    .await
}

/// What there is to search the project's footage by picture.
#[tauri::command(async)]
pub async fn video_looked(workspace: String, slug: String) -> Result<footage::Looked, String> {
    blocking(move || footage::status(&workspace, &slug)).await
}

/// Looks at the videos and photos nobody has looked at yet, on this computer.
#[tauri::command(async)]
pub async fn video_look(
    app: AppHandle,
    workspace: String,
    slug: String,
    asset_ids: Option<Vec<String>>,
    job_id: Option<String>,
    download: bool,
) -> Result<serde_json::Value, String> {
    blocking(move || footage::look(&app, &workspace, &slug, asset_ids, job_id, download)).await
}

/// The moments that look most like some words: `[{id, secs, score}]`.
#[tauri::command(async)]
pub async fn video_find_pictures(
    app: AppHandle,
    workspace: String,
    slug: String,
    words: String,
    job_id: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || footage::find(&app, &workspace, &slug, &words, job_id)).await
}

#[tauri::command]
pub fn video_tool_cancel(job_id: String) {
    // Killing a process tree can block for a moment: never on the main thread.
    std::thread::spawn(move || {
        voice::cancel(&job_id);
        sound::cancel(&job_id);
        footage::cancel(&job_id);
        cutout::cancel(&job_id);
        tools::cancel(&job_id);
    });
}

/// Kills every player server, render and task: called when the app quits.
pub fn shutdown_all() {
    scene_preview::shutdown_all();
    light_copy::shutdown_all();
    player::shutdown_all();
    render::shutdown_all();
    voice::shutdown_all();
    sound::shutdown_all();
    footage::shutdown_all();
    cutout::shutdown_all();
    tools::shutdown_all();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_percent_encoded_headers() {
        assert_eq!(percent_decode("D%3A%5Cwork%5Csite"), r"D:\work\site");
        assert_eq!(
            percent_decode("canci%C3%B3n%20final.mp4"),
            "canción final.mp4"
        );
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("a%zzb"), "a%zzb");
    }

    #[test]
    fn a_timeline_the_editor_already_has_comes_back_as_null() {
        let text = "{\n  \"version\": 1\n}\n".to_string();
        let hash = timeline_hash(&text);
        assert_ne!(hash, timeline_hash("{\"version\":1}"));
        // Without `known`, the text as always (the agent's tools and the captions read it so).
        assert_eq!(
            read_timeline_checked(text.clone(), None),
            TimelineRead::Text(text.clone())
        );
        assert_eq!(
            read_timeline_checked(text.clone(), Some(std::slice::from_ref(&hash))),
            TimelineRead::Checked(None)
        );
        assert_eq!(
            read_timeline_checked(text.clone(), Some(&["other".into()])),
            TimelineRead::Checked(Some(TimelineText {
                text: text.clone(),
                hash: hash.clone()
            }))
        );
        assert_eq!(
            serde_json::to_value(read_timeline_checked(text.clone(), None)).unwrap(),
            serde_json::json!(text)
        );
        assert_eq!(
            serde_json::to_value(TimelineRead::Checked(None)).unwrap(),
            serde_json::Value::Null
        );
    }
}
