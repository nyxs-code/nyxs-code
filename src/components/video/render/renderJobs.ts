import { useSyncExternalStore } from "react";
import { onRenderProgress, openOutput, render, renderCancel, still, type RenderNotice, type RenderOptions, type RenderProgress } from "@/lib/video/videoApi";
import { moveExport } from "@/lib/video/videoStorage";
import { loudness, type LoudnessResult } from "@/lib/video/sfxTool";
import { SoundCancelled } from "@/lib/video/clipSound";
import { acceptCutoutDownload, CutoutNeedsDownload, cutoutsForRender } from "@/lib/video/cutoutJobs";
import { soundsForRender } from "@/lib/video/soundSources";
import { getVideoSettings } from "@/lib/video/videoSettings";

/** `sound`: the clips' own sound is being prepared, before the render itself. */
export type RenderStage = RenderProgress["stage"] | "queued" | "sound" | "cutout";

/** What Settings › Export asks of a finished export of the dialog: where it goes and whether the
 *  file manager shows it. */
export interface ExportAfter {
  /** A folder outside the video: the file moves there once it's done (and leveled). */
  folder?: string | null;
  reveal?: boolean;
}

/** One render in the queue, as the panel shows it. */
export interface RenderJob {
  /** The backend's render id; a local id until the backend answers (and for stills). */
  id: string;
  workspace: string;
  slug: string;
  label: string;
  outputName: string;
  stage: RenderStage;
  progress: number;
  renderedFrames: number;
  totalFrames: number;
  etaSecs?: number;
  /** When it began getting ready to draw; only until its first frame, with nothing to count yet. */
  preparingSince?: number;
  /** What it's waiting for then is the graphics card, building the project's shaders. */
  preparingGraphics?: boolean;
  encoder?: string;
  notices?: RenderNotice[];
  outputPath?: string;
  /** The render asked for the mix at -14 LUFS; `leveling` while the loudness task runs. */
  normalize?: boolean;
  leveling?: boolean;
  loudness?: LoudnessResult;
  loudnessError?: string;
  error?: string;
  /** It stopped because what finds the people isn't here: what it weighs, for the user to say yes. */
  downloadMb?: number;
  after?: ExportAfter;
  /** `after` was carried out (or tried). */
  delivered?: boolean;
  /** And it's over: `outputPath` is where the file is now. */
  arrived?: boolean;
  /** Why it stayed in the video's folder instead of the one Settings chose. */
  moveError?: string;
  startedAt: number;
}

let jobs: RenderJob[] = [];
const listeners = new Set<() => void>();
let listening = false;
/** Events for a render id the queue doesn't know yet (`render()` hasn't answered). */
const early = new Map<string, Partial<RenderJob>>();

function emit() {
  for (const l of [...listeners]) l();
}

function patch(id: string, p: Partial<RenderJob>) {
  let changed = false;
  jobs = jobs.map((j) => {
    if (j.id !== id) return j;
    changed = true;
    return { ...j, ...p };
  });
  if (changed) emit();
}

