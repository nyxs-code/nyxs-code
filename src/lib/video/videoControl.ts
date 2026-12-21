/**
 * How the agent's video tools reach the editor, for every kind of agent.
 *
 * The app has one live editor (`timelineStore`: one document at a time), but several chats may
 * have an agent working on video. Each chat is bound to a project, and each call goes to:
 *
 * - the live store when that project is open in it, whichever chat's panel shows it: the user
 *   watches each change, every edit is one undo step, and the store saves it;
 * - otherwise a headless document (a chat in the background, the panel closed): the same edits
 *   and undo, written through to timeline.json at once with its undo steps, so opening the
 *   project later just reads them.
 *
 * Two agents on one project share the same document (live or headless), and their calls run one
 * at a time per project, each against the latest document: nothing is overwritten. A call that
 * finds the document changed since this chat last looked says so, so the model re-reads.
 */
import { useSyncExternalStore } from "react";
import type { Bounds } from "@/lib/previewWebview";
import { loadWorkspace } from "@/lib/workspace";
import { timelineError, VideoToolError, type EditResult } from "./agentEdits";
import { BY_EDITOR, StepHistory, type Replies, type StepFiles } from "./historySteps";
import { requestVideoOpen } from "./videoOpen";
import { repairOldReframes } from "./reframe";
import type { MarkPoint } from "./marks";
import type { UnderAnswer } from "./playerProtocol";
import * as ops from "./timelineOps";
import { validateTimeline, type Timeline } from "./timelineSchema";
import {
  flushSave,
  filesPutBack,
  getPlayhead,
  getTimelineState,
  hasUnsavedEdits,
  historyLoaded,
  isGestureActive,
  parseDocument,
  redo as storeRedo,
  redoReply as storeRedoReply,
  seedHistory,
  serializeTimeline,
  setPlayhead,
  timelineActions,
  undo as storeUndo,
  undoReply as storeUndoReply,
  type FilesLeft,
} from "./timelineStore";
import { listProjects, readTimeline, writeTimeline, type VideoProjectInfo } from "./videoApi";
import { currentReply, isVideoChatOnScreen, onVideoChatTurn, resetVideoChatsForTests, stopVideoChat, videoChatStopped, videoChatTurn, workspaceOfVideoChat } from "./videoChats";
import { appendSteps, openSteps, putVersionBack, saveVersion, versionDocument, versionFiles, writeWithSteps } from "./videoHistory";
import { videoToolsRelayed } from "./toolRelay";

export { chatInPlanMode, isVideoChatOnScreen, noteVideoChatTurn, setVideoAgentStopper, setVideoChatContext } from "./videoChats";

/** Something the video can't play as it stands: one scene, or a build that didn't go through.
 *  The player keeps working with the last good version, so these are shown quietly. */
export interface SceneIssue {
  /** `scene:<clipId>` or `build`. */
  id: string;
  kind: "scene" | "build";
  clipId?: string;
  file?: string;
  exportName?: string;
  message: string;
  stack?: string;
}

/** The player of the open editor, as the tools drive it (see `usePlayer`). */
export interface LivePlayer {
  workspace: string;
  slug: string;
  iframe(): HTMLIFrameElement | null;
  state(): {
    ready: boolean;
    playing: boolean;
    /** Playing, but its picture is still on its way. */
    loading?: boolean;
    loop: boolean;
    rate: number;
    volume: number;
    muted: boolean;
    zoom: "fit" | number;
    safeAreas: boolean;
    grid: boolean;
    sceneError: { message: string } | null;
    sceneIssues: SceneIssue[];
    startError: string | null;
    timedOut: boolean;
    url: string | null;
  };
  actions(): {
    play(): void;
    pause(): void;
    toggle(): void;
    step(frames: number): void;
    toStart(): void;
    toEnd(): void;
    seek(frame: number): void;
    setRate(rate: number): void;
    setLoop(loop: boolean): void;
    setVolume(volume: number): void;
    setMuted(muted: boolean): void;
    setZoom(zoom: "fit" | number): void;
    setSafeAreas(on: boolean): void;
    setGrid(on: boolean): void;
    setFullscreen(on: boolean): void;
    /** Starts its page and its server again, after a failure. */
    retry(): void;
  };
  /** Hides the selection box, the grid and the safe areas in the picture while `run` captures. */
  cleanOverlay<T>(run: () => Promise<T>): Promise<T>;
  /** Draws every scene itself while `run` looks at the picture, never its smooth preview. */
  realScenes<T>(run: () => Promise<T>): Promise<T>;
  /** The clips drawn now and which of these points (composition pixels) each scene leaves empty; null when the page
   *  doesn't answer. */
  lookUnder(points: MarkPoint[]): Promise<UnderAnswer | null>;
  /** Paused at `frame`, waits until these scene clips have drawn it. False when they haven't in `ms`. */
  scenesDrawn(clipIds: string[], frame: number, ms: number): Promise<boolean>;
}

