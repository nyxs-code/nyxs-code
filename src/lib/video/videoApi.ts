/**
 * Typed wrappers for the Nyxs Video backend (`src-tauri/src/video/`). The contract is
 * `docs/video-editor-spec.md`; every error rejects with the backend's English message.
 */
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@/lib/ipc";
import type { SongBeats } from "./beats";
import type { SoundLevel } from "./motionLook";
import type { TemplateContent, TemplateSlot, TemplateText } from "./templates";
import type { Asset, Timeline } from "./timelineSchema";

export interface VideoEnv {
  /** e.g. "20.11.1", or null when Node.js isn't installed. */
  node: string | null;
  npm: string | null;
  /** Node 18+ and npm are there, so a project's install brings Remotion's ffmpeg/ffprobe. */
  ffmpegViaRemotion: boolean;
}

/** The shared video runtime (Remotion, React, engine) installed once under ~/.nyxs/video-runtime/. */
export interface RuntimeStatus {
  installed: boolean;
  version: string;
  /** Absolute folder of this app's runtime (may not exist yet). */
  path: string;
  installing: boolean;
}

export interface RuntimeProgress {
  stage: "copying" | "installing" | "browser" | "player" | "done" | "error";
  line?: string;
  /** 0..1 at stage changes only; output lines come without it. */
  progress?: number;
  /** On the `error` event: what failed (same text as `line`). */
  error?: string;
}

/** The name the panel and agent sessions use. */
export type VideoRuntimeStatus = RuntimeStatus;

export interface VideoPreset {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
}

export interface VideoCompositionInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  /** "timeline": from timeline.json; "project": registered by an adopted project's own code. */
  source: "timeline" | "project";
}

export interface VideoProjectInfo {
  slug: string;
  /** "nyxs": light project under `videos/`; "remotion": an adopted Remotion project; "legacy":
   *  made with the first design (own node_modules): offer `convertToLight`. */
  kind: "nyxs" | "remotion" | "legacy";
  /** Absolute folder of the project. */
  path: string;
  name: string;
  compositions: VideoCompositionInfo[];
  /** Milliseconds since the epoch when timeline.json last changed. */
  updatedAt: number;
  /** Absolute path of the project's thumbnail (a still at ~10 % of the first composition, in the
   *  app's cache), for `convertFileSrc`. Refreshed in the background: see `onThumbnailReady`. */
  thumbnail?: string | null;
  /** False when it can't play yet: the shared runtime isn't installed (Nyxs projects) or an
   *  adopted project has no node_modules. `install()` fixes either. */
  installed: boolean;
}

export interface PlayerInfo {
  url: string;
  port: number;
}

export type VideoCodec = "h264" | "h265" | "vp8" | "vp9" | "prores" | "gif";

export interface RenderOptions {
  compositionId: string;
  codec: VideoCodec;
  crf?: number;
  scale?: number;
  /** Inclusive frame range. */
  frameRange?: [number, number];
  /** GIF only: lower frame rate (drops frames); other codecs keep the composition's fps. */
  fps?: number;
  audioCodec?: string;
  muted?: boolean;
  /** Bring the finished mix to -14 LUFS once the render ends (the app's loudness task). */
  normalize?: boolean;
  /** `false`: encode on the CPU even when the graphics card could (Settings › Export). */
  gpuEncoder?: boolean;
  /** File name in the project's `out/`; the codec's extension is added. */
  outputName: string;
}

export type RenderNotice = "graphicsCpu" | "graphicsOnePage" | "graphicsPlain" | "graphicsFailed" | "encoderCpu" | "encoderFailed";

export interface RenderProgress {
  renderId: string;
  /** `queued` while another heavy video job on the computer draws first. */
  stage: "queued" | "bundling" | "rendering" | "encoding" | "done" | "error" | "cancelled";
  /** 0..1 of the whole job, bundling included. */
  progress: number;
  renderedFrames: number;
  totalFrames: number;
  etaSecs?: number;
  /** The ffmpeg encoder in use (`h264_nvenc`, `libx264`...), once it's known. */
  encoder?: string;
  /** What draws the frames, once it's known. */
  graphics?: "gpu" | "cpu";
  /** The project draws with WebGL: the card builds its shaders before the first frame. */
  webgl?: boolean;
  /** What isn't done on the graphics card. */
  notices?: RenderNotice[];
  outputPath?: string;
  error?: string;
}

