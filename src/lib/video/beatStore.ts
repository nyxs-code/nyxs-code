// The beats of the open project's songs: asked for once per file, for the marks over the clips, for the
// magnet and for the "Cut to the beat" panel.

import { useEffect, useSyncExternalStore } from "react";
import { beatsOfClip, beatsThatFit, isSongClip, type SongBeats } from "./beats";
import type { Composition } from "./timelineSchema";
import { getTimelineState } from "./timelineStore";
import { IN_LINE, JobCancelled, toolJob } from "./toolJob";
import { findBeats } from "./videoApi";

/** The beat finder isn't on this computer yet. It's only downloaded once the user knows what it weighs. */
export class BeatsNeedDownload extends Error {
  readonly mb: number;
  constructor(mb: number) {
    super(`The beat finder isn't on this computer (${mb} MB to download).`);
    this.name = "BeatsNeedDownload";
    this.mb = mb;
  }
}

/** Looking for a song's beats, or how that ended. */
export interface BeatSearch {
  stage: "waiting" | "download" | "beats";
  progress: number | null;
}

const songs = new Map<string, SongBeats>();
const searches = new Map<string, { abort: AbortController; search: BeatSearch; done: Promise<SongBeats> }>();
/** Not asked again by itself until the project opens again. */
const gaveUp = new Set<string>();
const listeners = new Set<() => void>();
const keyOf = (workspace: string, slug: string, assetId: string) => `${workspace}\n${slug}\n${assetId}`;
const changed = () => {
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const knownSong = (workspace: string, slug: string, assetId: string): SongBeats | null => songs.get(keyOf(workspace, slug, assetId)) ?? null;

/** The beats somebody already found, in this session or before. */
export async function keptSong(workspace: string, slug: string, assetId: string): Promise<SongBeats | null> {
  const known = knownSong(workspace, slug, assetId);
  if (known) return known;
  const song = await findBeats(workspace, slug, assetId, { by: "any", onlyKept: true, jobId: "" });
  if (song) {
    songs.set(keyOf(workspace, slug, assetId), song);
    changed();
  }
  return song;
}

/** Looks for the beats of a song in the background. Asked again for the same one, it's the same search. */
export function searchSong(workspace: string, slug: string, assetId: string, opts: { by: "network" | "ear" | "any"; download?: boolean; signal?: AbortSignal; onProgress?: (s: BeatSearch) => void }): Promise<SongBeats> {
  const key = keyOf(workspace, slug, assetId);
  const running = searches.get(key);
  if (running) return running.done;
  const abort = new AbortController();
  opts.signal?.addEventListener("abort", () => abort.abort(), { once: true });
  const tell = (stage: string, progress: number | null) => {
    const mine = searches.get(key);
    if (!mine || mine.abort !== abort) return;
    mine.search = { stage: stage === "download" ? "download" : stage === IN_LINE ? "waiting" : "beats", progress };
    opts.onProgress?.(mine.search);
    changed();
  };
  const done = toolJob(abort.signal, tell, (jobId) => findBeats(workspace, slug, assetId, { by: opts.by, download: opts.download, jobId }))
    .then((song) => {
      if (!song) throw new Error("The song has no beats kept.");
      songs.set(key, song);
      return song;
    })
    .catch((e: unknown) => {
      const mb = /beat finder isn't on this computer \((\d+) MB/.exec(e instanceof Error ? e.message : String(e))?.[1];
      throw mb ? new BeatsNeedDownload(Number(mb)) : e;
    })
    .finally(() => {
      searches.delete(key);
      changed();
    });
  searches.set(key, { abort, search: { stage: "waiting", progress: null }, done });
  changed();
  return done;
}

export function cancelSearch(workspace: string, slug: string, assetId: string): void {
  searches.get(keyOf(workspace, slug, assetId))?.abort.abort();
}

/** The searches going on in a project. */
export function songSearches(workspace: string, slug: string): { assetId: string; search: BeatSearch }[] {
  const mine = keyOf(workspace, slug, "");
  return [...searches].filter(([key]) => key.startsWith(mine)).map(([key, s]) => ({ assetId: key.slice(mine.length), search: s.search }));
}

export function useSong(workspace: string, slug: string, assetId: string | null): { song: SongBeats | null; search: BeatSearch | null } {
  const key = assetId ? keyOf(workspace, slug, assetId) : "";
  const song = useSyncExternalStore(subscribe, () => songs.get(key) ?? null, () => null);
  const search = useSyncExternalStore(subscribe, () => searches.get(key)?.search ?? null, () => null);
  return { song, search };
}

/** The song of a clip that shows its beats: one opened on another computer is listened to here, with
 *  what there is, without asking for anything. */
export function useShownSong(project: { workspace: string; slug: string } | null, assetId: string): SongBeats | null {
  const workspace = project?.workspace ?? "";
  const slug = project?.slug ?? "";
  const { song } = useSong(workspace, slug, assetId);
  useEffect(() => {
    const key = keyOf(workspace, slug, assetId);
    if (!slug || song || gaveUp.has(key)) return;
    searchSong(workspace, slug, assetId, { by: "any" }).catch((e: unknown) => {
      if (!(e instanceof JobCancelled)) gaveUp.add(key);
    });
  }, [workspace, slug, assetId, song]);
  return song;
}

/** The frames the magnet pulls to: the beats on show at this zoom, but not those of a clip being moved. */
export function beatSnapFrames(comp: Composition, exclude: ReadonlySet<string>): number[] {
  const { project, zoom } = getTimelineState();
  if (!project) return [];
  return comp.tracks.flatMap((t) =>
    t.clips.flatMap((c) => {
      if (!isSongClip(c) || !c.beats || exclude.has(c.id)) return [];
      const song = knownSong(project.workspace, project.slug, c.assetId);
      return song ? beatsThatFit(beatsOfClip(c, song, comp.fps), zoom).map((b) => Math.round(b.frame)) : [];
    }),
  );
}

export function resetBeatsForTests(): void {
  for (const s of searches.values()) s.abort.abort();
  songs.clear();
  searches.clear();
  gaveUp.clear();
}