/** The editor's frame, for what isn't in the store: its panels and its place on screen. */
export interface EditorShell {
  workspace: string;
  slug: string;
  /** The chat whose panel it is in right now. */
  chat?: string;
  visible(): boolean;
  root(): HTMLElement | null;
  panels(): { bin: boolean; inspector: boolean };
  togglePanel(panel: "bin" | "inspector"): void;
  timelineWidth(): number;
  /** Where the splitters are, in px; the player takes what is left. */
  layout(): { bin: number; inspector: number; timeline: number };
  setLayout(patch: { bin?: number; inspector?: number; timeline?: number }): void;
  /** Puts the three areas back to their default sizes. */
  resetLayout(): void;
  /** Leaves the editor for the project list. */
  back(): void;
}

let livePlayer: LivePlayer | null = null;
let shell: EditorShell | null = null;

export function registerLivePlayer(player: LivePlayer): () => void {
  livePlayer = player;
  return () => {
    if (livePlayer === player) livePlayer = null;
  };
}

export function registerEditorShell(next: EditorShell): () => void {
  shell = next;
  return () => {
    if (shell === next) shell = null;
  };
}

/** Who is asking: the chat its agent runs in, and for the built-in models what they have at hand. */
export interface VideoCallContext {
  chat?: string;
  workspace?: string | null;
  signal?: AbortSignal;
  toolCallId?: string;
  /** Makes a file edit revertible (rewind), before it happens. */
  trackEdit?: (absolutePath: string) => Promise<void>;
  /** Makes a path the model gave absolute. */
  resolve?: (path: string) => string;
  /** Set inside a batch: its edits are one undo step. */
  txn?: string;
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const keyOf = (workspace: string, slug: string) => `${norm(workspace)}|${slug}`;

export function workspaceFor(ctx: VideoCallContext): string {
  const ws = ctx.workspace ?? (ctx.chat ? workspaceOfVideoChat(ctx.chat) : undefined) ?? loadWorkspace();
  if (!ws) throw new VideoToolError("Video projects live in a project folder, and this chat has none open.");
  return ws;
}

// Each chat's project.

interface Binding {
  workspace: string;
  slug: string;
}

const bindings = new Map<string, Binding>();

const liveProject = (workspace: string, slug: string) => {
  const { project, status } = getTimelineState();
  return !!project && project.slug === slug && norm(project.workspace) === norm(workspace) && status !== "idle";
};

const isShownFor = isVideoChatOnScreen;

/** A document nothing shows: what a chat in the background edits. */
class HeadlessDoc {
  readonly workspace: string;
  readonly slug: string;
  timeline: Timeline;
  compositionId: string;
  /** What timeline.json held when last read or written. */
  disk: string;
  history = new StepHistory();
  /** The steps of earlier times were read: what is saved goes with its own. */
  historyOnDisk = false;
  filesLeft: FilesLeft | null = null;
  playhead = 0;
  selection: string[] = [];
  inPoint: number | null = null;
  outPoint: number | null = null;
  coalesce: string | null = null;
  constructor(workspace: string, slug: string, timeline: Timeline, compositionId: string, disk: string) {
    this.workspace = workspace;
    this.slug = slug;
    this.timeline = timeline;
    this.compositionId = compositionId;
    this.disk = disk;
  }

  /** Someone else changed the file (the editor while the project was open in it, the agent's own Edit
   *  tool, another Nyxs): that is the document now, with the steps on disk that led to it. What was
   *  changed without steps is one more. */
  async sync(): Promise<void> {
    const text = await readTimeline(this.workspace, this.slug);
    if (text === this.disk) return;
    const parsed = parseTimeline(text);
    const before = this.timeline;
    this.coalesce = null;
    this.timeline = parsed;
    this.disk = text;
    if (!(await this.loadHistory())) this.history.push(before);
    await this.write();
    if (!parsed.compositions.some((c) => c.id === this.compositionId)) this.compositionId = parsed.compositions[0].id;
  }

