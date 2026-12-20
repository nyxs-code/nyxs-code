// What the user records in the editor: their voice over the playing video, the screen or the camera. One
// recording at a time, kept outside the panel that shows it: it goes on when another tab is looked at, and
// its red dot with it (`RecordHost`). Every piece goes to the disk as it comes (recording.rs).
//
// The user starts it, always: the agent only opens the panel. And a microphone or a camera is only open
// while something on screen says so.

import { useSyncExternalStore } from "react";
import { chosenDeviceId } from "@/lib/audioDevices";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { logFrontendWarning } from "@/lib/logs";
import { CameraError, deviceAllowed, MicError, micInUse, onMicWanted, openCamera, openMic, type CameraProblem, type MicProblem } from "@/lib/micAccess";
import { isWindows } from "@/lib/plugins/paths";
import { canRecordVideo, captureVideo, captureVoice, pcm16, type Loud, type VideoCapture, type VoiceCapture } from "./recordCapture";
import { dueFrame, mediaBehind, micStart, videoStart, voicePlace, type SeenFrame } from "./recordClock";
import { placeVoice, recordName, withAsset } from "./recordPlace";
import { flushSave, getPlayhead, getTimelineState, timelineActions } from "./timelineStore";
import { getComposition } from "./timelineOps";
import { validateTimeline, type Asset, type Timeline } from "./timelineSchema";
import { currentLiveTarget, editorShellFor, playerOf, type LivePlayer } from "./videoControl";
import { readTimeline, recordDiscard, recordFinish, recordNote, recordStart, recordWrite, writeTimeline, type RecordingInfo } from "./videoApi";

export type RecordKind = RecordingInfo["kind"];

/** Why it didn't start: the device, something else using the microphone, no room on the disk… */
export type RecordProblem = { why: MicProblem | CameraProblem | "busy" | "disk-full" } | { why: "failed"; error: string };

/** What the user should know of a recording that ended by itself or is about to. */
export type RecordNotice = "low" | "full" | "device-gone" | "mic-wanted";

export interface RecordOptions {
  /** Voice: the video makes no sound meanwhile. */
  silence: boolean;
  countdown: boolean;
  /** Screen and camera: with the microphone too. */
  mic: boolean;
  /** Screen: with what the computer plays. */
  system: boolean;
}

export interface RecorderState {
  phase: "idle" | "opening" | "counting" | "recording" | "saving";
  kind: RecordKind;
  project: { workspace: string; slug: string } | null;
  compositionId: string | null;
  /** Where a voice goes on the timeline. */
  frame: number;
  /** Seconds left before it starts. */
  count: number;
  /** When it started, in ms since 1970. */
  since: number;
  problem: RecordProblem | null;
  notice: RecordNotice | null;
  /** The voice's clip that has just been placed. */
  placed: string | null;
  /** The screen or camera recording that has just been saved. */
  saved: { asset: Asset; workspace: string; slug: string } | null;
  /** One the user threw away, still on the disk until the next one or until the panel closes. */
  thrown: { id: string; kind: RecordKind; workspace: string; slug: string } | null;
  /** The camera, to see oneself. */
  picture: MediaStream | null;
}

const IDLE: RecorderState = {
  phase: "idle", kind: "voice", project: null, compositionId: null, frame: 0, count: 0, since: 0,
  problem: null, notice: null, placed: null, saved: null, thrown: null, picture: null,
};

const COUNT_FROM = 3;
/** The frames that say when the video started: a second and a half of it. */
const SEEN_MS = 1500;
/** The picture this far from where it should be is put back there: the voice doesn't wait for it. */
const ADRIFT_SECS = 0.25;
/** A player that stops for less than this is only jumping. */
const PAUSED_MS = 400;
const SETTLE_MS = 200;
/** Less than this isn't a recording. */
const SHORTEST_MS = 300;
/** Peaks kept for each second, to draw the voice as it comes. */
export const PEAKS_PER_SEC = 20;

