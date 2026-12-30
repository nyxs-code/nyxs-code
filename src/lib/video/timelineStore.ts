/**
 * The video editor's state: the open project's timeline document, selection, playhead, zoom and
 * in/out range, with undo/redo and saving to timeline.json.
 *
 * A module-level store (one Video editor is on screen at a time) read through
 * `useSyncExternalStore`. The playhead lives in its own tiny store so that playback, which moves
 * it every animation frame, only re-renders what draws the playhead, never the clips.
 *
 * Every edit goes through an op from `timelineOps.ts`. Saves are debounced (300 ms). When
 * timeline.json changes on disk and differs from what we wrote (the agent edited it), the new
 * document is loaded as an undoable step and the selection is kept where its ids still exist.
 *
 * Undo survives closing the app: each save takes its steps along (`historySteps.ts`). Opening a project
 * shows it at once and reads them behind; saves wait for that, or the journal would start over.
 *
 * While an old version is looked at (`viewVersion`), the interface's hooks read that one, and
 * `getTimelineState` and every edit go on with the project's own document: nothing can be written to
 * a version, nor lost because one was on screen.
 */
import { useMemo, useSyncExternalStore } from "react";
import { invoke } from "@/lib/ipc";
import { changeMayTouch, subscribeFsChange, type FsChange } from "@/lib/fsWatch";
import type { Asset, Clip, Composition, Timeline, TrackKind, Transition } from "./timelineSchema";
import { validateTimeline } from "./timelineSchema";
import { upToDate } from "./oldDocuments";
import * as ops from "./timelineOps";
import { BY_EDITOR, NO_REPLIES, StepHistory, type Replies, type StepFiles, type StepsDelta, type StepsNow, type StepsWritten, type StoredHistory } from "./historySteps";
import { DEFAULT_TRACK_VIEW, clampTrackHeight, sanitizeTrackView, type TrackSize } from "./trackHeights";
import { appendSteps, openSteps, saveVersion, versionFiles, writeWithSteps } from "./videoHistory";

export interface TimelineSelection {
  clipIds: string[];
  trackId: string | null;
  markerId: string | null;
}

export interface TimelineEditorState {
  project: { workspace: string; slug: string } | null;
  status: "idle" | "loading" | "ready" | "error";
  /** Why the project could not be loaded. */
  error: string | null;
  /** timeline.json was changed outside the editor into something invalid; we keep ours. */
  externalError: string | null;
  saveError: string | null;
  /** False from an edit until it is on disk. */
  saved: boolean;
  timeline: Timeline | null;
  compositionId: string | null;
  selection: TimelineSelection;
  /** Pixels per frame. */
  zoom: number;
  /** The zoom is the one that shows the whole composition. */
  zoomFitted: boolean;
  inPoint: number | null;
  outPoint: number | null;
  snapping: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** The agent's replies whose changes can be taken back or had again, as a whole. */
  replies: Replies;
  hasClipboard: boolean;
  /** The loaded file had unsorted or overlapping clips; they were fixed (and the fix saved). */
  repaired: boolean;
  /** S/M/L height of tracks not resized by hand. View state, saved per project. */
  trackSize: TrackSize;
  /** Heights set by hand, by track id. View state, saved per project. */
  trackHeights: Record<string, number>;
  /** The old version on screen instead of the document, which goes on behind. */
  viewing: { id: string; timeline: Timeline } | null;
  /** An undone or redone restoration that didn't put every scene back. */
  filesLeft: FilesLeft | null;
}

/** `skipped`: files of the scenes left as they are, since they changed after the restoration; empty when
 *  the version with them is gone. */
export interface FilesLeft {
  skipped: string[];
}

/** timeline.json's text and the backend's hash of it (`null`: an answer without one). */
export interface TimelineText {
  text: string;
  hash: string | null;
}

/** Reading and writing timeline.json and watching it; replaced in tests. */
export interface TimelineIo {
  read(workspace: string, slug: string): Promise<string>;
  /** The file, or `null` when its hash is one of `known`: the echo of our own save, or a version
   *  already looked at, costs the page no copy of the document. */
  readIfChanged?(workspace: string, slug: string, known: string[]): Promise<TimelineText | null>;
  /** Answers the hash of what it wrote, when the backend gives one. */
  write(workspace: string, slug: string, json: string): Promise<string | void>;
  watch(workspace: string, onChange: (change?: FsChange) => void): () => void;
  /** The project's history on disk; without it (tests), undo lasts as long as the project is open. */
  history?: {
    open(workspace: string, slug: string): Promise<StoredHistory | null | undefined>;
    write(workspace: string, slug: string, json: string, steps: StepsDelta | null): Promise<{ hash: string | null; steps: StepsWritten | null }>;
    append(workspace: string, slug: string, json: string, steps: StepsDelta): Promise<StepsWritten | null>;
    keepVersion(workspace: string, slug: string, reason: "auto" | "close" | "open"): Promise<unknown>;
    files(workspace: string, slug: string, to: string, expect: string): Promise<{ skipped: string[] }>;
  };
}

const defaultIo: TimelineIo = {
  read: (workspace, slug) => invoke<string>("video_read_timeline", { workspace, slug }),
  readIfChanged: async (workspace, slug, known) => {
    const r = await invoke<string | { text: string; hash: string } | null>("video_read_timeline", { workspace, slug, known });
    return typeof r === "string" ? { text: r, hash: null } : r;
  },
  write: (workspace, slug, json) => invoke<string | void>("video_write_timeline", { workspace, slug, json }),
  watch: (workspace, onChange) => subscribeFsChange(workspace, onChange),
  history: { open: openSteps, write: writeWithSteps, append: appendSteps, keepVersion: saveVersion, files: versionFiles },
};