export interface InstallProgress {
  slug: string;
  line: string;
  /** Set on the last event of an install. */
  done?: boolean;
  error?: string;
}

export const checkEnv = () => invoke<VideoEnv>("video_check_env");

export const runtimeStatus = () => invoke<RuntimeStatus>("video_runtime_status");

/** Installs the shared runtime once (minutes the first time; follow it with
 *  `onRuntimeProgress`). Calls while it installs resolve when that same install ends. */
export const runtimeInstall = () => invoke<RuntimeStatus>("video_runtime_install");

export const listProjects = (workspace: string) => invoke<VideoProjectInfo[]>("video_list_projects", { workspace });

/** Writes a light project (timeline.json, scenes/, media/): instant, no npm. */
export const createProject = (workspace: string, name: string, preset: VideoPreset) =>
  invoke<VideoProjectInfo>("video_create_project", { workspace, name, preset });

/** A new project from existing files, sized after the first video, the files on its tracks. */
export const createFromMedia = (workspace: string, paths: string[], name?: string) =>
  invoke<VideoProjectInfo>("video_create_from_media", { workspace, paths, name: name ?? null });

/** A video the user keeps to make more like it (src-tauri/src/video/templates.rs). */
export interface TemplateInfo {
  id: string;
  name: string;
  /** Milliseconds since the epoch. */
  createdAt: number;
  slots: TemplateSlot[];
  texts: TemplateText[];
  /** The files that stay in every video. */
  fixed: TemplateFile[];
  /** The ones among them that were lost. */
  missing: TemplateFile[];
  bytes: number;
  /** Absolute paths, for `convertFileSrc`; `examples` by slot id. */
  cover: string | null;
  examples: Record<string, string>;
  width: number;
  height: number;
  seconds: number;
  /** It can't be read: it can only be deleted. */
  broken: boolean;
}

export interface TemplateFile {
  src: string;
  name: string;
}

/** What a project's template would carry: the media folder's sizes by `src`, its scenes' code and the
 *  media that code names. */
export interface TemplateNeeds {
  sizes: Record<string, number>;
  sceneBytes: number;
  sceneMedia: string[];
}

export const listTemplates = () => invoke<TemplateInfo[]>("video_templates");
export const templateTimeline = (id: string) => invoke<string>("video_template_timeline", { id });
export const templateNeeds = (workspace: string, slug: string, scenes: string[]) => invoke<TemplateNeeds>("video_template_needs", { workspace, slug, scenes });
export const saveTemplate = (workspace: string, slug: string, template: TemplateContent & { name: string; replaces: string | null }) =>
  invoke<TemplateInfo>("video_template_save", { workspace, slug, template });
export const renameTemplate = (id: string, name: string) => invoke<TemplateInfo>("video_template_rename", { id, name });
/** To the OS trash. */
export const deleteTemplate = (id: string) => invoke<void>("video_template_delete", { id });
/** A project with the template's files and this document. */
export const createFromTemplate = (workspace: string, id: string, name: string, timeline: Timeline) =>
  invoke<{ project: VideoProjectInfo; missing: TemplateFile[] }>("video_template_create", { workspace, id, name, timeline });

/** A file chosen for a template, looked at before there is a project. */
export interface ChosenFile {
  path: string;
  /** What it would be as an asset; null when it can't be used. */
  asset: Asset | null;
  error: "unsupported" | "unreadable" | "missing" | null;
  picture: string | null;
}

export const lookAtFiles = (paths: string[]) => invoke<ChosenFile[]>("video_look_at_files", { paths });

/** Opens a Remotion project from the workspace (writes a timeline.json if missing; its code and
 *  node_modules are left as they are). */
export const adoptProject = (workspace: string, path: string) =>
  invoke<VideoProjectInfo>("video_adopt_project", { workspace, path });

/** Makes a project playable: installs the shared runtime (Nyxs projects, `onRuntimeProgress`)
 *  or runs `npm install` in an adopted project (`onInstallProgress`). Rejects with the output. */
export const install = (workspace: string, slug: string) =>
  invoke<VideoProjectInfo>("video_install", { workspace, slug });

export const playerStart = (workspace: string, slug: string) => invoke<PlayerInfo>("video_player_start", { workspace, slug });

/** The panel let go of the project: its server stays warm for the next open. */
export const playerStop = (workspace: string, slug: string) => invoke<void>("video_player_stop", { workspace, slug });

