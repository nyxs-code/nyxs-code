// The people the app cut out of the open project's clips (src-tauri/src/video/cutout.rs): what is ready,
// and what is made in the background while the user edits. A clip plays with its background until its
// cutout is there; an export waits for it.

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { accountKey } from "@/lib/accountScope";
import { hasPeople, type PersonClip } from "./cutoutEdits";
import { cutoutNeeds, sourceSecs, type Clip, type Composition, type CutoutNeed, type Timeline } from "./timelineSchema";
import { useTimeline } from "./timelineStore";
import { IN_LINE, JobCancelled, toolJob } from "./toolJob";
import { cutoutPrepare, cutouts as askReady, cutoutTry, readTimeline, type CutoutSource } from "./videoApi";

export type CutoutUrls = Record<string, { url: string; spans: [number, number][]; width: number; height: number }>;

/** `BLOCK_SECS` in cutout.rs: what is looked at and kept at a time. */
const BLOCK_SECS = 4;
/** Less than this of the picture and there is nobody in it (`NOBODY` in matte.mjs). */
const NOBODY = 0.004;
/** And less than this, hardly anybody: far away, or in the dark. */
const HARDLY = 0.02;
/** A trim being dragged asks for other stretches at every step: only where it stops counts. */
const SETTLE_MS = 800;

/** What finds the people isn't on this computer. It's only downloaded once the user knows what it weighs. */
export class CutoutNeedsDownload extends Error {
  readonly mb: number;
  constructor(mb: number) {
    super(`What finds the people isn't on this computer (${mb} MB to download).`);
    this.name = "CutoutNeedsDownload";
    this.mb = mb;
  }
}

function told(e: unknown): unknown {
  const mb = /finds the people isn't on this computer \((\d+) MB/.exec(e instanceof Error ? e.message : String(e))?.[1];
  return mb ? new CutoutNeedsDownload(Number(mb)) : e;
}
const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** An asset and the blocks of it that somebody needs. */
export interface CutoutWant {
  assetId: string;
  blocks: number[];
  /** The frames a job over them goes through. */
  frames: number;
}

function spanOf(need: CutoutNeed, fps: number): [number, number] {
  return need.clip.type === "image" ? [0, 0] : [sourceSecs(need.clip, need.from, fps), sourceSecs(need.clip, need.to, fps)];
}