let io: TimelineIo = defaultIo;

/** Test hook: swaps the file access. Pass nothing to restore the real one. */
export function setTimelineIo(next?: TimelineIo): void {
  io = next ?? defaultIo;
}

export const SAVE_DEBOUNCE_MS = 300;
export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 40;
/** A version is kept by itself this often, when something was saved since the last. */
export const VERSION_EVERY_MS = 10 * 60_000;
/** What a save waits for the history on disk, at most: the document matters more. */
const HISTORY_WAIT_MS = 3000;
/** Edits with the same coalesce key this close together are one undo step (typing a value). */
const COALESCE_MS = 1000;

const EMPTY_SELECTION: TimelineSelection = { clipIds: [], trackId: null, markerId: null };

const INITIAL: TimelineEditorState = {
  project: null,
  status: "idle",
  error: null,
  externalError: null,
  saveError: null,
  saved: true,
  timeline: null,
  compositionId: null,
  selection: EMPTY_SELECTION,
  zoom: 4,
  zoomFitted: false,
  inPoint: null,
  outPoint: null,
  snapping: true,
  canUndo: false,
  canRedo: false,
  replies: NO_REPLIES,
  hasClipboard: false,
  repaired: false,
  ...DEFAULT_TRACK_VIEW,
  viewing: null,
  filesLeft: null,
};

let state: TimelineEditorState = INITIAL;
/** What the interface draws: `state`, or the old version being looked at. */
let shown: TimelineEditorState = INITIAL;
const listeners = new Set<() => void>();

let history = new StepHistory();
/** Settles once the steps on disk are in `history`. */
let historyReady: Promise<void> = Promise.resolve();
/** And then once what there was on opening is a version. The first save waits, as it would change it. */
let openKept: Promise<void> = Promise.resolve();
/** They were read: what a save writes goes with its steps. */
let historyOnDisk = false;
let versionKeptAt = 0;
/** The scenes a restoration's undo or redo is putting back. */
let filesBack: Promise<void> = Promise.resolve();
let lastCoalesce: { key: string; at: number } | null = null;
let gesture: { base: Timeline } | null = null;
let pendingExternal: Timeline | null = null;
let clipboard: ops.TimelineClipboard | null = null;
/** A saved zoom was just restored: the timeline must not fit the composition over it. */
let zoomRestored = false;

type Project = NonNullable<TimelineEditorState["project"]>;

let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** Our recent writes: an fs-change that reads back one of these is our own echo. */
let recentWrites: string[] = [];
/** The backend's hashes of the versions of the file we wrote or already looked at, so it can
 *  answer "unchanged" without sending the document (`readIfChanged`). */
let knownHashes: string[] = [];
/** The save on its way to the backend: the next one waits for it (see `flushSave`). */
let saving: Promise<void> = Promise.resolve();
/** The newest save asked for, by project: one still waiting when a newer one comes is dropped. */
let latestSave: { target: string; seq: number } | null = null;
let saveSeq = 0;
let unwatch: (() => void) | null = null;
/** Bumped on open/close so late async results of a previous project are dropped. */
let generation = 0;

function emit(): void {
  for (const l of [...listeners]) l();
}

function setState(patch: Partial<TimelineEditorState>): void {
  state = { ...state, ...patch };
  shown = shownOf(state);
  emit();
}

function shownOf(s: TimelineEditorState): TimelineEditorState {
  if (!s.viewing) return s;
  const { timeline } = s.viewing;
  const compositionId = timeline.compositions.some((c) => c.id === s.compositionId) ? s.compositionId : timeline.compositions[0]?.id ?? null;
  return { ...s, timeline, compositionId, selection: EMPTY_SELECTION, inPoint: null, outPoint: null, canUndo: false, canRedo: false, replies: NO_REPLIES };
}

/** The project's document and the state around it, whatever is on screen. */
export function getTimelineState(): TimelineEditorState {
  return state;
}

/** What is on screen: `getTimelineState()`, or the old version being looked at. */
export function getShownState(): TimelineEditorState {
  return shown;
}