/** Really stops the project's server, for a Retry: the next `playerStart` gets a new one. */
export const playerKill = (workspace: string, slug: string) => invoke<void>("video_player_kill", { workspace, slug });

/** Says that this window's player has been running since `since`, or that it stopped (null): what draws in the
 *  background waits for it. Counts for a few seconds, so it's said again while it plays. */
export const playerPlaying = (since: number | null) => invoke<void>("video_playing", { since });

export const readTimeline = (workspace: string, slug: string) => invoke<string>("video_read_timeline", { workspace, slug });

/** Atomic write; text that isn't JSON is refused. */
export const writeTimeline = (workspace: string, slug: string, json: string) =>
  invoke<void>("video_write_timeline", { workspace, slug, json });

/** Copies the files into the project's `media/` (`public/media/` in an adopted project) and
 *  returns their assets; adding them to the timeline
 *  is up to the caller. */
export const importMedia = (workspace: string, slug: string, paths: string[]) =>
  invoke<Asset[]>("video_import_media", { workspace, slug, paths });

/** A file directly in a project's media folder, registered in the timeline or not. */
export interface MediaFile {
  /** What an asset's `src` would be: "media/x.mp4". */
  src: string;
  path: string;
  size: number;
}

export const listMedia = (workspace: string, slug: string) => invoke<MediaFile[]>("video_list_media", { workspace, slug });

/** Cached JPEG paths (one for an image), spread over the asset's length. */
export const thumbnails = (workspace: string, slug: string, assetId: string, count: number) =>
  invoke<string[]>("video_thumbnails", { workspace, slug, assetId, count });

/** Cached peaks, 0 (silence) to 1 (full scale). */
export const waveform = (workspace: string, slug: string, assetId: string, buckets: number) =>
  invoke<number[]>("video_waveform", { workspace, slug, assetId, buckets });

/** The sounds made for a project's clips, by asset id and `soundKey`: the file, and the seconds of the
 *  asset it has. */
export type SoundFiles = Record<string, Record<string, { path: string; spans: [number, number][] }>>;

/** Makes the sounds the clips of `timeline` need and answers when they are ready. Progress arrives as
 *  `video-tool-progress` (stages download, clean, measure, mix); `cancelTool` stops it. The voice cleaner is
 *  only downloaded with `download`: without it, a computer that doesn't have it fails saying what it weighs. */
export const prepareSounds = (workspace: string, slug: string, timeline: unknown, compositionId: string | null, jobId: string, download: boolean) =>
  invoke<SoundFiles>("video_prepare_sounds", { workspace, slug, timeline, compositionId, jobId, download });

/** The people of an asset apart from what is behind them: its file, its address on the player's server and
 *  the seconds of the asset that were looked at. The file is the picture above and its matte below. */
export interface CutoutSource {
  path: string;
  url: string;
  spans: [number, number][];
  width: number;
  height: number;
}

/** The cutouts a project already has, by asset id, and the megabytes making more would download first. */
export const cutouts = (workspace: string, slug: string) => invoke<{ sources: Record<string, CutoutSource>; downloadMb: number }>("video_cutouts", { workspace, slug });

/** Cuts some stretches of an asset (seconds of its file), keeping what it finishes. Without `download`, a
 *  computer that doesn't have the model fails saying what it weighs. `waited`: an export, or somebody, waits
 *  for it. */
export const cutoutPrepare = (workspace: string, slug: string, assetId: string, spans: [number, number][], jobId: string, download: boolean, waited: boolean) =>
  invoke<CutoutSource>("video_cutout_prepare", { workspace, slug, assetId, spans, jobId, download, waited });

/** One frame with only its people: the picture's path, how much of it they take (0..1), the time a look
 *  and a frame take on this computer, and what part of the frames needs a look by how much it moves
 *  and how much of the computer other programs were using (0..1). */
export const cutoutTry = (workspace: string, slug: string, assetId: string, atSecs: number, jobId: string, download: boolean) =>
  invoke<{ output: string; people: number; msPerLook: number; msPerFrame: number; looks: number; others: number }>("video_cutout_try", { workspace, slug, assetId, atSecs, jobId, download });

/** The megabytes cleaning a voice downloads the first time; 0 once they are here. */
export const voiceCleanerMb = () => invoke<number>("video_voice_cleaner_mb");

/** How loud some seconds of an asset are, without their noise when `clean`, and the gain that brings them
 *  to the volume every clip shares: null when there is nothing to hear. */
