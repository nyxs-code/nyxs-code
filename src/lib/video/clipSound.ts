// What a clip's sound can be given: its voice without the noise behind it, and the volume every clip
// shares. The editor's "Improve the sound" section and the agent's `improve_sound` go through here, so
// the same wish gives the same clip. The work itself is src-tauri/src/video/sound.rs.

import { isMusic } from "@/components/video/timeline/geometry";
import { soundSpan, type Clip, type ClipSound, type Composition, type Timeline } from "./timelineSchema";
import { locateClip, updateClip } from "./timelineOps";
import { cancelTool, measureSound, onToolProgress, prepareSounds, type SoundFiles } from "./videoApi";

export type SoundClip = Extract<Clip, { type: "video" | "audio" }>;

/** How much of the noise goes when nobody says: a little of the room left sounds more natural. */
export const DEFAULT_CLEAN = 0.85;
/** A shorter clip is measured with what is around it in its file. */
const MEASURE_MIN_SECS = 3;

export function isSoundClip(clip: Clip): clip is SoundClip {
  return clip.type === "video" || clip.type === "audio";
}

/** Whether a clip's sound can be improved: not a music bed, which cleaning would erase and a voice's
 *  volume would make too loud. */
export function canImprove(clip: Clip): clip is SoundClip {
  return isSoundClip(clip) && !isMusic(clip);
}

/** What to leave a clip with; a part that isn't said stays as it is. */
export interface SoundWish {
  /** 0 to 1; 0 turns it off. */
  clean?: number;
  /** At the volume every clip shares, or at its own. */
  level?: boolean;
}

export type SoundStage = "waiting" | "download" | "clean" | "measure" | "mix";

export interface SoundProgress {
  stage: SoundStage;
  progress: number | null;
  /** Which of the clips it's on, from 1. */
  clip: number;
  clips: number;
}

export interface SoundChange {
  clipId: string;
  assetId: string;
  sound: ClipSound | undefined;
  /** It was to be leveled and there is nothing to hear in it. */
  quiet: boolean;
  /** Its sound, already made. */
  files: SoundFiles;
}

export class SoundCancelled extends Error {
  constructor() {
    super("Cancelled.");
    this.name = "SoundCancelled";
  }
}

/** The voice cleaner isn't on this computer yet. It's only downloaded once the user knows what it weighs. */
export class SoundNeedsDownload extends Error {
  readonly mb: number;
  constructor(mb: number) {
    super(`The voice cleaner isn't on this computer (${mb} MB to download).`);
    this.name = "SoundNeedsDownload";
    this.mb = mb;
  }
}

function told(e: unknown): unknown {
  const mb = /voice cleaner isn't on this computer \((\d+) MB/.exec(e instanceof Error ? e.message : String(e))?.[1];
  return mb ? new SoundNeedsDownload(Number(mb)) : e;
}

const STAGES: readonly string[] = ["download", "clean", "measure", "mix"];
const round = (v: number, by: number) => Math.round(v * by) / by;

/** The fields of a clip that say what sound it needs, as a document of its own for the backend. */
export function soundDocument(clips: readonly SoundClip[], fps: number): unknown {
  const bare = clips.map((c) => ({
    type: c.type,
    assetId: c.assetId,
    trimStart: c.trimStart,
    durationInFrames: c.durationInFrames,
    ...(c.type === "video" && c.playbackRate !== undefined ? { playbackRate: c.playbackRate } : {}),
    ...(c.type === "video" && c.speedCurve ? { speedCurve: c.speedCurve } : {}),
    ...(c.pan !== undefined ? { pan: c.pan } : {}),
    ...(c.sound ? { sound: c.sound } : {}),
  }));
  return { compositions: [{ id: "sound", fps, tracks: [{ clips: bare }] }] };
}

function measuredSpan(clip: SoundClip, fps: number): [number, number] {
  const [from, to] = soundSpan(clip, fps);
  const missing = MEASURE_MIN_SECS - (to - from);
  if (missing <= 0) return [from, to];
  const start = Math.max(0, from - missing / 2);
  return [start, start + MEASURE_MIN_SECS];
}

let seq = 0;