  /** The steps on disk that led to the document; false when they can't be read. */
  async loadHistory(): Promise<boolean> {
    try {
      const stored = await openSteps(this.workspace, this.slug);
      this.history = new StepHistory();
      if (stored) this.history.load(stored, this.timeline, parseDocument);
      this.historyOnDisk = true;
    } catch {
      this.historyOnDisk = false;
    }
    return this.historyOnDisk;
  }

  async write(): Promise<void> {
    const json = serializeTimeline(this.timeline);
    const now = this.history.now(this.timeline);
    const delta = this.historyOnDisk ? this.history.delta(now) : null;
    if (json !== this.disk) {
      const written = delta ? (await writeWithSteps(this.workspace, this.slug, json, delta)).steps : await writeTimeline(this.workspace, this.slug, json);
      this.disk = json;
      if (written) this.history.wrote(now, written);
    } else if (delta) {
      const r = await appendSteps(this.workspace, this.slug, json, delta).catch(() => null);
      if (r) this.history.wrote(now, r);
    }
  }

  async step(which: "undo" | "redo", reply?: string): Promise<boolean> {
    const { history, timeline } = this;
    let to: { doc: Timeline; files: StepFiles[] } | null;
    if (reply) to = which === "undo" ? history.undoReply(timeline, reply) : history.redoReply(timeline, reply);
    else {
      const one = which === "undo" ? history.undo(timeline) : history.redo(timeline);
      to = one && { doc: one.doc, files: one.files ? [one.files] : [] };
    }
    if (!to) return false;
    this.timeline = to.doc;
    this.coalesce = null;
    this.filesLeft = null;
    await this.write();
    for (const files of to.files) {
      const [target, expect] = which === "undo" ? [files.before, files.after] : [files.after, files.before];
      const r = await versionFiles(this.workspace, this.slug, target, expect).catch(() => null);
      this.filesLeft = !r ? { skipped: [] } : r.skipped.length ? r : null;
    }
    return true;
  }
}

function parseTimeline(text: string): Timeline {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new VideoToolError(`timeline.json isn't valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  const first = validateTimeline(json);
  if (first.ok) return first.timeline;
  const repaired = typeof json === "object" && json && Array.isArray((json as Timeline).compositions) ? validateTimeline(ops.repairTimeline(json as Timeline)) : first;
  if (repaired.ok) return repaired.timeline;
  throw new VideoToolError(`timeline.json is invalid, fix it first:\n${first.errors.slice(0, 12).join("\n")}`);
}

const headless = new Map<string, HeadlessDoc>();

/** The project opened in the live store: the document is its, and it read its undo steps from disk
 *  unless they couldn't be written there. */
function handOver(workspace: string, slug: string): void {
  const key = keyOf(workspace, slug);
  const doc = headless.get(key);
  if (!doc) return;
  headless.delete(key);
  if (!doc.historyOnDisk) seedHistory(doc.history);
}

/** The live document of the project the editor has open, for the interface's own calls: the
 *  same target the tools get, so a button and a tool run one function on one document. */
export function currentLiveTarget(): VideoTarget {
  const p = getTimelineState().project;
  if (!p) throw new VideoToolError("The editor has no project open.");
  return liveTarget(p.workspace, p.slug);
}

/** What the tools see of the document, wherever it is. */
export interface VideoTarget {
  kind: "live" | "headless";
  workspace: string;
  slug: string;
  timeline(): Timeline;
  compositionId(): string;
  setComposition(id: string): void;
  /** `files`: the versions a restoration went between. `by`: the agent's reply it's from. */
  commit(next: Timeline, opts: { txn?: string; select?: string[]; files?: StepFiles; by?: string }): Promise<boolean>;
  /** One step, or everything a reply did (`replies`) with what came after it. */
  undo(reply?: string): Promise<boolean>;
  redo(reply?: string): Promise<boolean>;
  replies(): Replies;
  canUndo(): boolean;
  canRedo(): boolean;
  /** Scenes that the last undo or redo of a restoration left as they were, as they changed since. */
  filesLeft(): FilesLeft | null;
  playhead(): number;
  setPlayhead(frame: number): void;
  selection(): string[];
  select(ids: string[]): void;
  inOut(): { inPoint: number | null; outPoint: number | null };
  setInOut(inPoint: number | null, outPoint: number | null): void;
  /** Everything is in timeline.json once this resolves. */
  flush(): Promise<void>;
  unsaved(): boolean;
  saveError(): string | null;
}

function liveTarget(workspace: string, slug: string): VideoTarget {
  const state = getTimelineState;
  return {
    kind: "live",
    workspace,
    slug,
    timeline: () => state().timeline as Timeline,
    compositionId: () => state().compositionId as string,
    setComposition: (id) => timelineActions.setComposition(id),
    commit: async (next, { txn, select, files, by }) =>
      timelineActions.commit(next, {
        ...(files ? { files } : {}),
        ...(by ? { by } : {}),
        ...(txn ? { coalesce: txn, sticky: true } : {}),
        ...(select ? { selection: { clipIds: select, trackId: null, markerId: null } } : {}),
      }),
    undo: async (reply) => {
      if (!state().canUndo) return false;
      if (reply) {
        if (!storeUndoReply(reply)) return false;
      } else storeUndo();
      await filesPutBack();
      return true;
    },
    redo: async (reply) => {
      if (!state().canRedo) return false;
      if (reply) {
        if (!storeRedoReply(reply)) return false;
      } else storeRedo();
      await filesPutBack();
      return true;
    },
    canUndo: () => state().canUndo,
    canRedo: () => state().canRedo,
    replies: () => state().replies,
    filesLeft: () => state().filesLeft,
    playhead: getPlayhead,
    // While the user looks at an old version the playhead is that one's.
    setPlayhead: (frame) => {
      if (!state().viewing) setPlayhead(frame);
    },
    selection: () => state().selection.clipIds,
    select: (ids) => timelineActions.select(ids),
    inOut: () => ({ inPoint: state().inPoint, outPoint: state().outPoint }),
    setInOut: (a, b) => timelineActions.setInOut(a, b),
    flush: flushSave,
    unsaved: hasUnsavedEdits,
    saveError: () => state().saveError,
  };
}

function headlessTarget(doc: HeadlessDoc): VideoTarget {
  const compOf = () => doc.timeline.compositions.find((c) => c.id === doc.compositionId);
  return {
    kind: "headless",
    workspace: doc.workspace,
    slug: doc.slug,
    timeline: () => doc.timeline,
    // The one it was on may have been removed.
    compositionId: () => (compOf() ?? doc.timeline.compositions[0]).id,
    setComposition: (id) => {
      if (id === doc.compositionId) return;
      doc.compositionId = id;
      doc.selection = [];
      doc.inPoint = doc.outPoint = null;
      doc.playhead = 0;
    },
    commit: async (proposed, { txn, select, files, by }) => {
      const next = ops.repairTimeline(proposed);
      if (select) doc.selection = select;
      if (next === doc.timeline) return false;
      if (!txn || doc.coalesce !== txn) doc.history.push(doc.timeline, files, by);
      else doc.history.extend();
      doc.coalesce = txn ?? null;
      doc.timeline = next;
      await doc.write();
      return true;
    },
    undo: (reply) => doc.step("undo", reply),
    redo: (reply) => doc.step("redo", reply),
    replies: () => doc.history.replies,
    canUndo: () => doc.history.canUndo,
    canRedo: () => doc.history.canRedo,
    filesLeft: () => doc.filesLeft,
    playhead: () => doc.playhead,
    setPlayhead: (frame) => {
      doc.playhead = Math.max(0, Math.min((compOf()?.durationInFrames ?? 1) - 1, Math.round(frame)));
    },
    selection: () => doc.selection,
    select: (ids) => {
      doc.selection = ids;
    },
    inOut: () => ({ inPoint: doc.inPoint, outPoint: doc.outPoint }),
    setInOut: (a, b) => {
      doc.inPoint = a;
      doc.outPoint = b;
    },
    flush: () => doc.write(),
    unsaved: () => serializeTimeline(doc.timeline) !== doc.disk,
    saveError: () => null,
  };
}

const LIVE_WAIT_MS = 20_000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const id = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(id);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

/** Waits for the live store to finish opening the project; false if it doesn't in time. */
async function waitForLive(workspace: string, slug: string, signal?: AbortSignal, timeoutMs = LIVE_WAIT_MS): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const s = getTimelineState();
    if (liveProject(workspace, slug)) {
      if (s.status === "ready") return true;
      if (s.status === "error") throw new VideoToolError(`The project "${slug}" can't be opened: ${s.error ?? "invalid timeline.json"}`);
    }
    await sleep(50, signal);
  }
  return false;
}

