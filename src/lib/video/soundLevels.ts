// How loud the open project's music is along it, for the clips that move with it: asked for once per file
// (src-tauri/src/video/level.rs keeps it) and handed to the player. Until it's there those clips stand still; a
// render waits for it.

import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { SoundLevel, SoundLevels } from "./motionLook";
import { followedSounds, followsMusic, type Timeline } from "./timelineSchema";
import { useTimeline } from "./timelineStore";
import { JobCancelled, toolJob } from "./toolJob";
import { soundLevel } from "./videoApi";

const NONE: SoundLevels = {};
/** By project. A new object on every change, and each level the same one for good: the player reads it once. */
let known: Readonly<Record<string, SoundLevels>> = {};
const asked = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
/** The project on screen, for the curtain's second player. */
let open = "";
const projectKey = (workspace: string, slug: string) => `${workspace}\n${slug}`;

/** The files the moving clips of a document go with. */
export function levelAssets(timeline: Timeline): string[] {
  const out = new Set<string>();
  for (const comp of timeline.compositions) {
    for (const track of comp.tracks) {
      for (const clip of track.clips) {
        if (followsMusic(clip)) for (const h of followedSounds(comp, clip.motion?.loop?.sound)) out.add(h.clip.assetId);
      }
    }
  }
  return [...out].sort();
}

function remember(project: string, assetId: string, level: SoundLevel) {
  known = { ...known, [project]: { ...known[project], [assetId]: level } };
  for (const l of [...listeners]) l();
}

/** The levels of the open document, asked for as its clips need them. One that can't be had isn't asked again
 *  until the project opens again: its clips stand still, and an export says why. */
export function useSoundLevels(workspace: string, slug: string): SoundLevels {
  const timeline = useTimeline();
  const ids = useMemo(() => (timeline ? levelAssets(timeline).join("\n") : ""), [timeline]);
  const project = projectKey(workspace, slug);
  useEffect(() => {
    if (!ids) return;
    const stop = new AbortController();
    void (async () => {
      for (const id of ids.split("\n")) {
        const key = `${project}\n${id}`;
        if (stop.signal.aborted) return;
        if (known[project]?.[id] || asked.has(key)) continue;
        asked.add(key);
        try {
          remember(project, id, await toolJob(stop.signal, undefined, (jobId) => soundLevel(workspace, slug, id, jobId)));
        } catch (e) {
          if (e instanceof JobCancelled) asked.delete(key);
        }
      }
    })();
    return () => stop.abort();
  }, [ids, project, workspace, slug]);
  // A file replaced under the same id, or a closed project, starts again.
  useEffect(() => {
    open = project;
    return () => {
      if (open === project) open = "";
      for (const key of [...asked]) if (key.startsWith(`${project}\n`)) asked.delete(key);
      if (known[project]) {
        const { [project]: _gone, ...rest } = known;
        known = rest;
      }
    };
  }, [project]);
  const read = () => known[project] ?? NONE;
  return useSyncExternalStore(subscribe, read, read);
}

/** What the main player was given, for the one it's compared with. */
export function useGivenLevels(): SoundLevels {
  const read = () => known[open] ?? NONE;
  return useSyncExternalStore(subscribe, read, read);
}

export function resetSoundLevelsForTests(): void {
  known = {};
  open = "";
  asked.clear();
}
