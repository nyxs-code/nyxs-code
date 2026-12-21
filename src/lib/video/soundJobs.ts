// The work of the "Improve the sound" section, kept outside it so it goes on when another clip is
// selected. The document changes once, at the end, as one step to undo: stopping it halfway leaves
// nothing behind.

import { useSyncExternalStore } from "react";
import { applySounds, improveSounds, SoundCancelled, SoundNeedsDownload, type SoundClip, type SoundProgress, type SoundWish } from "./clipSound";
import { rememberSounds, soundDownloadAccepted } from "./soundSources";
import { getTimelineState, timelineActions } from "./timelineStore";

export interface ImproveJob {
  id: number;
  clipIds: string[];
  wish: SoundWish;
  progress: SoundProgress;
}

/** How the last work on a clip ended, when there is something to say. */
export interface ImproveEnd {
  error?: string;
  /** Its volume stays as it was: there is nothing to hear in it. */
  quiet?: boolean;
  /** It needs the voice cleaner, which weighs this many MB; `again` is the work to do once it's accepted. */
  download?: { mb: number; again: () => void };
}

interface State {
  jobs: readonly ImproveJob[];
  ends: Readonly<Record<string, ImproveEnd>>;
  /** The clip heard as it came, with "Before" chosen. */
  original: string | null;
}

let state: State = { jobs: [], ends: {}, original: null };
const running = new Map<number, AbortController>();
const listeners = new Set<() => void>();
let seq = 0;

const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  for (const l of [...listeners]) l();
};
const without = (ends: State["ends"], ids: string[]) => Object.fromEntries(Object.entries(ends).filter(([id]) => !ids.includes(id)));

export function subscribeSoundJobs(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

/** Only when "Before" or "After" is chosen: a job tells its progress many times a second. */
export function subscribeOriginal(l: () => void): () => void {
  let before = state.original;
  return subscribeSoundJobs(() => {
    if (state.original === before) return;
    before = state.original;
    l();
  });
}

export const soundJobsNow = (): readonly ImproveJob[] => state.jobs;
export const useSoundJobs = (): State => useSyncExternalStore(subscribeSoundJobs, () => state, () => state);

/** The clip the player plays as it came, if any. */
export const originalClip = (): string | null => state.original;

export function hearOriginal(clipId: string | null): void {
  if (state.original !== clipId) set({ original: clipId });
}

/** Starts the work on these clips; several can be asked for, and the computer does them in turn. */
export async function startImprove(workspace: string, slug: string, compId: string, clips: SoundClip[], fps: number, wish: SoundWish): Promise<void> {
  if (!clips.length) return;
  const id = ++seq;
  const clipIds = clips.map((c) => c.id);
  const abort = new AbortController();
  running.set(id, abort);
  set({
    jobs: [...state.jobs, { id, clipIds, wish, progress: { stage: "waiting", progress: null, clip: 1, clips: clips.length } }],
    ends: without(state.ends, clipIds),
    original: null,
  });
  let ends: State["ends"] = {};
  try {
    const changes = await improveSounds(workspace, slug, clips, fps, wish, {
      signal: abort.signal,
      download: soundDownloadAccepted(),
      onProgress: (progress) => set({ jobs: state.jobs.map((j) => (j.id === id ? { ...j, progress } : j)) }),
    });
    for (const c of changes) rememberSounds(workspace, slug, c.files);
    const open = getTimelineState().project;
    if (open?.workspace === workspace && open.slug === slug) timelineActions.apply((tl) => applySounds(tl, compId, changes));
    ends = Object.fromEntries(changes.filter((c) => c.quiet).map((c) => [c.clipId, { quiet: true }]));
  } catch (e) {
    if (e instanceof SoundNeedsDownload) {
      const download = { mb: e.mb, again: () => void startImprove(workspace, slug, compId, clips, fps, wish) };
      ends = { [clipIds[0]]: { download } };
    } else if (!(e instanceof SoundCancelled)) {
      const error = e instanceof Error ? e.message : String(e);
      ends = Object.fromEntries(clipIds.map((clip) => [clip, { error }]));
    }
  } finally {
    running.delete(id);
    set({ jobs: state.jobs.filter((j) => j.id !== id), ends: { ...state.ends, ...ends } });
  }
}

/** The user doesn't want the download now. */
export function forgetEnd(clipId: string): void {
  set({ ends: without(state.ends, [clipId]) });
}

export function cancelImprove(id: number): void {
  running.get(id)?.abort();
}

export function resetSoundJobsForTests(): void {
  for (const a of running.values()) a.abort();
  running.clear();
  state = { jobs: [], ends: {}, original: null };
}