/** The chat's project as the tools reach it right now. */
async function targetOf(b: Binding): Promise<VideoTarget> {
  const { workspace, slug } = b;
  if (liveProject(workspace, slug)) {
    const s = getTimelineState();
    if (s.status === "error") throw new VideoToolError(`The project "${slug}" can't be opened: ${s.error ?? "invalid timeline.json"}`);
    if (s.status === "ready" || (await waitForLive(workspace, slug, undefined, 5000))) {
      await historyLoaded();
      handOver(workspace, slug);
      return liveTarget(workspace, slug);
    }
  }
  const key = keyOf(workspace, slug);
  let doc = headless.get(key);
  if (doc) await doc.sync();
  else {
    const text = await readTimeline(workspace, slug);
    const timeline = parseTimeline(text);
    doc = new HeadlessDoc(workspace, slug, timeline, timeline.compositions[0].id, text);
    await doc.loadHistory();
    const right = repairOldReframes(timeline);
    if (right !== timeline) {
      doc.history.push(timeline, undefined, BY_EDITOR);
      doc.timeline = right;
    }
    headless.set(key, doc);
  }
  return headlessTarget(doc);
}

const chatKey = (ctx: VideoCallContext) => ctx.chat ?? "";

function missingProject(projects: VideoProjectInfo[], asked?: string): VideoToolError {
  const names = projects.map((p) => `${p.slug} ("${p.name}")`);
  const head = asked ? `No project "${asked}" in videos/.` : "This chat has no video project open.";
  return new VideoToolError(`${head} ${names.length ? `Projects: ${names.join(", ")}. Open one with open_project.` : "There are none yet: make one with create_project."}`);
}