export function subscribeTimeline(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Reads a slice of the editor state. The selector must return a stored value or a primitive
 *  (not a new object each call), or the component re-renders forever. */
export function useTimelineStore<T>(selector: (s: TimelineEditorState) => T): T {
  return useSyncExternalStore(subscribeTimeline, () => selector(shown), () => selector(INITIAL));
}

export function useTimeline(): Timeline | null {
  return useTimelineStore((s) => s.timeline);
}

/** The composition being edited. */
export function useComposition(): Composition | null {
  const timeline = useTimelineStore((s) => s.timeline);
  const compId = useTimelineStore((s) => s.compositionId);
  return useMemo(() => (timeline && compId ? ops.getComposition(timeline, compId) ?? null : null), [timeline, compId]);
}

export function useSelection(): TimelineSelection {
  return useTimelineStore((s) => s.selection);
}

// Playhead: its own store, see the header comment.

/** "user": scrub, keys, clicks — the panel should seek the player. "player": the player reported
 *  its frame while playing — don't seek it back. */
export type PlayheadSource = "user" | "player";

let playhead = 0;
const playheadListeners = new Set<(frame: number, source: PlayheadSource) => void>();

export function getPlayhead(): number {
  return playhead;
}

export function setPlayhead(frame: number, source: PlayheadSource = "user"): void {
  const comp = currentComposition(shown);
  const max = comp ? Math.max(0, comp.durationInFrames - 1) : Number.MAX_SAFE_INTEGER;
  const next = Math.max(0, Math.min(max, Math.round(frame)));
  if (next === playhead) return;
  playhead = next;
  for (const l of [...playheadListeners]) l(next, source);
}

/** Calls `listener(frame, source)` on every playhead move. */
export function subscribePlayhead(listener: (frame: number, source: PlayheadSource) => void): () => void {
  playheadListeners.add(listener);
  return () => playheadListeners.delete(listener);
}

const subscribePlayheadPlain = (cb: () => void) => subscribePlayhead(() => cb());

export function usePlayhead(): number {
  return useSyncExternalStore(subscribePlayheadPlain, getPlayhead, () => 0);
}

// Document changes.

function currentComposition(of = state): Composition | null {
  const { timeline, compositionId } = of;
  return timeline && compositionId ? ops.getComposition(timeline, compositionId) ?? null : null;
}

function pruneSelection(timeline: Timeline, compositionId: string | null, sel: TimelineSelection): TimelineSelection {
  const comp = compositionId ? ops.getComposition(timeline, compositionId) : undefined;
  if (!comp) return EMPTY_SELECTION;
  const clipIds = sel.clipIds.filter((id) => !!ops.locateClip(comp, id));
  const trackId = sel.trackId && comp.tracks.some((t) => t.id === sel.trackId) ? sel.trackId : null;
  const markerId = sel.markerId && comp.markers.some((m) => m.id === sel.markerId) ? sel.markerId : null;
  if (clipIds.length === sel.clipIds.length && trackId === sel.trackId && markerId === sel.markerId) return sel;
  return { clipIds, trackId, markerId };
}

function historyFlags(): Pick<TimelineEditorState, "canUndo" | "canRedo" | "replies"> {
  return { canUndo: history.canUndo, canRedo: history.canRedo, replies: history.replies };
}

function setDocument(timeline: Timeline, extra: Partial<TimelineEditorState> = {}): void {
  const compositionId =
    state.compositionId && timeline.compositions.some((c) => c.id === state.compositionId)
      ? state.compositionId
      : timeline.compositions[0]?.id ?? null;
  const selection = pruneSelection(timeline, compositionId, extra.selection ?? state.selection);
  setState({ ...extra, timeline, compositionId, selection, ...historyFlags() });
}

/**
 * Makes `next` the document as one undo step. Edits passing the same `coalesce` key within a
 * second merge into one step (typing in a field). During a gesture the document follows `next`
 * without history; `endGesture` records the whole gesture as one step. `files`: the versions a
 * restoration went between, so its undo takes the scenes back too. `by`: the agent's reply it's from.
 */
export function commit(proposed: Timeline, opts: { coalesce?: string; sticky?: boolean; selection?: TimelineSelection; files?: StepFiles; by?: string } = {}): boolean {
  // Edits from outside timelineOps (panel, captions) can't leave a broken track behind.
  const next = ops.repairTimeline(proposed);
  const cur = state.timeline;
  if (!cur || next === cur) {
    if (opts.selection) setState({ selection: opts.selection });
    return false;
  }
  if (!gesture) {
    const now = Date.now();
    // `sticky` (the agent's batch) merges at any distance; anything in between ends the step, so
    // an undo in the middle of a batch never takes the user's own edit with it.
    const merge = !!opts.coalesce && lastCoalesce?.key === opts.coalesce && (!!opts.sticky || now - lastCoalesce.at < COALESCE_MS);
    if (!merge) history.push(cur, opts.files, opts.by);
    else history.extend();
    lastCoalesce = opts.coalesce ? { key: opts.coalesce, at: now } : null;
  }
  setDocument(next, opts.selection ? { selection: opts.selection } : {});
  scheduleSave();
  return true;
}

/** Runs an op against the current document and composition and commits its result. */
export function apply(fn: (tl: Timeline, compId: string) => Timeline, opts?: { coalesce?: string; sticky?: boolean; selection?: TimelineSelection; by?: string }): boolean {
  const { timeline, compositionId } = state;
  if (!timeline || !compositionId) return false;
  return commit(fn(timeline, compositionId), opts);
}

// Gestures (drags): the document is recomputed from the state at the start of the drag on every
// pointer move, and the whole drag is a single undo step.

export function beginGesture(): void {
  if (!state.timeline || gesture) return;
  gesture = { base: state.timeline };
}

export function updateGesture(fn: (base: Timeline, compId: string) => Timeline): void {
  if (!gesture || !state.compositionId) return;
  const next = ops.repairTimeline(fn(gesture.base, state.compositionId));
  if (next === state.timeline) return;
  setDocument(next);
  scheduleSave();
}

export function endGesture(): void {
  if (!gesture) return;
  const { base } = gesture;
  gesture = null;
  if (state.timeline && state.timeline !== base) {
    history.push(base);
    lastCoalesce = null;
    setState(historyFlags());
  }
  if (pendingExternal) {
    const ext = pendingExternal;
    pendingExternal = null;
    applyExternal(ext);
  }
}

export function cancelGesture(): void {
  if (!gesture) return;
  const { base } = gesture;
  gesture = null;
  if (state.timeline !== base) {
    setDocument(base);
    scheduleSave();
  }
}

export function isGestureActive(): boolean {
  return gesture !== null;
}

/** Puts undo steps made before the document reached this store, and that couldn't be written to disk,
 *  under the ones it already has. */
export function seedHistory(steps: StepHistory): void {
  history.addUnder(steps);
  setState(historyFlags());
}

/** Once the steps of earlier times can be undone too (they are read behind, after the document). */
export const historyLoaded = (): Promise<void> => historyReady;

/** Whether the document has edits timeline.json doesn't have yet. */
export function hasUnsavedEdits(): boolean {
  if (!state.project || !state.timeline) return false;
  return saveTimer !== null || recentWrites[recentWrites.length - 1] !== serializeTimeline(state.timeline);
}

export function undo(): void {
  step("undo");
}

export function redo(): void {
  step("redo");
}

/** Takes back everything a reply of an agent did, and what came after it (`replies` says how much), as one
 *  press of undo. False when there is nothing of it to undo. */
export function undoReply(by: string): boolean {
  return walk("undo", by);
}

/** The reply's changes again, with all that went when they were taken back. */
export function redoReply(by: string): boolean {
  return walk("redo", by);
}

/** What an agent's reply did and can be taken back or had again; undefined when there is nothing. */
export const useReplySteps = (by: string | null) => useTimelineStore((s) => (by ? s.replies.get(by) : undefined));

function walk(which: "undo" | "redo", by: string): boolean {
  if (gesture || !state.timeline) return false;
  const to = which === "undo" ? history.undoReply(state.timeline, by) : history.redoReply(state.timeline, by);
  lastCoalesce = null;
  if (!to) {
    setState(historyFlags());
    return false;
  }
  setDocument(to.doc, { filesLeft: null });
  scheduleSave();
  for (const f of to.files) putFilesBack(which === "undo" ? f.before : f.after, which === "undo" ? f.after : f.before);
  return true;
}

function step(which: "undo" | "redo"): void {
  if (gesture || !state.timeline) return;
  const to = which === "undo" ? history.undo(state.timeline) : history.redo(state.timeline);
  lastCoalesce = null;
  if (!to) {
    // Steps read from disk that turned out not to be this document's are dropped.
    if (state.canUndo !== history.canUndo || state.canRedo !== history.canRedo) setState(historyFlags());
    return;
  }
  setDocument(to.doc, { filesLeft: null });
  scheduleSave();
  if (to.files) putFilesBack(which === "undo" ? to.files.before : to.files.after, which === "undo" ? to.files.after : to.files.before);
}

/** The scenes of a restoration go with its step, except the files that changed since. */
function putFilesBack(to: string, expect: string): void {
  const { project } = state;
  if (!project || !io.history) return;
  const { files } = io.history;
  const gen = generation;
  filesBack = filesBack.then(async () => {
    const { skipped } = await files(project.workspace, project.slug, to, expect).catch(() => ({ skipped: null }));
    if (gen === generation && (!skipped || skipped.length)) setState({ filesLeft: { skipped: skipped ?? [] } });
  });
}

/** Once the scenes of the last undo or redo are back in their files. */
export const filesPutBack = (): Promise<void> => filesBack;

export function dismissFilesLeft(): void {
  if (state.filesLeft) setState({ filesLeft: null });
}

// Looking at an old version.

let playheadBefore = 0;

/** Shows an old version's document instead of the project's, or the project's again with null. */
export function viewVersion(version: { id: string; timeline: Timeline } | null): void {
  if (!version && !state.viewing) return;
  if (!state.viewing) playheadBefore = playhead;
  setState({ viewing: version });
  // Inside the version's length, or back to where the project was.
  setPlayhead(version ? playhead : playheadBefore);
}

// Saving and reloading.

export function serializeTimeline(tl: Timeline): string {
  return `${JSON.stringify(tl, null, 2)}\n`;
}

/** Nothing waits to be written: what is on screen is what is on disk. */
function markSaved(): void {
  if (!saveTimer && !state.saved) setState({ saved: true });
}

function scheduleSave(): void {
  if (state.saved) setState({ saved: false });
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flushSave();
  }, SAVE_DEBOUNCE_MS);
}