export const measureSound = (workspace: string, slug: string, assetId: string, span: [number, number], clean: boolean, jobId: string, download: boolean) =>
  invoke<{ lufs: number; peakDb: number; gainDb: number | null }>("video_measure_sound", { workspace, slug, assetId, span, clean, jobId, download });

/** The beats of a file's sound, found once and kept. `by`: "network" (downloaded first when `download`),
 *  "ear" (the app's own, nothing to download) or "any" (what is kept or can be found without asking). With
 *  `onlyKept` it answers null instead of listening. Progress arrives as `video-tool-progress`, stage "beats". */
export const findBeats = (workspace: string, slug: string, assetId: string, opts: { by: "network" | "ear" | "any"; jobId: string; download?: boolean; onlyKept?: boolean }) =>
  invoke<SongBeats | null>("video_beats", { workspace, slug, assetId, by: opts.by, download: opts.download ?? false, onlyKept: opts.onlyKept ?? false, jobId: opts.jobId });

/** How loud a file is along it, found once and kept: what moves a clip with the music. */
export const soundLevel = (workspace: string, slug: string, assetId: string, jobId: string) => invoke<SoundLevel>("video_sound_level", { workspace, slug, assetId, jobId });

/** The megabytes the beat finder downloads the first time; 0 once they are here. */
export const beatFinderMb = () => invoke<number>("video_beat_finder_mb");

/** Silent stretches as `[start, end)` frame ranges at the asset's own fps. */
export const detectSilences = (workspace: string, slug: string, assetId: string, thresholdDb: number, minDurationMs: number) =>
  invoke<[number, number][]>("video_detect_silences", { workspace, slug, assetId, thresholdDb, minDurationMs });

/** Those of these assets whose sound is in a format that can't be read, with its name ("E-AC-3"). */
export const unreadableSounds = (workspace: string, slug: string, assetIds: string[]) =>
  invoke<Record<string, string>>("video_unreadable_sounds", { workspace, slug, assetIds });

/** Path of a 16 kHz mono 16-bit WAV of the asset's audio between the two times (cached). */
export const extractAudio = (workspace: string, slug: string, assetId: string, startMs?: number, endMs?: number) =>
  invoke<string>("video_extract_audio", { workspace, slug, assetId, startMs: startMs ?? null, endMs: endMs ?? null });

/** Where the shots of a stretch of a file start, in seconds of the file. */
export interface ShotTimes {
  cuts: number[];
  /** The middle of each fade from one shot to the next. */
  fades: number[];
}

export const findShots = (workspace: string, slug: string, assetId: string, fromSecs: number, toSecs: number, jobId: string) =>
  invoke<ShotTimes>("video_shots", { workspace, slug, assetId, fromSecs, toSecs, jobId });

/** The megabytes the first search by picture downloads (0 once they are here), and the files already looked at. */
export const lookedAt = (workspace: string, slug: string) => invoke<{ downloadMb: number; ready: string[] }>("video_looked", { workspace, slug });

/** Looks at the videos and photos nobody has looked at yet. */
export const lookAtFootage = (workspace: string, slug: string, jobId: string, download: boolean) =>
  invoke<{ failed: { id: string; error: string }[] | null }>("video_look", { workspace, slug, assetIds: null, jobId, download });

/** A moment of a file that looks like what was searched. */
export interface PictureMoment {
  id: string;
  secs: number;
  score: number;
}

export const findPictures = (workspace: string, slug: string, words: string, jobId: string) => invoke<PictureMoment[]>("video_find_pictures", { workspace, slug, words, jobId });

/** A subtitle file's bytes, from any folder. */
export const readSubtitleBytes = async (path: string) => new Uint8Array(await invoke<ArrayBuffer>("video_read_subtitles", { path }));

/** Saves a subtitle file; `picked` when the user chose its place in the system's dialog. */
export const writeSubtitleFile = (path: string, content: string, picked: boolean) => invoke<void>("video_write_subtitles", { path, content, picked });

/** What was learned from listening to an asset, kept by its file: its "words" or the "moments" proposed. */
export const readTranscriptNote = (workspace: string, slug: string, assetId: string, kind: "words" | "moments") =>
  invoke<string | null>("video_read_transcript", { workspace, slug, assetId, kind });
export const writeTranscriptNote = (workspace: string, slug: string, assetId: string, kind: "words" | "moments", json: string) =>
  invoke<void>("video_write_transcript", { workspace, slug, assetId, kind, json });