/** As `blocks_of` in cutout.rs counts them. */
export function blocksOf([from, to]: [number, number]): number[] {
  const first = Math.floor(Math.max(0, from) / BLOCK_SECS + 1e-9);
  const last = Math.max(first, Math.floor(Math.max(0, to) / BLOCK_SECS - 1e-6));
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

const covered = (source: CutoutSource | undefined, span: [number, number]) => !!source?.spans.some(([a, b]) => a <= span[0] + 1e-6 && b >= span[1] - 1e-6);
const hasBlock = (source: CutoutSource | undefined, n: number) => covered(source, [n * BLOCK_SECS, (n + 1) * BLOCK_SECS]);

/** What the document needs and isn't ready, by file, in the order it plays. */
export function cutoutWants(timeline: Timeline, sources: Readonly<Record<string, CutoutSource>>, compositionId?: string): CutoutWant[] {
  const out = new Map<string, Set<number>>();
  for (const comp of timeline.compositions) {
    if (compositionId && comp.id !== compositionId) continue;
    for (const need of cutoutNeeds(comp)) {
      const span = spanOf(need, comp.fps);
      if (covered(sources[need.clip.assetId], span)) continue;
      const blocks = out.get(need.clip.assetId) ?? new Set<number>();
      for (const n of blocksOf(span)) if (!hasBlock(sources[need.clip.assetId], n)) blocks.add(n);
      out.set(need.clip.assetId, blocks);
    }
  }
  return [...out].map(([assetId, set]) => {
    const asset = timeline.assets.find((a) => a.id === assetId);
    const blocks = [...set].sort((a, b) => a - b);
    return { assetId, blocks, frames: asset?.kind === "image" ? 1 : Math.round(blocks.length * BLOCK_SECS * (asset?.fps || 30)) };
  });
}

// ---- How long is left ----

/** The seconds a job still needs, from what it has done: only the time it really worked counts, not while it
 *  waits for the player. It says a little more than it measures, so it ends before it said. */
export class TimeLeft {
  private worked = 0;
  private at: number | null = null;
  private from: number | null = null;
  private last = 0;

  /** Tells where it is now. Answers the seconds left, or null while it's too soon to say. */
  tell(progress: number, working: boolean, now = performance.now()): number | null {
    // Getting ready, with nothing done yet, would count as slowness of all the rest.
    if (progress === 0) return null;
    if (this.at !== null && working) this.worked += now - this.at;
    this.at = working ? now : null;
    this.from ??= progress;
    this.last = progress;
    const done = progress - this.from;
    if (done < 0.03 || this.worked < 2000) return null;
    return Math.ceil(((this.worked / done) * (1 - progress) * 1.15) / 1000);
  }

  /** The milliseconds all of it takes working, once at least half was seen. */
  whole(): number | null {
    const done = this.last - (this.from ?? 0);
    return done >= 0.5 ? this.worked / done : null;
  }
}

/** What each frame takes by a trial: the looks it expects, and the rest of the work, of which the trial only
 *  times a part (reading and writing the file are the other). */
export const msPerFrame = (trial: { msPerLook: number; msPerFrame: number; looks: number }) => trial.looks * trial.msPerLook + trial.msPerFrame * 1.7;

const PACE_KEY = "nyxs.video.cutout.pace";
/** How much longer than by their trial the last jobs took on this computer: 1 before any. */
function pace(): number {
  try {
    const kept = Number(localStorage.getItem(accountKey(PACE_KEY)));
    return kept >= SLOWEST[0] && kept <= SLOWEST[1] ? kept : 1;
  } catch {
    return 1;
  }
}
/** Past these it was something else: another program, a computer that slept. */
const SLOWEST = [0.5, 2] as const;
/** Fewer frames than these say more of how it starts than of how it goes. */
const ENOUGH_FRAMES = 150;

/** Learns from a job that ended: what each frame took, beside what its trial said. More from one that went faster:
 *  one that went slower may have shared the computer. */
export function learnPace(took: number, said: number, frames: number): void {
  if (frames < ENOUGH_FRAMES || !(took > 0) || !(said > 0)) return;
  const now = Math.min(SLOWEST[1], Math.max(SLOWEST[0], took / said));
  try {
    localStorage.setItem(accountKey(PACE_KEY), String(pace() + (now - pace()) * (now < pace() ? 0.5 : 0.25)));
  } catch {
    /* storage unavailable */
  }
}

/** About how long a job over these frames takes here: a little more than it should. */
export const aboutSecs = (frames: number, ms: number) => Math.ceil((frames * ms * pace() * 1.1) / 1000) + 3;
/** Other programs using more than this of the computer slow a job down enough to say so. */
const BUSY = 0.3;
/** What a computer taken whole by others multiplies the time by, less one. Measured: 103 ms a look by itself, and
 *  240 with others using 72 % of it. */
const SLOWED = 1.8;

/** How long it takes as the computer is now, and with it free when others are using it: the same number if not. */
export function between(secs: number, others: number): [number, number] {
  return others > BUSY ? [Math.ceil(secs / (1 + SLOWED * others)), secs] : [secs, secs];
}
/** What the trial of each file said, to learn from its job. */
const trials = new Map<string, number>();

// ---- What is known ----

export type CutoutState =
  | { state: "ready" }
  /** `progress` is null before it starts; `waiting` says the player has it stopped, and `inLine` another job. */
  | { state: "making"; progress: number | null; secsLeft: number | null; waiting: boolean; inLine: boolean; downloading: boolean }
  | { state: "failed"; error: string }
  | { state: "download"; mb: number };

interface Project {
  sources: Readonly<Record<string, CutoutSource>>;
  /** Asked for what there already is. */
  asked: boolean;
  downloadMb: number;
  making: Readonly<Record<string, CutoutState>>;
  failed: Readonly<Record<string, CutoutState>>;
}
const EMPTY: Project = { sources: {}, asked: false, downloadMb: 0, making: {}, failed: {} };
let projects: Readonly<Record<string, Project>> = {};
let accepted = false;
let retries = 0;
const listeners = new Set<() => void>();
const keyOf = (workspace: string, slug: string) => `${workspace}\n${slug}`;
const projectOf = (workspace: string, slug: string) => projects[keyOf(workspace, slug)] ?? EMPTY;
const changed = () => {
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
function put(workspace: string, slug: string, patch: Partial<Project>) {
  projects = { ...projects, [keyOf(workspace, slug)]: { ...projectOf(workspace, slug), ...patch } };
  changed();
}
const without = <T,>(o: Readonly<Record<string, T>>, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/** Reads what is ready from the disk, where a job of before may have left it. */
export async function refreshCutouts(workspace: string, slug: string): Promise<Project> {
  const r = await askReady(workspace, slug);
  put(workspace, slug, { sources: r.sources, downloadMb: r.downloadMb, asked: true });
  return projectOf(workspace, slug);
}

const wantKey = (w: CutoutWant) => `${w.assetId}\n${w.blocks.join(",")}`;

/** Cuts what one file lacks, telling how it goes. What is finished stays if it's stopped. `waited`: somebody does
 *  nothing else until it's there, so it goes before the work in the background. */
async function make(workspace: string, slug: string, want: CutoutWant, download: boolean, waited: boolean, signal?: AbortSignal): Promise<void> {
  const left = new TimeLeft();
  const say = (s: Partial<Extract<CutoutState, { state: "making" }>>) => {
    const next = { state: "making" as const, progress: null, secsLeft: null, waiting: false, inLine: false, downloading: false, ...s };
    put(workspace, slug, { making: { ...projectOf(workspace, slug).making, [want.assetId]: next } });
  };
  // One that waits for its turn doesn't hide how far the one ahead of it is.
  if (!projectOf(workspace, slug).making[want.assetId]) say({});
  try {
    const source = await toolJob(
      signal,
      (stage, progress) => {
        if (stage === "download") return say({ progress, downloading: true });
        if (stage === IN_LINE) {
          if (progress !== null) left.tell(progress, false);
          return say({ progress, inLine: true });
        }
        const waiting = stage.startsWith("waiting");
        if (stage !== "cutout" && !waiting) return;
        const p = progress ?? 0;
        say({ progress: p, secsLeft: left.tell(p, !waiting), waiting });
      },
      (jobId) => cutoutPrepare(workspace, slug, want.assetId, want.blocks.map((n) => [n * BLOCK_SECS, (n + 1) * BLOCK_SECS]), jobId, download, waited),
    );
    const said = trials.get(`${keyOf(workspace, slug)}\n${want.assetId}`);
    const took = left.whole();
    if (said && took) learnPace(took / want.frames, said, want.frames);
    put(workspace, slug, { sources: { ...projectOf(workspace, slug).sources, [want.assetId]: source }, downloadMb: 0 });
  } catch (e) {
    throw told(e);
  } finally {
    put(workspace, slug, { making: without(projectOf(workspace, slug).making, want.assetId) });
  }
}

/** Keeps the cutouts of the open document ready, one file at a time, and returns the ones there are as
 *  addresses the player's page can load. An edit that asks for nothing else lets the work go on. */
export function useCutouts(workspace: string, slug: string, server: string | null): Readonly<CutoutUrls> {
  const timeline = useTimeline();
  const project = useSyncExternalStore(subscribe, () => projectOf(workspace, slug), () => EMPTY);
  const tries = useSyncExternalStore(subscribe, () => retries, () => retries);
  const needs = !!timeline && timeline.compositions.some((c) => cutoutNeeds(c).length > 0);
  useEffect(() => {
    if (needs && !project.asked) void refreshCutouts(workspace, slug).catch(() => put(workspace, slug, { asked: true }));
  }, [needs, project.asked, workspace, slug]);
  const wants = useMemo(() => (timeline && project.asked ? cutoutWants(timeline, project.sources) : []), [timeline, project.asked, project.sources]);
  const ids = wants.map(wantKey).join("\n\n");
  useEffect(() => {
    if (!ids) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        for (const want of wants) {
          if (stop.signal.aborted) return;
          if (projectOf(workspace, slug).failed[wantKey(want)]) continue;
          try {
            await make(workspace, slug, want, accepted, false, stop.signal);
          } catch (e) {
            if (e instanceof JobCancelled || stop.signal.aborted) return;
            const state: CutoutState = e instanceof CutoutNeedsDownload ? { state: "download", mb: e.mb } : { state: "failed", error: textOf(e) };
            put(workspace, slug, { failed: { ...projectOf(workspace, slug).failed, [wantKey(want)]: state } });
          }
        }
      })();
    }, SETTLE_MS);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `ids` says whether `wants` changed.
  }, [ids, tries, workspace, slug]);
  return useMemo(() => {
    if (!server) return NONE;
    const entries = Object.entries(project.sources);
    return entries.length ? Object.fromEntries(entries.map(([id, s]) => [id, { url: new URL(s.url, server).href, spans: s.spans, width: s.width, height: s.height }])) : NONE;
  }, [project.sources, server]);
}
const NONE: Readonly<CutoutUrls> = {};