function rememberWrite(json: string): void {
  recentWrites = [...recentWrites.filter((w) => w !== json), json].slice(-5);
}

function rememberHash(hash: string | null | void): void {
  if (hash) knownHashes = [...knownHashes.filter((h) => h !== hash), hash].slice(-5);
}

/** Runs a backend call that finds an asset in timeline.json on disk, and once more after saving when
 *  it fails: an asset just imported is in the document a moment before the save writes it, and a
 *  card that asked in between kept its icon instead of the picture. */
export async function withSavedAssets<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch {
    await flushSave();
    return call();
  }
}

/** Writes the document now if it changed since the last write (also called on close). The backend
 *  writes off its main thread, where two saves could cross: each waits for the one before to answer,
 *  and one still waiting when a newer one comes is dropped, so an older document never lands last. */
export function flushSave(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const { project, timeline } = state;
  if (!project || !timeline) return saving;
  const json = serializeTimeline(timeline);
  const steps = history;
  const now = steps.now(timeline, gesture?.base);
  if (recentWrites[recentWrites.length - 1] === json) {
    saving = saving.then(() => keepSteps(project, json, steps, now));
    return saving.then(() => {
      if (!state.saveError) markSaved();
    });
  }
  rememberWrite(json);
  const gen = generation;
  const mine = { target: `${project.workspace}\n${project.slug}`, seq: ++saveSeq };
  latestSave = mine;
  saving = saving.then(async () => {
    if (latestSave && latestSave.target === mine.target && latestSave.seq !== mine.seq) return;
    try {
      const hash = await writeDocument(project, json, steps, now);
      if (gen !== generation) return;
      if (Date.now() - versionKeptAt >= VERSION_EVERY_MS) keepVersion(project, "auto");
      rememberHash(hash);
      if (state.saveError) setState({ saveError: null });
      // An edit made while this one was being written has its own save on the way.
      if (latestSave?.seq === mine.seq) markSaved();
    } catch (e) {
      if (gen === generation) setState({ saveError: String(e) });
    }
  });
  return saving;
}