/** How long an asset is, in ms, read from its file: for one the project doesn't have the length of. */
export const assetLength = (workspace: string, slug: string, assetId: string) => invoke<number>("video_asset_length", { workspace, slug, assetId });

/** Some of an asset's sound as a 16 kHz mono 16-bit WAV, with nothing kept on disk. */
export const takeAudio = (workspace: string, slug: string, assetId: string, startMs: number, endMs: number) =>
  invoke<ArrayBuffer>("video_take_audio", { workspace, slug, assetId, startMs: Math.round(startMs), endMs: Math.round(endMs) });

/** Path of a full-size PNG of the asset itself (not the composition) at `timeSecs` (cached). */
export const assetFrame = (workspace: string, slug: string, assetId: string, timeSecs: number, small = false) =>
  invoke<string>("video_asset_frame", { workspace, slug, assetId, timeSecs, small });

export interface ToolProgress {
  jobId: string;
  /** "bundling" | "rendering" | "encoding". */
  stage: string;
  /** 0..1 of the current stage. */
  progress?: number;
  rendered?: number;
  total?: number;
}

export interface SheetFrame {
  frame: number;
  timecode: string;
  timeSecs: number;
  /** Names of the visible clips at this frame (compositions only). */
  clips?: string;
}

export interface ContactSheetRequest {
  /** A composition (the first one when neither this nor `assetId` is given)… */
  compositionId?: string;
  /** …or a video asset of the project, read directly from its file. */
  assetId?: string;
  /** Evenly spaced frames, default 12, at most 100. Ignored when `frames` is given. */
  count?: number;
  frames?: number[];
  /** Inclusive; the frames are spread over it instead of the whole source. */
  frameRange?: [number, number];
  /** One frame of each shot, labeled with its number and what is said over it. */
  perShot?: boolean;
  columns?: number;
  thumbWidth?: number;
  /** Only this box of the picture, [left, top, right, bottom] as shares 0..1, drawn big: to look at one place frame by frame. */
  crop?: [number, number, number, number];
}

export interface ContactSheetResult {
  /** A JPEG in the project's cache. */
  path: string;
  width: number;
  height: number;
  columns: number;
  frames: SheetFrame[];
  /** Null for assets, which need no bundle. */
  bundleReused: boolean | null;
  /** What drew the frames; not for assets. */
  graphics?: "gpu" | "cpu";
  notices?: RenderNotice[];
  /** What the directed scenes among those frames say about their own plan. */
  plan?: CheckFinding[];
  elapsedMs: number;
  /** Seconds it waited for another heavy video job on this computer to finish first. */
  waitedSecs?: number;
}

/**
 * One labeled image of N frames, from disk: unsaved edits in the store don't show, so save first.
 * `jobId` names the task for `onToolProgress` and `cancelTool`.
 */
export const contactSheet = (workspace: string, slug: string, request: ContactSheetRequest, jobId?: string) =>
  invoke<ContactSheetResult>("video_contact_sheet", { workspace, slug, request, jobId: jobId ?? null });

/** A fault the checker found; frames are inclusive. */
export interface CheckFinding {
  code: string;
  severity: "high" | "medium" | "low";
  from: number;
  to: number;
  what: string;
  /** Characters with the same fault at the same time, besides the one told. */
  more?: number;
  shot?: number;
}

export interface CheckResult {
  /** A JPEG of `framesShown`, when there is something to look at. */
  path?: string;
  findings: CheckFinding[];
  /** What the directed scenes say about their own plan, from marks and framings and not from the frames. */
  plan?: CheckFinding[];
  framesShown: number[];
  frames: number;
  frameRange: [number, number];
  shots: number;
  /** Characters of the 3D kit it could measure. */
  characters: number;
  /** The asset library's models, textures and skies the frames loaded (`pending` ones aren't reviewed yet). */
  assets?: { id: string; name: string; license: string; credit: string; status?: string; missing?: boolean }[];
  graphics?: "gpu" | "cpu";
  notices?: RenderNotice[];
  elapsedMs: number;
  /** Seconds it waited for another heavy video job on this computer to finish first. */
  waitedSecs?: number;
}

/** Every frame drawn once, with the faults a program finds in them. The frames stay for `contactSheet`. */
export const check = (workspace: string, slug: string, request: { compositionId?: string; frameRange?: [number, number] }, jobId?: string) =>
  invoke<CheckResult>("video_check", { workspace, slug, request, jobId: jobId ?? null });