let state: RecorderState = IDLE;
const listeners = new Set<() => void>();
const set = (patch: Partial<RecorderState>) => {
  state = { ...state, ...patch };
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const getRecorder = (): RecorderState => state;
export const useRecorder = (): RecorderState => useSyncExternalStore(subscribe, getRecorder, getRecorder);

/** Whether something is being recorded, or is about to be. */
export const isRecording = (s: RecorderState = state): boolean => s.phase !== "idle";

// How loud it is, apart from the state: it changes many times a second.

let level = 0;
let peaks: number[] = [];
let peakSecs = 0;
const levelListeners = new Set<() => void>();

function loud({ peak, secs }: Loud): void {
  // Falls slowly, so a word can be seen.
  level = Math.max(peak, level * 0.8);
  if (state.phase === "recording") {
    peakSecs += secs;
    const n = Math.floor(peakSecs * PEAKS_PER_SEC);
    if (peaks.length) peaks[peaks.length - 1] = Math.max(peaks[peaks.length - 1], peak);
    while (peaks.length < n) peaks.push(peak);
  }
  for (const l of [...levelListeners]) l();
}

export const micLevel = (): number => level;
export const voicePeaks = (): readonly number[] => peaks;
export function subscribeLevel(l: () => void): () => void {
  levelListeners.add(l);
  return () => void levelListeners.delete(l);
}

/** Whether this system can do each kind. Only Windows lets the app record the screen. */
export function canRecord(kind: RecordKind): boolean {
  const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  if (!media?.getUserMedia || typeof AudioWorkletNode === "undefined") return false;
  if (kind === "voice") return true;
  return canRecordVideo() && (kind === "camera" || (isWindows() && typeof media.getDisplayMedia === "function"));
}

// The pieces on their way to the disk, in order.

interface Take {
  id: string;
  workspace: string;
  slug: string;
  compositionId: string | null;
  kind: RecordKind;
  /** It has the microphone open. */
  mic: boolean;
  writes: Promise<void>;
  failed: string | null;
  voice: VoiceCapture | null;
  video: VideoCapture | null;
  flush: () => void;
  // A voice and the video it is said over.
  player: { live: LivePlayer; before: { loop: boolean; rate: number; muted: boolean } } | null;
  fps: number;
  frames: number;
  seen: SeenFrame[];
  played: boolean;
  /** When it started, for a voice without a video playing. */
  since: number;
  /** When the first frame was on screen, once it is known. */
  videoAt: number | null;
  noted: { frame: number; skip: number } | null;
  fixedAt: number;
  pausedAt: ReturnType<typeof setTimeout> | null;
  ending: Promise<void> | null;
}

let take: Take | null = null;
/** Goes up with each start and each cancel, so a start that waited for the user knows it's late. */
let attempt = 0;

function send(t: Take, piece: Uint8Array | Blob): void {
  t.writes = t.writes.then(async () => {
    if (t.failed) return;
    try {
      const space = await recordWrite(t.workspace, t.slug, t.id, piece instanceof Blob ? new Uint8Array(await piece.arrayBuffer()) : piece);
      if (space === "low" && state.notice !== "low" && take === t) set({ notice: "low" });
      if (space === "full" && !t.ending) void stopRecording("full");
    } catch (e) {
      t.failed = e instanceof Error ? e.message : String(e);
      // What is on the disk is kept.
      if (!t.ending) void stopRecording();
    }
  });
}

/** Sends a voice's samples a second at a time. */
function voiceWriter(t: Take): (s: Float32Array) => void {
  let waiting: Int16Array<ArrayBuffer>[] = [];
  let count = 0;
  t.flush = () => {
    if (!count) return;
    const all = new Int16Array(count);
    let at = 0;
    for (const w of waiting) {
      all.set(w, at);
      at += w.length;
    }
    waiting = [];
    count = 0;
    send(t, new Uint8Array(all.buffer));
  };
  return (s) => {
    waiting.push(pcm16(s));
    count += s.length;
    if (t.voice && count >= t.voice.rate) t.flush();
  };
}

// The player, while a voice is recorded over it.

function livePlayer(): LivePlayer | null {
  try {
    const p = playerOf(currentLiveTarget());
    return p.state().startError ? null : p;
  } catch {
    return null;
  }
}

async function playerReady(p: LivePlayer, mine: number): Promise<boolean> {
  for (let i = 0; i < 200 && mine === attempt; i++) {
    const s = p.state();
    if (s.ready) return true;
    // It isn't coming: the voice is recorded without seeing the video.
    if (s.startError || s.timedOut) return false;
    await wait(100);
  }
  return false;
}

/** Every frame the player draws passes here (usePlayer.ts). */
export function notePlayerFrame(frame: number, playing: boolean, at: number, behind: number | null = 0): void {
  const t = take;
  if (!t?.player || t.kind !== "voice" || state.phase !== "recording" || t.ending) return;
  const since = state.since;
  // Until it starts, it is still getting there.
  if (playing) t.played = true;
  if (!playing && !t.played) return;
  if (!playing) {
    // The video's end: the voice may go on.
    const due = t.videoAt === null ? frame : dueFrame(t.videoAt, state.frame, t.fps, at);
    if (t.pausedAt || due >= t.frames - t.fps * 0.5) return;
    t.pausedAt = setTimeout(() => {
      t.pausedAt = null;
      // Paused out of sight, it goes on when the editor comes back (`resumePlayer`).
      const shown = editorShellFor(t.workspace, t.slug)?.visible() ?? false;
      if (take === t && shown && !t.player!.live.state().playing) void stopRecording();
    }, PAUSED_MS);
    return;
  }
  if (t.pausedAt) {
    clearTimeout(t.pausedAt);
    t.pausedAt = null;
  }
  if (t.videoAt === null) {
    if (behind !== null) t.seen.push({ frame, at, behind });
    const found = at - since >= SEEN_MS ? videoStart(t.seen, state.frame, t.fps) : null;
    if (found === null) return;
    t.videoAt = found;
    void noteVoice(t, state.frame);
  }
  const due = dueFrame(t.videoAt, state.frame, t.fps, at);
  if (Math.abs(due - frame) > ADRIFT_SECS * t.fps && due < t.frames - 1 && at - t.fixedAt > 1500) {
    t.fixedAt = at;
    t.player.live.actions().seek(Math.round(due));
  }
}

/** The editor is on screen again: the video goes on where the voice is. */
export function resumePlayer(): void {
  const t = take;
  if (!t?.player || state.phase !== "recording" || t.ending || t.videoAt === null) return;
  const due = Math.round(dueFrame(t.videoAt, state.frame, t.fps, Date.now()));
  if (due >= t.frames - 1) return;
  t.player.live.actions().seek(due);
  t.player.live.actions().play();
}

/** Leaves on the disk where the voice goes, so it can also be taken back after a crash. */
async function noteVoice(t: Take, from: number): Promise<void> {
  const mic = t.voice && micStart(t.voice.clock, t.voice.rate, t.voice.latency);
  if (mic === null) return;
  const { frame, skip } = voicePlace(mic, (t.videoAt ?? t.since) + mediaBehind(t.seen), from, t.voice!.rate, t.fps);
  if (t.noted?.frame === frame && t.noted.skip === skip) return;
  t.noted = { frame, skip };
  await recordNote(t.workspace, t.slug, t.id, frame, skip).catch((e: unknown) => logFrontendWarning(`[video] recording note: ${String(e)}`));
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function problemOf(e: unknown): RecordProblem {
  if (e instanceof MicError || e instanceof CameraError) return { why: e.reason };
  const text = e instanceof Error ? e.message : String(e);
  return text.includes("DISK_FULL") ? { why: "disk-full" } : { why: "failed", error: text };
}

/** For a voice over a quiet video nothing has to be taken out of it; over one that sounds, the speakers are. */
const MIC_AS_IT_IS = { noiseSuppression: false, autoGainControl: false };

async function count(mine: number): Promise<boolean> {
  for (let n = COUNT_FROM; n > 0; n--) {
    set({ phase: "counting", count: n });
    await wait(1000);
    if (mine !== attempt) return false;
  }
  return true;
}

/** Starts recording. Only from a press of the user's. */
export async function startRecording(kind: RecordKind, opts: RecordOptions): Promise<void> {
  const { project, compositionId, timeline, viewing } = getTimelineState();
  const comp = timeline && compositionId ? getComposition(timeline, compositionId) : undefined;
  if (state.phase !== "idle" || !project || !comp || viewing || !canRecord(kind)) return;
  const mine = ++attempt;
  const { workspace, slug } = project;
  closeMeter();
  forgetThrown();
  level = 0;
  peaks = [];
  peakSecs = 0;
  set({ ...IDLE, phase: "opening", kind, project: { workspace, slug }, compositionId: comp.id, frame: getPlayhead() });
  const streams: MediaStream[] = [];
  const free = () => {
    for (const s of streams) for (const track of s.getTracks()) track.stop();
  };
  const t: Take = {
    id: "", workspace, slug, compositionId: comp.id, kind, mic: kind === "voice" || opts.mic, writes: Promise.resolve(), failed: null, voice: null, video: null, flush: () => {},
    player: null, fps: comp.fps, frames: comp.durationInFrames, seen: [], played: false, since: 0, videoAt: null, noted: null, fixedAt: 0, pausedAt: null, ending: null,
  };
  try {
    if (t.mic && micInUse()) {
      set({ ...IDLE, kind, problem: { why: "busy" } });
      return;
    }
    if (kind === "screen") {
      // First of all, while the press still counts for the browser.
      const options = { video: { frameRate: { ideal: 30, max: 30 } }, audio: opts.system, systemAudio: opts.system ? "include" : "exclude" };
      const screen = await navigator.mediaDevices.getDisplayMedia(options as DisplayMediaStreamOptions).catch((e: unknown) => {
        // Closed without choosing anything: the user changed their mind.
        if ((e as { name?: string } | null)?.name === "NotAllowedError") return null;
        throw e;
      });
      if (!screen) {
        if (mine === attempt) set({ ...IDLE, kind });
        return;
      }
      streams.push(screen);
    }
    if (kind === "camera") {
      const cam = await openCamera(undefined, { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } });
      streams.push(cam);
      if (mine === attempt) set({ picture: cam });
    }
    if (t.mic) streams.push(await openMic(await chosenDeviceId("audioinput"), { ...MIC_AS_IT_IS, echoCancellation: kind === "voice" ? !opts.silence : opts.system && kind === "screen" }, { yields: true }));
    if (mine !== attempt) return free();
    const now = Date.now();
    let format: RecordingInfo["format"] = "pcm";
    let rate = 0;
    if (kind === "voice") {
      const write = voiceWriter(t);
      // Nothing is kept until the disk is ready for it, some ms from now.
      t.voice = await captureVoice(streams[0], (s) => write(s), loud);
      if (mine !== attempt) return void t.voice.stop();
      rate = t.voice.rate;
    } else {
      t.video = captureVideo(streams[0], t.mic ? streams[streams.length - 1] : null, loud);
      format = t.video.format;
    }
    const ready = recordStart(workspace, slug, { kind, format, rate, started: now, compositionId: comp.id, frame: state.frame, skip: 0 });
    t.writes = ready.then((id) => void (t.id = id), (e: unknown) => void (t.failed = String(e)));
    take = t;
    await ready;
    if (mine !== attempt) return;
    for (const s of streams) for (const track of s.getAudioTracks()) track.addEventListener("ended", () => take === t && !t.ending && void stopRecording("device-gone"));

    const live = kind === "voice" && state.frame < comp.durationInFrames - 1 ? livePlayer() : null;
    if (live) {
      const { loop, rate: speed, muted } = live.state();
      t.player = { live, before: { loop, rate: speed, muted } };
      const a = live.actions();
      a.pause();
      a.setRate(1);
      a.setLoop(false);
      if (opts.silence) a.setMuted(true);
      a.seek(state.frame);
      if (!(await playerReady(live, mine)) && mine === attempt) restorePlayer(t);
      // Time for the picture to be on that frame before it plays.
      else if (!opts.countdown) await wait(SETTLE_MS);
    }
    if (mine !== attempt || (opts.countdown && !(await count(mine)))) return;
    t.since = Date.now();
    set({ phase: "recording", count: 0, since: t.since });
    if (t.video) {
      t.video.start(
        (blob) => send(t, blob),
        (error) => {
          if (error) logFrontendWarning(`[video] the recording ended by itself: ${error}`);
          if (take === t && !t.ending) void stopRecording(error ? null : "device-gone");
        },
      );
    } else if (t.player) {
      t.player.live.actions().play();
    }
  } catch (e) {
    free();
    if (mine !== attempt) return;
    attempt++;
    if (take === t) take = null;
    restorePlayer(t);
    void t.voice?.stop();
    t.video?.free();
    if (t.id) void recordDiscard(workspace, slug, t.id).catch(() => undefined);
    set({ ...IDLE, kind, problem: problemOf(e) });
  }
}

function restorePlayer(t: Take): void {
  if (!t.player) return;
  const { live, before } = t.player;
  t.player = null;
  if (t.pausedAt) clearTimeout(t.pausedAt);
  const a = live.actions();
  a.pause();
  a.setRate(before.rate);
  a.setLoop(before.loop);
  a.setMuted(before.muted);
}

/** Ends what is open and waits for every piece to be on the disk. */
async function close(t: Take): Promise<void> {
  restorePlayer(t);
  if (t.voice) {
    await t.voice.stop();
    t.flush();
  }
  await t.video?.stop();
  await t.writes;
}

/** Stops and saves. Before it really started, it only cancels. */
export function stopRecording(notice: RecordNotice | null = null): Promise<void> {
  if (state.phase === "opening" || state.phase === "counting") return cancelRecording();
  const t = take;
  if (!t) return Promise.resolve();
  // A press on Stop right after Record: there is nothing in it.
  if (!t.ending && !t.failed && Date.now() - state.since < SHORTEST_MS) return cancelRecording();
  return (t.ending ??= finish(t, notice));
}

async function finish(t: Take, notice: RecordNotice | null): Promise<void> {
  const { frame } = state;
  const live = t.player?.live;
  set({ phase: "saving", picture: null });
  if (t.videoAt === null) t.videoAt = videoStart(t.seen, frame, t.fps);
  let end: Partial<RecorderState> = {};
  try {
    await close(t);
    if (t.kind === "voice") await noteVoice(t, frame);
    const { asset, clipId } = await save(t.workspace, t.slug, t.id);
    end = t.kind === "voice" ? { placed: clipId } : { saved: { asset, workspace: t.workspace, slug: t.slug } };
    // What came before the disk failed is saved; the rest isn't.
    if (t.failed) end.problem = problemOf(t.failed);
    // Back to where it starts, to hear it; a frame still on its way would take the playhead forward again.
    for (let i = 0; i < 20 && live?.state().playing; i++) await wait(50);
    if (t.kind === "voice" && isOpen(t.workspace, t.slug)) timelineActions.setPlayhead(frame);
  } catch (e) {
    end = { problem: problemOf(t.failed ?? e) };
  }
  if (take === t) take = null;
  attempt++;
  set({ ...IDLE, kind: t.kind, notice, ...end });
}

const isOpen = (workspace: string, slug: string): boolean => {
  const p = getTimelineState().project;
  return !!p && p.workspace === workspace && p.slug === slug && getTimelineState().status === "ready";
};

/** Makes a recording a file of the project and puts it where it goes, as one step to undo: a voice on the
 *  timeline, the screen and the camera with the rest of the media. Also with the project already closed. */
async function save(workspace: string, slug: string, id: string): Promise<{ asset: Asset; clipId: string | null }> {
  const { asset: file, info } = await recordFinish(workspace, slug, id);
  const t = getTranslations(getLanguage()).videoRecord;
  const base = t[info.kind];
  let asset = file;
  let clipId: string | null = null;
  const put = (tl: Timeline, compId: string): Timeline => {
    asset = { ...file, name: recordName(tl, base) };
    if (info.kind !== "voice") return withAsset(tl, asset);
    const placed = placeVoice(tl, info.compositionId ?? compId, asset, info.frame, t.voice);
    clipId = placed.clipId;
    return placed.timeline;
  };
  if (isOpen(workspace, slug)) {
    timelineActions.apply(put);
    if (clipId) timelineActions.select([clipId]);
    return { asset, clipId };
  }
  // The editor may be closing it right now: its last edits go first.
  await flushSave();
  const read = validateTimeline(JSON.parse(await readTimeline(workspace, slug)));
  if (!read.ok) throw new Error(read.errors[0]);
  await writeTimeline(workspace, slug, JSON.stringify(put(read.timeline, read.timeline.compositions[0].id), null, 2));
  return { asset, clipId: null };
}

/** Stops without keeping it in the project. What was recorded can be taken back until the next one. */
export async function cancelRecording(): Promise<void> {
  const started = state.phase === "recording" && Date.now() - state.since >= SHORTEST_MS;
  const t = take;
  attempt++;
  take = null;
  state.picture?.getTracks().forEach((track) => track.stop());
  const { frame } = state;
  set({ ...IDLE, kind: state.kind });
  if (!t || t.ending) return;
  t.ending = close(t);
  await t.ending;
  if (!t.id) return;
  if (!started) return void recordDiscard(t.workspace, t.slug, t.id).catch(() => undefined);
  if (t.kind === "voice") {
    t.videoAt ??= videoStart(t.seen, frame, t.fps);
    await noteVoice(t, frame);
  }
  if (state.phase === "idle") set({ thrown: { id: t.id, kind: t.kind, workspace: t.workspace, slug: t.slug } });
  else void recordDiscard(t.workspace, t.slug, t.id).catch(() => undefined);
}

/** Takes back one that was thrown away or left unfinished. */
export async function recoverRecording(workspace: string, slug: string, id: string, kind: RecordKind): Promise<void> {
  if (state.phase !== "idle") return;
  set({ ...IDLE, kind, phase: "saving", project: { workspace, slug } });
  let end: Partial<RecorderState> = {};
  try {
    const { asset, clipId } = await save(workspace, slug, id);
    end = kind === "voice" ? { placed: clipId } : { saved: { asset, workspace, slug } };
  } catch (e) {
    end = { problem: problemOf(e) };
  }
  set({ ...IDLE, kind, ...end });
}

function forgetThrown(): void {
  const thrown = state.thrown;
  if (!thrown) return;
  set({ thrown: null });
  void recordDiscard(thrown.workspace, thrown.slug, thrown.id).catch(() => undefined);
}

/** The id being recorded or thrown away, which isn't one left by a crash. */
export const liveRecording = (): string | null => take?.id || state.thrown?.id || null;

// The level before recording: only once the user allowed the microphone, and while the panel is there to see.

let meter: { stop(): void } | null = null;

export async function openMeter(): Promise<void> {
  if (meter || state.phase !== "idle" || micInUse() || !canRecord("voice") || !(await deviceAllowed("microphone"))) return;
  let over = false;
  let capture: VoiceCapture | null = null;
  const mine = { stop: () => { over = true; void capture?.stop(); } };
  if (meter || state.phase !== "idle") return;
  meter = mine;
  try {
    const stream = await openMic(await chosenDeviceId("audioinput"), { ...MIC_AS_IT_IS, echoCancellation: false }, { yields: true });
    if (over) return stream.getTracks().forEach((track) => track.stop());
    capture = await captureVoice(stream, null, loud);
    if (over) await capture.stop();
  } catch {
    // Without a level; pressing Record says what is wrong.
    if (meter === mine) meter = null;
  }
}

export function closeMeter(): void {
  meter?.stop();
  meter = null;
  if (state.phase !== "idle") return;
  level = 0;
  for (const l of [...levelListeners]) l();
}

/** The panel went away: nothing stays open, and what was thrown away goes for good. */
export function leavePanel(): void {
  closeMeter();
  if (state.phase === "idle") {
    forgetThrown();
    if (state.problem || state.saved || state.notice) set({ problem: null, saved: null, notice: null });
  }
}

export const dismissRecord = (): void => set({ problem: null, saved: null, notice: null });

// Dictation or a voice call is about to open the microphone: it's theirs, and what was said is saved.
onMicWanted(() => {
  closeMeter();
  if (!take?.mic || take.ending) return;
  if (state.phase === "recording") void stopRecording("mic-wanted");
  else void cancelRecording();
});

export function resetRecorderForTests(): void {
  attempt++;
  take = null;
  meter = null;
  level = 0;
  peaks = [];
  peakSecs = 0;
  state = IDLE;
  for (const l of [...listeners]) l();
}