/** Writes the document, with its undo steps when the ones before it are known. */
async function writeDocument(project: Project, json: string, steps: StepHistory, now: StepsNow): Promise<string | null | void> {
  const { history: disk } = io;
  if (!disk) return io.write(project.workspace, project.slug, json);
  await Promise.race([openKept, new Promise((r) => setTimeout(r, HISTORY_WAIT_MS))]);
  const delta = historyOnDisk ? steps.delta(now) : null;
  const r = await disk.write(project.workspace, project.slug, json, delta);
  if (delta && r.steps) steps.wrote(now, r.steps);
  return r.hash;
}

/** Writes down steps that led to a document already on disk: one changed outside, or an undo and a redo. */
async function keepSteps(project: Project, json: string, steps: StepHistory, now: StepsNow): Promise<void> {
  if (!io.history || !historyOnDisk) return;
  const delta = steps.delta(now);
  if (!delta) return;
  const r = await io.history.append(project.workspace, project.slug, json, delta).catch(() => null);
  if (r) steps.wrote(now, r);
}

/** Nobody waits for it: a version there is no time for is kept when the project opens again. */
function keepVersion(project: Project, reason: "auto" | "close"): void {
  versionKeptAt = Date.now();
  void io.history?.keepVersion(project.workspace, project.slug, reason).catch(() => undefined);
}

/** Reads the undo steps of earlier times, and keeps as a version what closing had no time to. */
function loadHistory(project: Project, timeline: Timeline, repaired: boolean): void {
  versionKeptAt = Date.now();
  const { history: disk } = io;
  if (!disk) return;
  const gen = generation;
  const mine = history;
  const reading = disk.open(project.workspace, project.slug).then(
    (stored) => {
      if (gen !== generation) return;
      // The steps lead to the file as it was, not to the repaired one.
      if (repaired) mine.startOver();
      else if (stored) mine.load(stored, timeline, parseDocument);
      historyOnDisk = true;
      setState(historyFlags());
      // A change made outside meanwhile is a step the journal doesn't have yet.
      if (stored?.outside) void flushSave();
    },
    () => undefined,
  );
  historyReady = reading;
  openKept = reading.then(() => disk.keepVersion(project.workspace, project.slug, "open")).then(
    () => undefined,
    () => undefined,
  );
}