const READY: CutoutState = { state: "ready" };
const QUEUED: CutoutState = { state: "making", progress: null, secsLeft: null, waiting: false, inLine: false, downloading: false };

/** How the cutout of some clips is; null when none of them needs one. */
export function stateOf(project: Project, timeline: Timeline, comp: Composition, clips: readonly Clip[]): CutoutState | null {
  const ids = new Set(clips.map((c) => c.id));
  const needs = cutoutNeeds(comp).filter((n) => ids.has(n.clip.id));
  if (!needs.length) return null;
  const lacking = needs.filter((n) => !covered(project.sources[n.clip.assetId], spanOf(n, comp.fps)));
  if (!lacking.length) return READY;
  const assetId = lacking[0].clip.assetId;
  const making = project.making[assetId];
  if (making) return making;
  const want = cutoutWants(timeline, project.sources).find((w) => w.assetId === assetId);
  return (want && project.failed[wantKey(want)]) ?? QUEUED;
}

export function useCutoutState(workspace: string, slug: string, timeline: Timeline, comp: Composition, clips: readonly Clip[]): CutoutState | null {
  const project = useSyncExternalStore(subscribe, () => projectOf(workspace, slug), () => EMPTY);
  return useMemo(() => stateOf(project, timeline, comp, clips), [project, timeline, comp, clips]);
}