export interface ProxyRequest {
  compositionId?: string;
  /** Inclusive; the whole composition by default. */
  frameRange?: [number, number];
  /** Output height, default 360. */
  height?: number;
  /** Target rate, default 12: the nearest whole division of the composition's rate. */
  fps?: number;
  /** With the composition's audio, which takes a second pass. Default false. */
  audio?: boolean;
}

export interface ProxyResult {
  /** An MP4 in the project's cache. */
  path: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  frameRange: [number, number];
  bundleReused: boolean;
  graphics?: "gpu" | "cpu";
  notices?: RenderNotice[];
  bundleMs: number;
  elapsedMs: number;
  /** Seconds it waited for another heavy video job on this computer to finish first. */
  waitedSecs?: number;
}

/** A small review clip, from disk like `contactSheet`. Timeline edits reuse the bundle. */
export const proxy = (workspace: string, slug: string, request: ProxyRequest, jobId?: string) =>
  invoke<ProxyResult>("video_proxy", { workspace, slug, request, jobId: jobId ?? null });

/** Elements are found by `selector` (CSS) or visible `text`, `nth` picks among several matches. */
export type RecordStep = { label?: string; timeoutMs?: number } & (
  | { type: "goto"; url: string; settleMs?: number }
  | { type: "click" | "hover"; selector?: string; text?: string; nth?: number; moveMs?: number }
  | { type: "type"; text: string; selector?: string; nth?: number; delayMs?: number }
  /** e.g. "Enter", "Control+A". */
  | { type: "press"; key: string }
  | { type: "scroll"; y?: number; x?: number; selector?: string; text?: string; nth?: number; durationMs?: number }
  | { type: "wait"; ms?: number; selector?: string; text?: string }
  | { type: "eval"; js: string }
  /** Only adds an entry to the result's `events`. */
  | { type: "mark" }
);

export interface RecordRequest {
  steps: RecordStep[];
  /** CSS pixels and device scale; the clip is width×scale by height×scale. Default 1536×864 at 2. */
  viewport?: { width?: number; height?: number; scale?: number };
  colorScheme?: "light" | "dark";
  /** The clip's constant rate, default 60. */
  fps?: number;
  /** The file's name in `media/`. */
  name?: string;
  /** A visible pointer, default true. */
  cursor?: boolean;
  /** URL globs (`*`) or `/regex/` allowed to write. Everything else that isn't GET/HEAD/OPTIONS is
   *  answered locally and listed in the result's `blocked`. */
  allowWrites?: string[];
  /** URL globs of WebSockets to let through; others stay "connecting" forever. */
  allowWebSockets?: string[];
  /** Answers given without touching the network, before the write block. */
  routes?: { url: string; method?: string; status?: number; json?: unknown; body?: string; contentType?: string }[];
  /** Runs first in every page and frame: seed state, wrap fetch to mask data. */
  initScript?: string;
  localStorage?: Record<string, string>;
  /** The recording fails if any of these shows up on the page. */
  forbidText?: string[];
  /** Runs the steps without filming and returns a screenshot of how they end. */
  dryRun?: boolean;
  stepTimeoutMs?: number;
}

export interface RecordEvent {
  /** Seconds into the clip. */
  t: number;
  type: string;
  /** The element's box in CSS pixels, for a camera move in the editor. */
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  label?: string;
}

export interface RecordResult {
  path: string;
  /** Absent on a dry run. The file is in `media/`; adding it to the timeline is the caller's. */
  asset?: Asset;
  dryRun?: boolean;
  width?: number;
  height?: number;
  durationSecs?: number;
  capturedFrames?: number;
  capturedFps?: number;
  events: RecordEvent[];
  blocked: string[];
  warnings: string[];
}

export const record = (workspace: string, slug: string, request: RecordRequest, jobId?: string) =>
  invoke<RecordResult>("video_record", { workspace, slug, request, jobId: jobId ?? null });

export type MusicMood = "confident" | "uplifting" | "calm" | "tense" | "playful" | "ambient";

export interface MusicRequest {
  mood: MusicMood;
  durationSecs: number;
  /** The mood's own tempo by default. */
  bpm?: number;
  /** Seconds of the video's cuts: the tempo bends up to 3 % so they land on a beat. */
  cuts?: number[];
  /** Same seed, same piece. */
  seed?: number;
  /** Seconds of speech, for `ducking`. */
  voiceRanges?: [number, number][];
  /** The volume under a voice, default 0.25. */
  duckTo?: number;
  targetLufs?: number;
  name?: string;
}