/** Runs sound work under one job id: its progress arrives at `tell`, and the signal stops it. */
export async function soundJob<T>(signal: AbortSignal | undefined, tell: ((stage: SoundStage, progress: number | null) => void) | undefined, run: (jobId: string, check: () => void) => Promise<T>): Promise<T> {
  const jobId = `sound-${Date.now().toString(36)}-${++seq}`;
  const check = () => {
    if (signal?.aborted) throw new SoundCancelled();
  };
  check();
  const off = tell
    ? await onToolProgress((p) => {
        if (p.jobId === jobId && STAGES.includes(p.stage)) tell(p.stage as SoundStage, p.progress ?? null);
      }).catch(() => () => undefined)
    : () => undefined;
  const stop = () => void cancelTool(jobId).catch(() => undefined);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    return await run(jobId, check);
  } catch (e) {
    check();
    throw told(e);
  } finally {
    signal?.removeEventListener("abort", stop);
    off();
  }
}

/** What each clip is left with, measured and with its sound already made, so the change plays at once
 *  when it's applied. Nothing is edited here. */
export async function improveSounds(
  workspace: string,
  slug: string,
  clips: readonly SoundClip[],
  fps: number,
  wish: SoundWish,
  { signal, onProgress, download = false }: { signal?: AbortSignal; onProgress?: (p: SoundProgress) => void; download?: boolean } = {},
): Promise<SoundChange[]> {
  const out: SoundChange[] = [];
  let at = 0;
  const tell = (stage: SoundStage, progress: number | null) => onProgress?.({ stage, progress, clip: at + 1, clips: clips.length });
  return soundJob(signal, tell, async (jobId, check) => {
    for (; at < clips.length; at++) {
      check();
      const clip = clips[at];
      tell("waiting", null);
      const clean = round(Math.min(1, Math.max(0, wish.clean ?? clip.sound?.clean ?? 0)), 100);
      const level = wish.level ?? clip.sound?.gainDb !== undefined;
      const sound: ClipSound = clean > 0 ? { clean } : {};
      let quiet = false;
      if (level) {
        // Of the whole clean voice, not of what is left of the noise: moving the amount doesn't move the volume.
        const heard = await measureSound(workspace, slug, clip.assetId, measuredSpan(clip, fps), clean > 0, jobId, download);
        if (heard.gainDb === null) quiet = true;
        else sound.gainDb = heard.gainDb;
      }
      const given = Object.keys(sound).length ? sound : undefined;
      check();
      const files = await prepareSounds(workspace, slug, soundDocument([{ ...clip, sound: given }], fps), null, jobId, download);
      out.push({ clipId: clip.id, assetId: clip.assetId, sound: given, quiet, files });
    }
    check();
    return out;
  });
}

/** The changes in the document. A clip that went away meanwhile, or plays another file now, is left alone. */
export function applySounds(tl: Timeline, compId: string, changes: readonly SoundChange[]): Timeline {
  let next = tl;
  for (const change of changes) {
    const comp = next.compositions.find((c) => c.id === compId);
    const clip = comp && locateClip(comp, change.clipId)?.clip;
    if (clip && isSoundClip(clip) && clip.assetId === change.assetId) next = updateClip(next, compId, clip.id, { sound: change.sound });
  }
  return next;
}

/** The `sound` a clip keeps when its file is replaced by another: the same wishes, with the volume
 *  measured on the new file. `clip` is the clip as it will be, with the new `assetId` and trim, once
 *  that asset is in the saved timeline. */
export async function relevelSound(workspace: string, slug: string, clip: SoundClip, fps: number, signal?: AbortSignal): Promise<ClipSound | undefined> {
  if (clip.sound?.gainDb === undefined) return clip.sound;
  const [change] = await improveSounds(workspace, slug, [clip], fps, {}, { signal });
  return change.sound;
}

/** The clips of a clip's track that can be improved along with it. */
export function trackOf(comp: Composition, clipId: string): { name: string; clips: SoundClip[] } | null {
  const track = comp.tracks.find((t) => t.clips.some((c) => c.id === clipId));
  return track ? { name: track.name, clips: track.locked ? [] : track.clips.filter(canImprove) } : null;
}