/** The megabytes the first one downloads, 0 once they are here; null while it isn't known. */
export function useCutoutDownloadMb(workspace: string, slug: string): number | null {
  const project = useSyncExternalStore(subscribe, () => projectOf(workspace, slug), () => EMPTY);
  useEffect(() => {
    if (!project.asked) void refreshCutouts(workspace, slug).catch(() => put(workspace, slug, { asked: true }));
  }, [project.asked, workspace, slug]);
  return project.asked ? project.downloadMb : null;
}

/** Tries again what failed. */
export function retryCutouts(): void {
  retries++;
  projects = Object.fromEntries(Object.entries(projects).map(([k, p]) => [k, { ...p, failed: {} }]));
  changed();
}

/** The user was told what it weighs and went on. */
export function acceptCutoutDownload(): void {
  if (accepted) return;
  accepted = true;
  retryCutouts();
}

// ---- The trial on one frame ----

export interface CutoutTrial {
  clipId: string;
  /** The picture with only its people; null when there is nobody in it. */
  url: string | null;
  path: string;
  /** Nobody, hardly anybody (far away, in the dark), or well seen. */
  seen: "nobody" | "hardly" | "well";
  /** About how long the whole clip takes on this computer, as busy as it is now. */
  secs: number;
  /** And with nothing else working in it; the same when nothing much is. */
  freeSecs: number;
}
let trial: CutoutTrial | null = null;
export const useCutoutTrial = () => useSyncExternalStore(subscribe, () => trial, () => null);
export function closeCutoutTrial(): void {
  if (!trial) return;
  trial = null;
  changed();
}

