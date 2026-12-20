// The sounds the app made for the open project's clips (src-tauri/src/video/sound.rs), kept ready while
// the user edits. A clip plays its original until its own is there; a render waits for it.

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { soundKey, soundSpan, type Timeline } from "./timelineSchema";
import { isSoundClip, SoundCancelled, soundDocument, soundJob, SoundNeedsDownload, type SoundClip, type SoundStage } from "./clipSound";
import { useTimeline } from "./timelineStore";
import { prepareSounds, readTimeline, type SoundFiles } from "./videoApi";

/** By asset id and `soundKey`, as the engine takes them. */
export type SoundUrls = Record<string, Record<string, { url: string; spans: [number, number][] }>>;

/** One sound to have ready: a file, what is done to it and the seconds of it that are played. */
interface Want {
  id: string;
  clip: SoundClip;
  fps: number;
  span: [number, number];
}

/** A slider being dragged asks for a new one at every step: only where it stops is made. */
const SETTLE_MS = 350;

let files: Readonly<Record<string, SoundFiles>> = {};
let failed: Readonly<Record<string, SoundState>> = {};
let downloadAccepted = false;
let retries = 0;
const listeners = new Set<() => void>();
const projectKey = (workspace: string, slug: string) => `${workspace}\n${slug}`;
const changed = () => {
  for (const l of [...listeners]) l();
};

export function subscribeSounds(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

export function rememberSounds(workspace: string, slug: string, made: SoundFiles): void {
  const key = projectKey(workspace, slug);
  const before = files[key] ?? {};
  const next: SoundFiles = { ...before };
  for (const [asset, byKey] of Object.entries(made)) next[asset] = { ...next[asset], ...byKey };
  files = { ...files, [key]: next };
  changed();
}

/** The project's sounds as addresses the player's page can load. */
export function soundUrls(workspace: string, slug: string): SoundUrls {
  const out: SoundUrls = {};
  for (const [asset, byKey] of Object.entries(files[projectKey(workspace, slug)] ?? {})) {
    out[asset] = Object.fromEntries(Object.entries(byKey).map(([key, s]) => [key, { url: convertFileSrc(s.path), spans: s.spans }]));
  }
  return out;
}

function has(workspace: string, slug: string, want: Want): boolean {
  const key = soundKey(want.clip);
  const file = key && files[projectKey(workspace, slug)]?.[want.clip.assetId]?.[key];
  return !!file && file.spans.some(([a, b]) => a <= want.span[0] && b >= want.span[1]);
}

/** What the document needs, each once, in the order it plays. */
export function soundWants(timeline: Timeline): Want[] {
  const out = new Map<string, Want>();
  for (const comp of timeline.compositions) {
    for (const track of comp.tracks) {
      if (track.muted || track.hidden) continue;
      for (const clip of [...track.clips].sort((a, b) => a.from - b.from)) {
        if (!isSoundClip(clip) || clip.volume === 0) continue;
        const key = soundKey(clip);
        if (!key) continue;
        const span = soundSpan(clip, comp.fps);
        const id = `${clip.assetId}\n${key}\n${span.join("-")}`;
        if (!out.has(id)) out.set(id, { id, clip, fps: comp.fps, span });
      }
    }
  }
  return [...out.values()];
}

const failKey = (workspace: string, slug: string, id: string) => `${projectKey(workspace, slug)}\n${id}`;

/** Keeps the sounds of the open document ready, one at a time. An edit that changes none of them lets the
 *  work go on; one that does stops it, and what was already cleaned stays kept. */
export function useClipSounds(workspace: string, slug: string): void {
  const timeline = useTimeline();
  const tries = useSyncExternalStore(subscribeSounds, () => retries, () => retries);
  const wants = useMemo(() => (timeline ? soundWants(timeline) : []), [timeline]);
  const ids = wants.map((w) => w.id).join("\n\n");
  useEffect(() => {
    if (!ids) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        for (const want of wants) {
          if (stop.signal.aborted) return;
          const fail = failKey(workspace, slug, want.id);
          if (has(workspace, slug, want) || failed[fail]) continue;
          try {
            rememberSounds(workspace, slug, await soundJob(stop.signal, undefined, (jobId) => prepareSounds(workspace, slug, soundDocument([want.clip], want.fps), null, jobId, downloadAccepted)));
          } catch (e) {
            if (e instanceof SoundCancelled) return;
            // Told in the clip's section, and not tried again until something changes or the user asks.
            failed = { ...failed, [fail]: e instanceof SoundNeedsDownload ? { state: "download", mb: e.mb } : { state: "failed", error: e instanceof Error ? e.message : String(e) } };
            changed();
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
}

/** `download`: it needs the voice cleaner, which isn't on this computer and weighs `mb`. */
export type SoundState = { state: "ready" } | { state: "preparing" } | { state: "failed"; error: string } | { state: "download"; mb: number };

const READY: SoundState = { state: "ready" };
const PREPARING: SoundState = { state: "preparing" };

/** How a clip's own sound is; null for a clip that plays its file as it is. */
export function useClipSoundState(workspace: string, slug: string, clip: SoundClip, fps: number): SoundState | null {
  const read = (): SoundState | null => {
    const key = soundKey(clip);
    if (!key) return null;
    const span = soundSpan(clip, fps);
    const want = { id: `${clip.assetId}\n${key}\n${span.join("-")}`, clip, fps, span };
    if (has(workspace, slug, want)) return READY;
    return failed[failKey(workspace, slug, want.id)] ?? PREPARING;
  };
  return useSyncExternalStore(subscribeSounds, read, read);
}

/** Tries again what failed. */
export function retrySounds(): void {
  retries++;
  failed = {};
  changed();
}

/** The user knows what the voice cleaner weighs and wants it. What was waiting for it goes on. */
export function acceptSoundDownload(): void {
  downloadAccepted = true;
  retrySounds();
}

export const soundDownloadAccepted = (): boolean => downloadAccepted;

/** Every sound a render of the saved project needs, before it starts: with its progress here, and
 *  without one it would go out wrong. */
export async function soundsForRender(workspace: string, slug: string, compositionId: string, signal: AbortSignal, onProgress: (stage: SoundStage, progress: number | null) => void): Promise<void> {
  const timeline = JSON.parse(await readTimeline(workspace, slug)) as Timeline;
  const only = { ...timeline, compositions: (timeline.compositions ?? []).filter((c) => c.id === compositionId) };
  if (!soundWants(only).length) return;
  rememberSounds(workspace, slug, await soundJob(signal, onProgress, (jobId) => prepareSounds(workspace, slug, only, compositionId, jobId, downloadAccepted)));
}

export function resetSoundsForTests(): void {
  files = {};
  downloadAccepted = false;
  retrySounds();
}