export interface MusicResult {
  path: string;
  /** The file is in `media/`; adding it to the timeline is the caller's. */
  asset: Asset;
  mood: MusicMood;
  seed: number;
  bpm: number;
  durationSecs: number;
  sections: { name: string; startSecs: number; endSecs: number; energy: number }[];
  /** Bar lines: the clean places to cut or join the music. */
  barTimes: number[];
  finalChordSecs: number;
  /** Where each requested cut landed; `offsetSecs` isn't 0 when bending the tempo would be heard. */
  markers: { requested: number; t: number; offsetSecs: number; kind: "accent" | "cut" }[];
  /** Volume keyframes in seconds from the start of the music, to convert to clip frames. */
  ducking: { t: number; value: number }[];
  stats: {
    lufs: number;
    peakDb: number;
    rmsDb: number;
    crestDb: number;
    clippedSamples: number;
    dcOffset: number;
    stereoCorrelation: number;
    energyShare: { lowPct: number; midPct: number; highPct: number };
  };
  /** Measured problems. An empty list doesn't mean it sounds good: a person has to listen. */
  warnings: string[];
  elapsedMs: number;
}

export const music = (workspace: string, slug: string, request: MusicRequest, jobId?: string) =>
  invoke<MusicResult>("video_music", { workspace, slug, request, jobId: jobId ?? null });

/** Stops a task started with this `jobId`; its call rejects with "Cancelled.". */
export const cancelTool = (jobId: string) => invoke<void>("video_tool_cancel", { jobId });

export const onToolProgress = (cb: (p: ToolProgress) => void): Promise<UnlistenFn> =>
  listen<ToolProgress>("video-tool-progress", (e) => cb(e.payload));

/** Starts a render and resolves with its id at once; follow it with `onRenderProgress`. */
export const render = (workspace: string, slug: string, opts: RenderOptions) =>
  invoke<string>("video_render", { workspace, slug, opts });

export const renderCancel = (renderId: string) => invoke<void>("video_render_cancel", { renderId });

/** Renders one frame to PNG: into the cache (and the project's thumbnail), or into
 *  `out/<outputName>.png` when a name is given. Resolves with the absolute path. */
export const still = (workspace: string, slug: string, compositionId: string, frame: number, outputName?: string) =>
  invoke<string>("video_still", { workspace, slug, compositionId, frame, outputName: outputName ?? null });

/** Moves a project under `videos/` to the OS trash (an adopted Remotion project is only removed
 *  from the list; its folder stays). Stops its player and clears its cache. */
export const deleteProject = (workspace: string, slug: string) =>
  invoke<void>("video_delete_project", { workspace, slug });

/** Sets the display name; the folder (and so `slug`) follows it when that slug is free. Use the
 *  returned info's `slug` from then on. */
export const renameProject = (workspace: string, slug: string, name: string) =>
  invoke<VideoProjectInfo>("video_rename_project", { workspace, slug, name });

/** Copies a light project (not its renders) under a new slug. Pass the localized name, e.g.
 *  "Intro (copia)"; without it the backend uses "<name> (copy)". */
export const duplicateProject = (workspace: string, slug: string, name?: string) =>
  invoke<VideoProjectInfo>("video_duplicate_project", { workspace, slug, name: name ?? null });

/** Shows the project's folder in the OS file manager. */
export const revealProject = (workspace: string, slug: string) =>
  invoke<void>("video_reveal_project", { workspace, slug });

/** Turns a "legacy" project into the light layout (data kept, its node_modules and engine copy
 *  removed; the old code is backed up in the app's cache). Resolves with the updated info. */
export const convertToLight = (workspace: string, slug: string) =>
  invoke<VideoProjectInfo>("video_convert_to_light", { workspace, slug });

/** Copies a Nyxs project plus the engine into `dest` (an empty or new folder) so it runs
 *  outside Nyxs with `npm install && npx remotion studio`. Resolves with `dest`. */
export const exportStandalone = (workspace: string, slug: string, dest: string) =>
  invoke<string>("video_export_standalone", { workspace, slug, dest });

/** Shows the file in the OS file manager. */
export const openOutput = (path: string) => invoke<void>("video_open_output", { path });

const STAGE_CHUNK = 8 * 1024 * 1024;

/** Saves a file dropped from the OS (which has no path in the WebView) in the video cache and
 *  resolves with the copy's path, ready for `importMedia` / `createFromMedia`. */