/** Binds the chat to a project and shows it in the chat's panel, opening the Video view (as the
 *  browser tools open the browser). The chat on screen waits for the live editor. A chat in the
 *  background gets the view for when the user goes there, and edits headless until then, since
 *  the one live editor may be showing the user something else. */
export async function openProjectFor(ctx: VideoCallContext, slug: string, at: { compositionId?: string; frame?: number } = {}): Promise<VideoTarget> {
  refuseOutsideEditor();
  const workspace = workspaceFor(ctx);
  const projects = await listProjects(workspace);
  if (!projects.some((p) => p.slug === slug)) throw missingProject(projects, slug);
  bindings.set(chatKey(ctx), { workspace, slug });
  requestVideoOpen({ chat: ctx.chat, slug, compositionId: at.compositionId, frame: at.frame });
  if (isShownFor(ctx.chat)) await waitForLive(workspace, slug, ctx.signal);
  const target = await targetOf({ workspace, slug });
  if (at.compositionId && target.compositionId() !== at.compositionId) target.setComposition(at.compositionId);
  if (at.frame !== undefined) target.setPlayhead(at.frame);
  return target;
}

/** The window that relays the tools (Nyxs' main one) never runs one against a document: Nyxs
 *  Video's window owns it, and a second copy here would be a second writer of timeline.json. */
function refuseOutsideEditor(): void {
  if (videoToolsRelayed()) throw new VideoToolError("Video tools run in Nyxs Video's window, not here. Call the tool again.");
}

/** The chat's project, the way a tool call needs it. A chat that never opened one takes what the
 *  editor shows, else the project this folder left open or its only one (opening the view).
 *  Once bound, the panel isn't brought back: if the user closed it, that stands, and the agent
 *  keeps working out of sight until it calls open_project. */
export async function targetFor(ctx: VideoCallContext): Promise<VideoTarget> {
  refuseOutsideEditor();
  const workspace = workspaceFor(ctx);
  const bound = bindings.get(chatKey(ctx));
  if (bound && norm(bound.workspace) === norm(workspace)) return targetOf(bound);
  const live = getTimelineState().project;
  if (live && norm(live.workspace) === norm(workspace) && isShownFor(ctx.chat)) {
    const b = { workspace, slug: live.slug };
    bindings.set(chatKey(ctx), b);
    return targetOf(b);
  }
  const projects = await listProjects(workspace);
  if (projects.length !== 1) throw missingProject(projects);
  return openProjectFor(ctx, projects[0].slug);
}