function applyExternal(next: Timeline): void {
  if (!state.timeline) return;
  if (saveTimer) {
    // The agent's version wins over an edit made in the last 300 ms.
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  history.push(state.timeline);
  lastCoalesce = null;
  rememberWrite(serializeTimeline(next));
  setDocument(next, { externalError: null });
  if (io.history) void flushSave();
}

/** Reads timeline.json with what we know of it: only a hash crosses when it's a version we
 *  already have. Without `readIfChanged` (tests), the whole text. */
async function readTimelineText(workspace: string, slug: string, known: string[]): Promise<TimelineText | null> {
  if (io.readIfChanged) return io.readIfChanged(workspace, slug, known);
  return { text: await io.read(workspace, slug), hash: null };
}

/** Re-reads timeline.json and loads it when someone else changed it. */
export async function checkExternalChange(): Promise<void> {
  const { project } = state;
  if (!project || !state.timeline) return;
  const gen = generation;
  let read: TimelineText | null;
  try {
    read = await readTimelineText(project.workspace, project.slug, knownHashes);
  } catch {
    return;
  }
  if (gen !== generation || !state.timeline || !read) return;
  const { text } = read;
  // Whatever it holds, this version has been looked at: invalid stays reported, valid is loaded.
  rememberHash(read.hash);
  if (recentWrites.includes(text)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    setState({ externalError: String(e) });
    return;
  }
  const result = validateOrRepair(parsed);
  if (!result.ok) {
    setState({ externalError: result.errors.slice(0, 5).join("\n") });
    return;
  }
  const normalized = serializeTimeline(result.timeline);
  rememberWrite(text);
  if (normalized === serializeTimeline(state.timeline)) {
    rememberWrite(normalized);
    if (state.externalError) setState({ externalError: null });
    return;
  }
  if (gesture) {
    pendingExternal = result.timeline;
    return;
  }
  applyExternal(result.timeline);
}

/** Validates a parsed timeline.json; one that only fails on clip order or overlaps is repaired
 *  (see `repairTimeline`) instead of rejected. */
function validateOrRepair(parsed: unknown): { ok: true; timeline: Timeline; repaired: boolean } | { ok: false; errors: string[] } {
  const first = validateTimeline(parsed);
  if (first.ok) return { ...first, repaired: false };
  const looksLikeTimeline =
    typeof parsed === "object" &&
    parsed !== null &&
    Array.isArray((parsed as Timeline).compositions) &&
    (parsed as Timeline).compositions.every((c) => Array.isArray(c?.tracks) && c.tracks.every((t) => Array.isArray(t?.clips)));
  if (!looksLikeTimeline) return first;
  try {
    const second = validateTimeline(ops.repairTimeline(parsed as Timeline));
    return second.ok ? { ...second, repaired: true } : first;
  } catch {
    return first;
  }
}

/** A document of the history, valid or made so; null when it can't be. */
export function parseDocument(text: string): Timeline | null {
  try {
    const r = validateOrRepair(JSON.parse(text));
    return r.ok ? r.timeline : null;
  } catch {
    return null;
  }
}

/** True once after a saved zoom was restored (the first fit of a project skips itself). */
export function takeZoomRestored(): boolean {
  const restored = zoomRestored;
  zoomRestored = false;
  return restored;
}

function resetHistory(): void {
  zoomRestored = false;
  history = new StepHistory();
  historyReady = openKept = Promise.resolve();
  historyOnDisk = false;
  lastCoalesce = null;
  gesture = null;
  pendingExternal = null;
  recentWrites = [];
  knownHashes = [];
}

/** Whether a changed path may be the open project's timeline.json: the file itself, or the project
 *  folder or `videos/` moved or replaced as a whole (a folder's rename names only the folder). */
function mayBeTimeline(path: string, slug: string): boolean {
  const p = path.toLowerCase();
  return p.endsWith("/timeline.json") || p.endsWith(`/videos/${slug.toLowerCase()}`) || p.endsWith("/videos");
}

/** Loads a project's timeline.json into the editor and starts following outside changes. */
export async function openTimeline(workspace: string, slug: string, opts: { compositionId?: string } = {}): Promise<void> {
  if (state.project?.workspace === workspace && state.project.slug === slug && state.status !== "error") {
    if (opts.compositionId) setComposition(opts.compositionId);
    return;
  }
  await closeTimeline();
  const gen = ++generation;
  setState({ ...INITIAL, zoom: state.zoom, snapping: state.snapping, hasClipboard: state.hasClipboard, project: { workspace, slug }, status: "loading" });
  let text: string;
  try {
    const read = await readTimelineText(workspace, slug, []);
    text = read?.text ?? "";
    if (gen === generation) rememberHash(read?.hash);
  } catch (e) {
    if (gen === generation) setState({ status: "error", error: String(e) });
    return;
  }
  if (gen !== generation) return;
  let result;
  try {
    result = validateOrRepair(JSON.parse(text));
  } catch (e) {
    setState({ status: "error", error: String(e) });
    return;
  }
  if (!result.ok) {
    setState({ status: "error", error: result.errors.slice(0, 5).join("\n") });
    return;
  }
  rememberWrite(text);
  const timeline = result.timeline;
  const compositionId =
    opts.compositionId && timeline.compositions.some((c) => c.id === opts.compositionId)
      ? opts.compositionId
      : timeline.compositions[0]?.id ?? null;
  playhead = 0;
  setState({ status: "ready", timeline, compositionId, selection: EMPTY_SELECTION, repaired: result.repaired, ...historyFlags() });
  // A file formatted differently (an agent's script) is not an edit: closing must leave it as is.
  if (result.repaired) scheduleSave();
  else rememberWrite(serializeTimeline(timeline));
  loadHistory({ workspace, slug }, timeline, result.repaired);
  const right = upToDate(timeline);
  if (right !== timeline) {
    // A step of its own over the ones there were, saved now so an export has it too.
    history.push(timeline, undefined, BY_EDITOR);
    setDocument(right);
    scheduleSave();
  }
  for (const l of [...playheadListeners]) l(0, "user");
  // A render writing its output, a build: changes that can't be timeline.json don't read it.
  unwatch = io.watch(workspace, (change) => {
    if (changeMayTouch(change, (p) => mayBeTimeline(p, slug))) void checkExternalChange();
  });
}

/** Saves pending edits and forgets the project. */
export async function closeTimeline(): Promise<void> {
  if (unwatch) {
    unwatch();
    unwatch = null;
  }
  const { project } = state;
  if (project) {
    await flushSave();
    if (state.status === "ready") keepVersion(project, "close");
  }
  generation++;
  resetHistory();
  setState({ ...INITIAL, zoom: state.zoom, snapping: state.snapping, hasClipboard: state.hasClipboard });
}

export function setComposition(compositionId: string): void {
  if (!state.timeline?.compositions.some((c) => c.id === compositionId) || compositionId === state.compositionId) return;
  setState({ compositionId, selection: EMPTY_SELECTION, inPoint: null, outPoint: null });
  setPlayhead(0);
}

// Actions the timeline UI, the inspector and the panel call.

function selectedIds(): string[] {
  return state.selection.clipIds;
}

function selectClips(clipIds: string[]): TimelineSelection {
  return { clipIds, trackId: null, markerId: null };
}

export const SHOW_CLIP_PROPERTIES_EVENT = "nyxs:video-clip-properties";

/** The clipboard the timeline bar's Copy/Cut fill and Paste reads. The agent's commands use
 *  this same one, so what it copies is what Ctrl+V pastes. */
export function getClipboard(): ops.TimelineClipboard | null {
  return clipboard;
}

export function setClipboard(board: ops.TimelineClipboard | null): void {
  clipboard = board;
  if (state.hasClipboard !== !!board) setState({ hasClipboard: !!board });
}

export const timelineActions = {
  undo,
  redo,
  undoReply,
  redoReply,
  apply,
  commit,
  beginGesture,
  updateGesture,
  endGesture,
  cancelGesture,
  setPlayhead,
  setComposition,

  /** `replace` (plain click), `add` (Shift), `toggle` (Ctrl). */
  select(clipIds: string[], mode: "replace" | "add" | "toggle" = "replace"): void {
    let next: string[];
    if (mode === "replace") next = clipIds;
    else if (mode === "add") next = [...new Set([...state.selection.clipIds, ...clipIds])];
    else {
      const cur = new Set(state.selection.clipIds);
      for (const id of clipIds) {
        if (cur.has(id)) cur.delete(id);
        else cur.add(id);
      }
      next = [...cur];
    }
    const same = next.length === state.selection.clipIds.length && next.every((id, i) => id === state.selection.clipIds[i]);
    if (same && !state.selection.trackId && !state.selection.markerId) return;
    setState({ selection: selectClips(next) });
  },
  selectAll(): void {
    const comp = currentComposition();
    if (comp) setState({ selection: selectClips(comp.tracks.flatMap((t) => t.clips.map((c) => c.id))) });
  },
  clearSelection(): void {
    if (state.selection !== EMPTY_SELECTION) setState({ selection: EMPTY_SELECTION });
  },
  selectTrack(trackId: string | null): void {
    setState({ selection: { clipIds: [], trackId, markerId: null } });
  },
  selectMarker(markerId: string | null): void {
    setState({ selection: { clipIds: [], trackId: null, markerId } });
  },

  /** Puts back what `projectResume` saved for this project. The in/out marks only on the composition
   *  they were on, and as far as it still reaches: it may have changed since. */
  restoreView(saved: { zoom?: number; trackSize?: unknown; trackHeights?: unknown; compositionId?: string; inPoint?: number; outPoint?: number }): void {
    if (saved.zoom) {
      zoomRestored = true;
      timelineActions.setZoom(saved.zoom);
    }
    setState(sanitizeTrackView(saved));
    const comp = currentComposition();
    if (!comp || comp.id !== saved.compositionId) return;
    const inside = (frame: unknown, last: number) => (Number.isInteger(frame) && (frame as number) >= 0 && (frame as number) <= last ? (frame as number) : null);
    const inPoint = inside(saved.inPoint, comp.durationInFrames - 1);
    const outPoint = inside(saved.outPoint, comp.durationInFrames);
    setState({ inPoint, outPoint: outPoint !== null && outPoint <= (inPoint ?? 0) ? null : outPoint });
  },
  /** Global S/M/L: every track takes that size, so heights set by hand are dropped. */
  setTrackSize(trackSize: TrackSize): void {
    setState({ trackSize, trackHeights: {} });
  },
  /** Height of one track by hand; `null` goes back to the S/M/L size. */
  setTrackHeight(trackId: string, height: number | null): void {
    const { [trackId]: current, ...others } = state.trackHeights;
    if (height === null) {
      if (current !== undefined) setState({ trackHeights: others });
      return;
    }
    const next = clampTrackHeight(height);
    if (next !== current) setState({ trackHeights: { ...others, [trackId]: next } });
  },
  /** `fitted`: it shows the whole composition, and goes on doing so if the timeline's width changes. */
  setZoom(zoom: number, fitted = false): void {
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
    if (z !== state.zoom || fitted !== state.zoomFitted) setState({ zoom: z, zoomFitted: fitted });
  },
  setSnapping(snapping: boolean): void {
    setState({ snapping });
  },

  /** Adds a clip for a media-bin asset where it was dropped. */
  placeAsset(assetId: string, trackId: string | null, frame: number, newTrackName?: string): string | null {
    const tl = state.timeline;
    const comp = currentComposition();
    const asset = tl?.assets.find((a) => a.id === assetId);
    if (!tl || !comp || !asset) return null;
    const clip = ops.clipFromAsset(asset, comp, frame);
    return clip ? timelineActions.placeClip(clip, trackId, newTrackName) : null;
  },
  /** Adds a ready-made clip (text preset, shape…) on the track, or a compatible one. */
  placeClip(clip: Clip, trackId: string | null, newTrackName?: string): string | null {
    let placed: string | null = null;
    apply((tl, compId) => {
      const r = ops.placeClip(tl, compId, clip, trackId, newTrackName);
      placed = r.clipId;
      return r.timeline;
    });
    if (placed) setState({ selection: selectClips([placed]) });
    return placed;
  },

  deleteSelected(ripple = false): void {
    const ids = selectedIds();
    const comp = currentComposition();
    if (ids.length) {
      apply((tl, c) => (ripple ? ops.rippleDelete(tl, c, ids) : ops.removeClips(tl, c, ids)));
    } else if (state.selection.markerId && comp) {
      const markerId = state.selection.markerId;
      apply((tl, c) => ops.removeMarker(tl, c, markerId));
    }
  },
  /** Splits the selected clips at the playhead, or everything under it when none is selected. */
  splitAtPlayhead(): void {
    const ids = selectedIds();
    apply((tl, c) => ops.splitAt(tl, c, playhead, ids).timeline);
  },
  duplicateSelected(): void {
    let ids: string[] = [];
    apply((tl, c) => {
      const r = ops.duplicateClips(tl, c, selectedIds());
      ids = r.ids;
      return r.timeline;
    });
    if (ids.length) setState({ selection: selectClips(ids) });
  },
  copy(): boolean {
    const comp = currentComposition();
    const copied = comp ? ops.copyClips(comp, selectedIds()) : null;
    if (!copied) return false;
    setClipboard(copied);
    return true;
  },
  cut(): void {
    if (timelineActions.copy()) timelineActions.deleteSelected();
  },
  /** Pastes at the playhead. */
  paste(): void {
    const board = clipboard;
    if (!board) return;
    let ids: string[] = [];
    apply((tl, c) => {
      const r = ops.pasteClips(tl, c, board, playhead);
      ids = r.ids;
      return r.timeline;
    });
    if (ids.length) setState({ selection: selectClips(ids) });
  },
  nudge(frames: number): void {
    const ids = selectedIds();
    if (ids.length) apply((tl, c) => ops.nudgeClips(tl, c, ids, frames), { coalesce: "nudge" });
  },
  updateClip(clipId: string, patch: Partial<Clip>, coalesce?: string): boolean {
    return apply((tl, c) => ops.updateClip(tl, c, clipId, patch), { coalesce });
  },
  updateComposition(patch: Partial<Omit<Composition, "id" | "tracks" | "markers">>, coalesce?: string): boolean {
    return apply((tl, c) => ops.updateComposition(tl, c, patch), { coalesce });
  },
  setTransition(clipId: string, transition: Transition | null, coalesce?: string): void {
    apply((tl, c) => ops.setTransitionIn(tl, c, clipId, transition), { coalesce });
  },

  addTrack(kind: TrackKind, name?: string, index?: number): string | null {
    let id: string | null = null;
    apply((tl, c) => {
      const r = ops.addTrack(tl, c, kind, { name, index });
      id = r.trackId;
      return r.timeline;
    });
    return id;
  },
  removeTrack(trackId: string): void {
    apply((tl, c) => ops.removeTrack(tl, c, trackId));
  },
  renameTrack(trackId: string, name: string): void {
    apply((tl, c) => ops.renameTrack(tl, c, trackId, name));
  },
  moveTrack(trackId: string, toIndex: number): void {
    apply((tl, c) => ops.moveTrack(tl, c, trackId, toIndex));
  },
  setTrackProps(trackId: string, patch: ops.TrackFlags, coalesce?: string): void {
    apply((tl, c) => ops.setTrackProps(tl, c, trackId, patch), { coalesce });
  },

  /** M: adds a marker at the playhead, or removes the one already there. */
  toggleMarkerAtPlayhead(): void {
    const comp = currentComposition();
    if (!comp) return;
    const existing = comp.markers.find((m) => m.frame === playhead);
    if (existing) apply((tl, c) => ops.removeMarker(tl, c, existing.id));
    else apply((tl, c) => ops.addMarker(tl, c, playhead).timeline);
  },
  updateMarker(markerId: string, patch: { frame?: number; label?: string; color?: string }): void {
    apply((tl, c) => ops.updateMarker(tl, c, markerId, patch));
  },
  removeMarker(markerId: string): void {
    apply((tl, c) => ops.removeMarker(tl, c, markerId));
  },

  /** I / O at the playhead; the same key again on the same frame clears it. */
  markIn(frame: number = playhead): void {
    setState(ops.setInPoint(state, state.inPoint === frame ? null : frame));
  },
  markOut(frame: number = playhead): void {
    setState(ops.setOutPoint(state, state.outPoint === frame ? null : frame));
  },
  setInOut(inPoint: number | null, outPoint: number | null): void {
    setState({ inPoint, outPoint });
  },

  addKeyframe(clipId: string, path: ops.AnimPath, frameInClip?: number, value?: number): void {
    const comp = currentComposition();
    const loc = comp ? ops.locateClip(comp, clipId) : null;
    if (!loc) return;
    const at = frameInClip ?? playhead - loc.clip.from;
    apply((tl, c) => ops.addKeyframe(tl, c, clipId, path, at, value));
  },
  removeKeyframes(clipId: string, frameInClip: number, paths?: ops.AnimPath[]): void {
    apply((tl, c) => ops.removeKeyframes(tl, c, clipId, frameInClip, paths));
  },

  /** Moves a video clip's sound to an audio clip in sync with it; selects the new audio clip. */
  detachAudio(clipId: string, newTrackName?: string): string | null {
    let audioId: string | null = null;
    apply((tl, c) => {
      const r = ops.detachAudio(tl, c, clipId, newTrackName);
      audioId = r.audioClipId;
      return r.timeline;
    });
    if (audioId) setState({ selection: selectClips([audioId]) });
    return audioId;
  },
  /** Cuts frame ranges out of a clip and closes the gaps (remove silences, cut by transcript). */
  rippleDeleteRanges(clipId: string, ranges: [number, number][]): number {
    let removed = 0;
    apply((tl, c) => {
      const r = ops.rippleDeleteRanges(tl, c, clipId, ranges);
      removed = r.removedFrames;
      return r.timeline;
    });
    return removed;
  },
  /** Trims the selected clips to the in/out range, or the whole composition when none is selected. */
  trimToInOut(): void {
    const comp = currentComposition();
    if (!comp || (state.inPoint === null && state.outPoint === null)) return;
    const a = state.inPoint ?? 0;
    const b = state.outPoint ?? comp.durationInFrames;
    const ids = selectedIds();
    if (ids.length) apply((tl, c) => ops.trimClipsToRange(tl, c, ids, a, b));
    else {
      if (apply((tl, c) => ops.trimCompositionToRange(tl, c, a, b))) setState({ inPoint: null, outPoint: null });
      setPlayhead(playhead - a);
    }
  },
  /** Holds `frame` of a video clip for `holdFrames`, showing `still` (a render of that frame). */
  freezeFrame(clipId: string, frame: number, still: Asset, holdFrames: number): string | null {
    let holdId: string | null = null;
    apply((tl, c) => {
      const r = ops.freezeFrame(tl, c, clipId, frame, still, holdFrames);
      holdId = r.holdClipId;
      return r.timeline;
    });
    if (holdId) setState({ selection: selectClips([holdId]) });
    return holdId;
  },
  setClipSpeed(clipId: string, rate: number, coalesce?: string): void {
    apply((tl, c) => ops.setClipSpeed(tl, c, clipId, rate), { coalesce });
  },

  /** Sorts tracks and moves overlapping clips to free tracks (one undo step). */
  repair(): boolean {
    const ok = apply((tl) => ops.repairTimeline(tl));
    if (state.repaired) setState({ repaired: false });
    return ok;
  },

  /** Selects the clip and asks the panel to show its properties in the inspector. */
  showProperties(clipId: string): void {
    setState({ selection: selectClips([clipId]) });
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SHOW_CLIP_PROPERTIES_EVENT, { detail: { clipId } }));
  },
};

/** Test hook: back to a blank store. */
export function resetTimelineStoreForTests(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (unwatch) unwatch();
  unwatch = null;
  generation++;
  resetHistory();
  saving = Promise.resolve();
  latestSave = null;
  clipboard = null;
  filesBack = Promise.resolve();
  playhead = 0;
  state = shown = INITIAL;
  emit();
}