export async function stageFile(workspace: string, file: File): Promise<string> {
  const headers = { "x-workspace": encodeURIComponent(workspace), "x-name": encodeURIComponent(file.name) };
  let path = "";
  // In pieces: a video whole in memory, and again on its way to the backend, froze the window.
  for (let at = 0; at === 0 || at < file.size; at += STAGE_CHUNK) {
    const piece = new Uint8Array(await file.slice(at, at + STAGE_CHUNK).arrayBuffer());
    path = await invoke<string>("video_stage_file", piece, { headers: path ? { ...headers, "x-append": encodeURIComponent(path) } : headers });
  }
  return path;
}

/** The small version of a heavy video that the player plays (src-tauri/src/video/light_copy.rs). */
export interface LightCopy {
  workspace: string;
  slug: string;
  assetId: string;
  state: "notNeeded" | "waiting" | "making" | "ready" | "failed";
  /** 0 to 1 while it is made. */
  progress: number;
  /** Its address on the project's player server, once ready. */
  url?: string;
  /** Its file, once ready. */
  path?: string;
}

/** What is known of these assets' light copies; the ones that are needed are made in the background. */
export const lightCopies = (workspace: string, slug: string, assetIds: string[]) =>
  invoke<LightCopy[]>("video_light_copies", { workspace, slug, assetIds });

export const onLightCopy = (cb: (c: LightCopy) => void): Promise<UnlistenFn> => listen<LightCopy>("video-light-copy", (e) => cb(e.payload));

export const onRuntimeProgress = (cb: (p: RuntimeProgress) => void): Promise<UnlistenFn> =>
  listen<RuntimeProgress>("video-runtime-progress", (e) => cb(e.payload));

/** `npm install` output of an adopted Remotion project (`install()`). */
export const onInstallProgress = (cb: (p: InstallProgress) => void): Promise<UnlistenFn> =>
  listen<InstallProgress>("video-install-progress", (e) => cb(e.payload));

export interface ThumbnailReady {
  slug: string;
  /** Absolute path of the new thumbnail (in the app's cache), for `convertFileSrc`. */
  path: string;
}

/** A project's automatic thumbnail was (re)rendered after `listProjects` found it stale. */
export const onThumbnailReady = (cb: (p: ThumbnailReady) => void): Promise<UnlistenFn> =>
  listen<ThumbnailReady>("video-thumbnail-ready", (e) => cb(e.payload));

export const onRenderProgress = (cb: (p: RenderProgress) => void): Promise<UnlistenFn> =>
  listen<RenderProgress>("video-render-progress", (e) => cb(e.payload));

/** A recording of the user's (recording.rs): their voice, the screen or the camera. */
export interface RecordingInfo {
  kind: "voice" | "screen" | "camera";
  /** `pcm` for a voice: one channel of 16-bit samples. */
  format: "pcm" | "mp4" | "webm";
  /** Samples per second of a voice. */
  rate: number;
  started: number;
  /** Where a voice goes, and the samples from before that frame was on screen. */
  compositionId: string | null;
  frame: number;
  skip: number;
}

/** One that was never finished, since the app closed. */
export interface RecordingLeft {
  id: string;
  kind: RecordingInfo["kind"];
  started: number;
  secs: number;
}

export const recordStart = (workspace: string, slug: string, info: RecordingInfo) => invoke<string>("video_record_start", { workspace, slug, info });

/** Adds a piece, and answers how the disk is: `full` means to stop now. */
export const recordWrite = (workspace: string, slug: string, id: string, bytes: Uint8Array) =>
  invoke<"fine" | "low" | "full">("video_record_write", bytes, { headers: { "x-workspace": encodeURIComponent(workspace), "x-slug": encodeURIComponent(slug), "x-id": id } });

export const recordNote = (workspace: string, slug: string, id: string, frame: number, skip: number) => invoke<void>("video_record_note", { workspace, slug, id, frame, skip });

/** Makes it a file of the project. Adding its asset to the timeline is the caller's. */
export const recordFinish = (workspace: string, slug: string, id: string) => invoke<{ asset: Asset; info: RecordingInfo }>("video_record_finish", { workspace, slug, id });

export const recordDiscard = (workspace: string, slug: string, id: string) => invoke<void>("video_record_discard", { workspace, slug, id });

export const recordingsLeft = (workspace: string, slug: string, live: string | null) => invoke<RecordingLeft[]>("video_recordings_left", { workspace, slug, live });