// One call at a time per project.

const queues = new Map<string, Promise<unknown>>();

function inTurn<T>(key: string, run: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(run);
  const tail = next.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return next;
}

const GESTURE_WAIT_MS = 10_000;

/** The user's drag wins: an edit waits for it, and gives up if it doesn't end. */
async function waitForUser(signal?: AbortSignal): Promise<void> {
  const until = Date.now() + GESTURE_WAIT_MS;
  while (isGestureActive()) {
    if (Date.now() > until) throw new VideoToolError("The user is dragging something in the timeline. Nothing was changed: try again in a moment.");
    await sleep(50, signal);
  }
}

// What each chat last saw, to tell it when someone else changed the document.

const lastSeen = new Map<string, Timeline>();
const seenKey = (ctx: VideoCallContext, t: VideoTarget) => `${chatKey(ctx)}\n${keyOf(t.workspace, t.slug)}`;

export function noteSeen(ctx: VideoCallContext, t: VideoTarget): void {
  lastSeen.set(seenKey(ctx, t), t.timeline());
}

/**
 * The editor changed the document by itself (it added a file that appeared in media/, most often one an agent's tool
 * just wrote: a narration, music, a sound): no chat counts that as someone else's edit. Before, the next call of the
 * agent that wrote the file read "the user or another session edited it" and stopped to look (short 15, 2026-12-10).
 */
export function followEditor(before: Timeline, after: Timeline): void {
  if (before === after) return;
  const was = serializeTimeline(before);
  for (const [key, seen] of lastSeen) if (seen === before || serializeTimeline(seen) === was) lastSeen.set(key, after);
}

function staleNote(ctx: VideoCallContext, t: VideoTarget): string {
  const seen = lastSeen.get(seenKey(ctx, t));
  // By content: a reload of what this chat wrote is a new object and no news.
  return seen && seen !== t.timeline() && serializeTimeline(seen) !== serializeTimeline(t.timeline()) ? "Note: the document changed since your last call (the user or another session edited it): snapshot if you need to see how.\n" : "";
}

/**
 * Runs one edit of the chat's project: in its turn, after the user's drag, on the latest document,
 * validated, and as one undo step (or part of its batch's).
 */
export async function runEdit(ctx: VideoCallContext, fn: (timeline: Timeline, compositionId: string, target: VideoTarget) => EditResult | Promise<EditResult>): Promise<string> {
  throwIfStopped(ctx.chat);
  const first = await targetFor(ctx);
  return inTurn(keyOf(first.workspace, first.slug), async () => {
    throwIfStopped(ctx.chat);
    // Before reading the document: what the user does meanwhile must not be lost.
    await keepBeforeAgent(ctx, await targetOf({ workspace: first.workspace, slug: first.slug }));
    await waitForUser(ctx.signal);
    // Again: the project may have opened or closed in the live editor while this waited.
    const target = await targetOf({ workspace: first.workspace, slug: first.slug });
    const note = staleNote(ctx, target);
    const base = target.timeline();
    const result = await fn(base, target.compositionId(), target);
    if (result.timeline === base && !result.select) {
      noteSeen(ctx, target);
      return `${note}${result.message}`;
    }
    const problem = timelineError(ops.repairTimeline(result.timeline));
    if (problem) throw new VideoToolError(problem);
    if (result.timeline !== base) await ctx.trackEdit?.(`${target.workspace.replace(/[\\/]+$/, "")}/videos/${target.slug}/timeline.json`);
    await target.commit(result.timeline, { txn: ctx.txn, select: result.select, by: currentReply(ctx.chat) });
    noteActivity(ctx.chat, target, result.clipIds ?? []);
    noteSeen(ctx, target);
    return `${note}${result.message}`;
  });
}

// Versions of the video from before an agent's work.

/** What an edit waits for the version before it, at most. */
const KEEP_WAIT_MS = 3000;
/** The turn each chat last had a version kept for, by project. */
const keptForTurn = new Map<string, number>();