/** The frame of the clip under the playhead with only its people, and how long all of it would take. */
export async function tryCutout(workspace: string, slug: string, timeline: Timeline, comp: Composition, clip: PersonClip, playhead: number, signal?: AbortSignal, onDownload?: (progress: number) => void): Promise<CutoutTrial> {
  const at = Math.min(Math.max(0, playhead - clip.from), clip.durationInFrames - 1);
  let r;
  try {
    r = await toolJob(signal, (stage, p) => stage === "download" && onDownload?.(p ?? 0), (jobId) => cutoutTry(workspace, slug, clip.assetId, clip.type === "image" ? 0 : sourceSecs(clip, at, comp.fps), jobId, accepted));
  } catch (e) {
    throw told(e);
  }
  put(workspace, slug, { downloadMb: 0 });
  const only = { ...comp, tracks: [{ id: "t", name: "", kind: "video" as const, clips: [{ ...clip, cutout: { behind: "none" as const } }] }] };
  const frames = cutoutWants({ ...timeline, compositions: [only] }, projectOf(workspace, slug).sources).reduce((n, w) => n + w.frames, 0);
  const each = msPerFrame(r);
  // One made while others worked says nothing of how this computer is.
  if (r.others <= BUSY) trials.set(`${keyOf(workspace, slug)}\n${clip.assetId}`, each);
  else trials.delete(`${keyOf(workspace, slug)}\n${clip.assetId}`);
  const [freeSecs, secs] = clip.type === "image" ? [2, 2] : between(aboutSecs(frames, each), r.others);
  const seen = r.people < NOBODY ? "nobody" : r.people < HARDLY ? "hardly" : "well";
  trial = { clipId: clip.id, url: seen === "nobody" ? null : convertFileSrc(r.output), path: r.output, seen, secs, freeSecs };
  changed();
  return trial;
}

// ---- Exporting ----

/** Everything a composition of the saved project needs of them (all of them with null), made now: an export without one would stop
 *  halfway. The work the editor had started on a file counts, and its progress is this one's too. */
export async function cutoutsForRender(workspace: string, slug: string, compositionId: string | null, signal: AbortSignal | undefined, onProgress: (progress: number, secsLeft: number | null) => void): Promise<void> {
  const timeline = JSON.parse(await readTimeline(workspace, slug)) as Timeline;
  if (!timeline.compositions?.some((c) => (compositionId === null || c.id === compositionId) && cutoutNeeds(c).length)) return;
  const { sources } = await refreshCutouts(workspace, slug);
  const wants = cutoutWants(timeline, sources, compositionId ?? undefined);
  const total = wants.reduce((n, w) => n + w.frames, 0);
  let before = 0;
  for (const want of wants) {
    const tell = () => {
      const s = projectOf(workspace, slug).making[want.assetId];
      if (s?.state === "making" && !s.downloading) onProgress((before + (s.progress ?? 0) * want.frames) / total, wants.length === 1 ? s.secsLeft : null);
    };
    const off = subscribe(tell);
    try {
      await make(workspace, slug, want, accepted, true, signal);
    } finally {
      off();
    }
    before += want.frames;
  }
}

/** The clips of a composition whose background is still to be taken out, for what is only looked at. */
export async function lackingCutouts(workspace: string, slug: string, timeline: Timeline, compositionId: string): Promise<string[]> {
  const comp = timeline.compositions.find((c) => c.id === compositionId);
  if (!comp || !cutoutNeeds(comp).length) return [];
  const { sources } = await refreshCutouts(workspace, slug);
  return [...new Set(cutoutNeeds(comp).filter((n) => !covered(sources[n.clip.assetId], spanOf(n, comp.fps))).map((n) => n.clip.id))];
}

export function resetCutoutsForTests(): void {
  projects = {};
  accepted = false;
  trial = null;
  trials.clear();
  retryCutouts();
}
export { hasPeople };