/** Progress events for every render of the app: one listener, attached on first use. */
function ensureListening() {
  if (listening) return;
  listening = true;
  void onRenderProgress((e) => {
    const before = jobs.find((j) => j.id === e.renderId) ?? early.get(e.renderId);
    const preparing = e.stage === "rendering" && e.renderedFrames === 0;
    const p: Partial<RenderJob> = {
      stage: e.stage,
      progress: e.progress,
      renderedFrames: e.renderedFrames,
      totalFrames: e.totalFrames,
      etaSecs: e.etaSecs ?? undefined,
      preparingSince: preparing ? (before?.preparingSince ?? Date.now()) : undefined,
      preparingGraphics: preparing && e.graphics === "gpu" && e.webgl === true,
      encoder: e.encoder ?? undefined,
      notices: e.notices,
      outputPath: e.outputPath ?? undefined,
      error: e.error ?? undefined,
    };
    if (jobs.some((j) => j.id === e.renderId)) {
      patch(e.renderId, p);
      if (e.stage === "done") void finishRender(e.renderId);
    } else early.set(e.renderId, { ...early.get(e.renderId), ...p });
  }).catch(() => {
    listening = false;
  });
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

/** The renders started from the panel during this run of the app, newest first. */
export function useRenderJobs(): RenderJob[] {
  return useSyncExternalStore(subscribe, () => jobs, () => jobs);
}

export function isRenderActive(job: RenderJob): boolean {
  return job.stage === "queued" || job.stage === "sound" || job.stage === "cutout" || job.stage === "bundling" || job.stage === "rendering" || job.stage === "encoding";
}

/** A finished render that asked for -14 LUFS is leveled in place by the same task the loudness
 *  tool uses; the job keeps what was measured before and after. */
async function levelRender(id: string) {
  const job = jobs.find((j) => j.id === id);
  if (!job?.normalize || job.leveling || job.loudness) return;
  patch(id, { leveling: true });
  try {
    // The file the render wrote ("out/name.mp4"): the output name alone has no extension and
    // isn't found, and a draft lives in drafts/.
    const file = job.outputPath ? job.outputPath.split(/[\\/]/).slice(-2).join("/") : job.outputName;
    const r = await loudness(job.workspace, job.slug, { file, targetLufs: -14 });
    patch(id, { leveling: false, loudness: r, outputPath: r.path });
  } catch (e) {
    patch(id, { leveling: false, loudnessError: e instanceof Error ? e.message : String(e) });
  }
}

/** What Settings › Export says to do with a finished file, as it is now. */
export function settingsAfter(): ExportAfter {
  const { exportFolder, exportReveal } = getVideoSettings();
  return { folder: exportFolder, reveal: exportReveal };
}

/** Takes a finished file where it goes, and shows it if asked: where it is now, and why it couldn't move. */
export async function deliverFile(workspace: string, slug: string, file: string, after: ExportAfter): Promise<{ path: string; error?: string }> {
  let path = file;
  let error: string | undefined;
  if (after.folder) {
    try {
      path = await moveExport(workspace, slug, file, after.folder);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  if (after.reveal) void openOutput(path).catch(() => {});
  return { path, error };
}

/** A finished file goes where Settings › Export says, after its leveling. */
async function deliver(id: string) {
  const job = jobs.find((j) => j.id === id);
  if (!job?.after || job.delivered || !job.outputPath) return;
  patch(id, { delivered: true });
  const { path, error } = await deliverFile(job.workspace, job.slug, job.outputPath, job.after);
  patch(id, { outputPath: path, moveError: error, arrived: true });
}

async function finishRender(id: string) {
  await levelRender(id);
  await deliver(id);
}

/** The renders of this run of the app, for a caller outside React. */
export function getRenderJobs(): RenderJob[] {
  return jobs;
}

/** What stops the sound and the cutouts a render waits for, by the render's local id. */
const preparing = new Map<string, AbortController>();

/** The render's clips with a background to take out or a sound of their own get it first: a render never
 *  goes out without them. */
async function prepareClips(id: string, workspace: string, slug: string, compositionId: string, muted: boolean, signal?: AbortSignal): Promise<void> {
  const abort = new AbortController();
  preparing.set(id, abort);
  const stop = () => abort.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    await cutoutsForRender(workspace, slug, compositionId, abort.signal, (progress, etaSecs) => patch(id, { stage: "cutout", progress, etaSecs: etaSecs ?? undefined }));
    patch(id, { etaSecs: undefined });
    if (!muted) await soundsForRender(workspace, slug, compositionId, abort.signal, (_stage, progress) => patch(id, { stage: "sound", progress: progress ?? 0 }));
  } finally {
    signal?.removeEventListener("abort", stop);
    preparing.delete(id);
  }
}

/** How to start again a render that stopped to ask, by its id. */
const asking = new Map<string, () => Promise<unknown>>();

function failed(id: string, e: unknown, again: () => Promise<unknown>) {
  if (e instanceof CutoutNeedsDownload) asking.set(id, again);
  patch(id, { stage: "error", error: e instanceof Error ? e.message : String(e), downloadMb: e instanceof CutoutNeedsDownload ? e.mb : undefined });
}

/** The user said yes to the download a render stopped for: it starts again. */
export function downloadAndRender(id: string): void {
  const again = asking.get(id);
  if (!again) return;
  asking.delete(id);
  acceptCutoutDownload();
  jobs = jobs.filter((j) => j.id !== id);
  void again().catch(() => {});
}

/** Resolves with the render's id (the backend's) once it started; with the local one, its job
 *  cancelled, when the user (or `signal`, the agent's turn) stopped it while its clips were being prepared. */
export async function startRender(workspace: string, slug: string, label: string, opts: RenderOptions, signal?: AbortSignal, after?: ExportAfter): Promise<string> {
  ensureListening();
  const localId = `local-${Date.now().toString(36)}`;
  jobs = [
    { id: localId, workspace, slug, label, outputName: opts.outputName, normalize: opts.normalize, after, stage: "queued", progress: 0, renderedFrames: 0, totalFrames: 0, startedAt: Date.now() },
    ...jobs,
  ];
  emit();
  try {
    await prepareClips(localId, workspace, slug, opts.compositionId, !!opts.muted, signal);
    const renderId = await render(workspace, slug, opts);
    // Progress may have arrived for the real id before this answer, its end too.
    const before = early.get(renderId);
    patch(localId, { id: renderId, ...before });
    early.delete(renderId);
    if (before?.stage === "done") void finishRender(renderId);
    return renderId;
  } catch (e) {
    if (e instanceof SoundCancelled) {
      patch(localId, { stage: "cancelled" });
      return localId;
    }
    failed(localId, e, () => startRender(workspace, slug, label, opts, signal, after));
    throw e;
  }
}

/** A single PNG of one frame: the "PNG frame" format of the render dialog. */
export async function startStill(workspace: string, slug: string, label: string, compositionId: string, frame: number, outputName: string, after?: ExportAfter): Promise<void> {
  const localId = `still-${Date.now().toString(36)}`;
  jobs = [
    { id: localId, workspace, slug, label, outputName, after, stage: "rendering", progress: 0, renderedFrames: 0, totalFrames: 1, startedAt: Date.now() },
    ...jobs,
  ];
  emit();
  try {
    await prepareClips(localId, workspace, slug, compositionId, true);
    patch(localId, { stage: "rendering", progress: 0 });
    const path = await still(workspace, slug, compositionId, frame, outputName);
    patch(localId, { stage: "done", progress: 1, renderedFrames: 1, outputPath: path });
    await deliver(localId);
  } catch (e) {
    if (e instanceof SoundCancelled) return patch(localId, { stage: "cancelled" });
    failed(localId, e, () => startStill(workspace, slug, label, compositionId, frame, outputName, after));
    throw e;
  }
}

export async function cancelRender(id: string): Promise<void> {
  if (id.startsWith("local-") || id.startsWith("still-")) {
    preparing.get(id)?.abort();
    patch(id, { stage: "cancelled" });
    return;
  }
  await renderCancel(id);
  // The backend confirms with a "cancelled" event; mark it now so the button reacts at once.
  patch(id, { stage: "cancelled" });
}

export function clearFinished(): void {
  jobs = jobs.filter(isRenderActive);
  asking.clear();
  emit();
}