/** Before the first edit of each turn of an agent: what there was is kept as a version. */
async function keepBeforeAgent(ctx: VideoCallContext, target: VideoTarget): Promise<void> {
  const key = `${chatKey(ctx)}\n${keyOf(target.workspace, target.slug)}`;
  const turn = videoChatTurn(ctx.chat);
  if (keptForTurn.get(key) === turn) return;
  keptForTurn.set(key, turn);
  // Out of sight, every edit is on disk already.
  if (target.kind === "live") await target.flush();
  const kept = saveVersion(target.workspace, target.slug, "agent").catch(() => undefined);
  await Promise.race([kept, sleep(KEEP_WAIT_MS)]);
}

/** An agent may go for the scenes' files before it edits the timeline, so what there is when its turn
 *  starts is kept too, if it changed. */
function keepAtTurnStart(chat: string): void {
  const b = bindings.get(chat);
  if (!b) return;
  const live = liveProject(b.workspace, b.slug);
  void (live ? flushSave() : Promise.resolve()).then(() => saveVersion(b.workspace, b.slug, "auto")).catch(() => undefined);
}

onVideoChatTurn(keepAtTurnStart);

/** Runs `fn` on a project in its turn: after the call of an agent's that is on it, and the user's drag. */
export function inProjectTurn<T>(workspace: string, slug: string, fn: (target: VideoTarget) => Promise<T>): Promise<T> {
  return inTurn(keyOf(workspace, slug), async () => {
    await waitForUser(undefined);
    return fn(await targetOf({ workspace, slug }));
  });
}

/** Makes an old version the video's again, scenes included, as one step to undo. What there was is
 *  kept as a version too. `by`: the agent's reply that does it. */
export async function restoreVersion(target: VideoTarget, id: string, by?: string): Promise<void> {
  const { workspace, slug } = target;
  const next = parseTimeline(await versionDocument(workspace, slug, id));
  await target.flush();
  if (target.unsaved()) throw new VideoToolError(`The video couldn't be saved first: ${target.saveError() ?? "timeline.json is being written"}`);
  const { before, after, files } = await putVersionBack(workspace, slug, id);
  await target.commit(next, { ...(files ? { files: { before, after } } : {}), ...(by ? { by } : {}) });
  await target.flush();
}

/** An edit of the editor's own that took a while to prepare (a translation): it goes to its project, also
 *  when another one, or none, is open by then. One undo step. */
export async function editProject(workspace: string, slug: string, fn: (timeline: Timeline) => Timeline): Promise<void> {
  await inProjectTurn(workspace, slug, async (target) => {
    const base = target.timeline();
    const next = fn(base);
    if (next === base) return;
    const problem = timelineError(ops.repairTimeline(next));
    if (problem) throw new VideoToolError(problem);
    await target.commit(next, {});
  });
}

// The agent at work, as the editor shows it.

export interface VideoAgentActivity {
  chat?: string;
  workspace: string;
  slug: string;
  clipIds: string[];
}

const ACTIVITY_MS = 2500;
let activity: VideoAgentActivity | null = null;
let activityTimer: ReturnType<typeof setTimeout> | null = null;
const activityListeners = new Set<() => void>();

function setActivity(next: VideoAgentActivity | null): void {
  activity = next;
  for (const l of [...activityListeners]) l();
}

function noteActivity(chat: string | undefined, t: VideoTarget, clipIds: string[]): void {
  if (activityTimer) clearTimeout(activityTimer);
  activityTimer = setTimeout(() => setActivity(null), ACTIVITY_MS);
  setActivity({ chat, workspace: t.workspace, slug: t.slug, clipIds });
}

function subscribeActivity(l: () => void): () => void {
  activityListeners.add(l);
  return () => activityListeners.delete(l);
}

/** The agent's latest edit of the project open in the editor, while it is fresh. */
export function useVideoAgentActivity(workspace: string, slug: string): VideoAgentActivity | null {
  const current = useSyncExternalStore(subscribeActivity, () => activity, () => null);
  return current && current.slug === slug && norm(current.workspace) === norm(workspace) ? current : null;
}

/** The clips the agent just touched; a stable empty list otherwise, so rows don't re-render. */
const NO_CLIPS: string[] = [];
export function useVideoAgentClips(): string[] {
  return useSyncExternalStore(subscribeActivity, () => activity?.clipIds ?? NO_CLIPS, () => NO_CLIPS);
}

/** The editor's Stop: ends the chat's turn, and its video edits are refused until the user
 *  writes to it again. What it already did stays, for the user to undo. */
export function stopVideoAgent(chat: string | undefined): void {
  if (chat) stopVideoChat(chat);
  setActivity(null);
}

function throwIfStopped(chat: string | undefined): void {
  if (videoChatStopped(chat)) {
    throw new VideoToolError("The user pressed Stop on your work in the video editor. Nothing more was changed. Don't try again: tell the user where you got to and wait for them.");
  }
}

// Player and scene errors, as console_logs reads them.

export interface VideoLogEntry {
  at: number;
  level: "error" | "info";
  source: "player" | "scene" | "build" | "render";
  message: string;
}

const MAX_LOG = 200;
const logs = new Map<string, VideoLogEntry[]>();

export function logVideoEvent(workspace: string, slug: string, entry: Omit<VideoLogEntry, "at">): void {
  const key = keyOf(workspace, slug);
  const list = logs.get(key) ?? [];
  list.push({ ...entry, at: Date.now() });
  logs.set(key, list.slice(-MAX_LOG));
}

const SLOW_SHADERS = "The graphics card took";

/** A scene's shaders froze the whole window while they were built: the agent that wrote them can't see it. */
export function logSlowShaders(workspace: string, slug: string, ms: number): void {
  logVideoEvent(workspace, slug, {
    level: "error",
    source: "scene",
    message: `${SLOW_SHADERS} ${(ms / 1000).toFixed(1)} s to build a scene's WebGL shaders, and the user's whole Nyxs window stood frozen meanwhile. It happens again on every edit of them. Make the shader smaller before you go on (guide, topic "webgl").`,
  });
}

/** The latest such warning since `since`, for the tool whose picture waited for it. */
export function slowShadersSince(workspace: string, slug: string, since: number): string | null {
  return readVideoLog(workspace, slug).filter((e) => e.at >= since && e.message.startsWith(SLOW_SHADERS)).pop()?.message ?? null;
}

export function readVideoLog(workspace: string, slug: string, clear = false): VideoLogEntry[] {
  const key = keyOf(workspace, slug);
  const list = logs.get(key) ?? [];
  if (clear) logs.delete(key);
  return list;
}

/** The live player of this project, or why there is none. */
export function playerOf(t: VideoTarget): LivePlayer {
  if (t.kind === "live" && getTimelineState().viewing) {
    throw new VideoToolError("The user is looking at an old version of this video, so the player doesn't show it as it is now. Edits go on the current one, and stills and rendering work; the player comes back when they leave the old version.");
  }
  if (t.kind === "live" && livePlayer && livePlayer.slug === t.slug && norm(livePlayer.workspace) === norm(t.workspace)) return livePlayer;
  throw new VideoToolError(
    `Project "${t.slug}" isn't in the live player right now (${isShownReason()}), so it can't play. Edits, seeking, stills and rendering still work; use open_project to show it.`,
  );
}

function isShownReason(): string {
  const open = getTimelineState().project;
  return open ? `the editor is on "${open.slug}"` : "Nyxs Video has no project open";
}

/** The editor when it shows this project on screen, else null. */
export function shellOnScreen(t: VideoTarget): EditorShell | null {
  if (t.kind !== "live" || !shell || shell.slug !== t.slug || norm(shell.workspace) !== norm(t.workspace)) return null;
  return shell.visible() ? shell : null;
}

/** The editor showing this project, on screen or not. */
export function shellOf(t: VideoTarget): EditorShell | null {
  return t.kind === "live" ? editorShellFor(t.workspace, t.slug) : null;
}

/** The editor of a project, for callers that only have its folder and slug. */
export function editorShellFor(workspace: string, slug: string): EditorShell | null {
  return shell && shell.slug === slug && norm(shell.workspace) === norm(workspace) ? shell : null;
}

/** A screen area for `preview_capture_png`, or null when `el` takes no room. */
export function boundsOf(el: Element | null): Bounds | null {
  const r = el?.getBoundingClientRect();
  return r && r.width >= 2 && r.height >= 2 ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
}

/** Test hook: forgets every chat and document. */
export function resetVideoControlForTests(): void {
  bindings.clear();
  headless.clear();
  queues.clear();
  lastSeen.clear();
  keptForTurn.clear();
  resetVideoChatsForTests();
  logs.clear();
  livePlayer = null;
  shell = null;
  activity = null;
}
