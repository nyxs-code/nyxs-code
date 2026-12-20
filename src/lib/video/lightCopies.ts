// The light copies of the footage (src-tauri/src/video/light_copy.rs): the player plays them instead
// of the videos that are heavy or that the window can't open. A render always reads the originals.

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { accountKey } from "@/lib/accountScope";
import { clipEnd, type Composition, type Timeline } from "./timelineSchema";
import { useTimeline } from "./timelineStore";
import { lightCopies as askFor, onLightCopy, type LightCopy } from "./videoApi";

const ENABLED_KEY = "nyxs.video.lightCopies";

/** What is known of each asset's copy, by project and asset. A new object on every change. */
let known: Readonly<Record<string, LightCopy>> = {};
let enabled: boolean | null = null;
const listeners = new Set<() => void>();
const settled = new Set<(workspace: string, slug: string, assetId: string) => void>();

const keyOf = (c: { workspace: string; slug: string }, assetId: string) => `${c.workspace}\n${c.slug}\n${assetId}`;
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const changed = () => {
  for (const l of listeners) l();
};

function remember(copies: LightCopy[]): void {
  if (!copies.length) return;
  known = { ...known, ...Object.fromEntries(copies.map((c) => [keyOf(c, c.assetId), c])) };
  changed();
}

/** News from the backend. Once a file's copy is ready, or known not to be needed, its pictures can
 *  be taken exactly: whoever keeps some asks for them again. */
export function lightCopyChanged(copy: LightCopy): void {
  remember([copy]);
  if (copy.state === "ready" || copy.state === "notNeeded") for (const l of settled) l(copy.workspace, copy.slug, copy.assetId);
}

export function onLightCopySettled(l: (workspace: string, slug: string, assetId: string) => void): () => void {
  settled.add(l);
  return () => void settled.delete(l);
}

/** Whether the player uses them: on unless the user turned them off, to see the originals. */
export function lightCopiesEnabled(): boolean {
  if (enabled === null) {
    try {
      enabled = localStorage.getItem(accountKey(ENABLED_KEY)) !== "off";
    } catch {
      enabled = true;
    }
  }
  return enabled;
}

export function setLightCopiesEnabled(on: boolean): void {
  if (on === lightCopiesEnabled()) return;
  enabled = on;
  try { localStorage.setItem(accountKey(ENABLED_KEY), on ? "on" : "off"); } catch { /* storage unavailable */ }
  changed();
}

export const useLightCopiesEnabled = () => useSyncExternalStore(subscribe, lightCopiesEnabled, () => true);

/** One asset's copy, for its card in the media panel. */
export function useLightCopy(workspace: string, slug: string, assetId: string): LightCopy | null {
  const key = keyOf({ workspace, slug }, assetId);
  return useSyncExternalStore(subscribe, () => known[key] ?? null, () => null);
}

/** The videos a project has, as a stable text: the timeline changes with every edit and they don't. The ones that
 *  play come first, in the order their copies are made. */
export function videoAssetIds(timeline: Timeline | null): string {
  const played = new Set((timeline?.compositions ?? []).flatMap((c) => c.tracks.flatMap((t) => t.clips.flatMap((k) => (k.type === "video" ? [k.assetId] : [])))));
  return (timeline?.assets ?? [])
    .filter((a) => a.kind === "video" && !/^https?:/i.test(a.src))
    .map((a) => a.id)
    .sort((a, b) => Number(played.has(b)) - Number(played.has(a)))
    .join("\n");
}

/** The video on top at a frame. */
export function videoAt(comp: Composition | null, frame: number): string | null {
  for (const track of [...(comp?.tracks ?? [])].reverse()) {
    if (track.hidden) continue;
    const clip = track.clips.find((c) => c.from <= frame && frame < clipEnd(c));
    if (clip?.type === "video") return clip.assetId;
  }
  return null;
}

const NONE: Readonly<Record<string, string>> = {};

/** Keeps the open project's copies asked for, and returns the ones ready as addresses the player's
 *  page can load. The same object while nothing changed. */
export function useLightCopies(workspace: string, slug: string, server: string | null): Readonly<Record<string, string>> {
  const ids = videoAssetIds(useTimeline());
  const on = useLightCopiesEnabled();
  const all = useSyncExternalStore(subscribe, () => known, () => known);

  useEffect(() => {
    if (!ids || !on) return;
    let alive = true;
    let off: (() => void) | undefined;
    // Listening first: a small file can be ready before the answer arrives.
    void onLightCopy((c) => lightCopyChanged(c)).then((un) => {
      if (!alive) return un();
      off = un;
      return askFor(workspace, slug, ids.split("\n")).then((copies) => {
        if (alive) remember(copies);
      });
    }).catch(() => {
      // Without them the player plays the originals, as it always did.
    });
    return () => {
      alive = false;
      off?.();
    };
  }, [workspace, slug, ids, on]);

  return useMemo(() => {
    if (!on || !server || !ids) return NONE;
    const urls: Record<string, string> = {};
    for (const id of ids.split("\n")) {
      const copy = all[keyOf({ workspace, slug }, id)];
      if (copy?.state === "ready" && copy.url) urls[id] = new URL(copy.url, server).href;
    }
    return Object.keys(urls).length ? urls : NONE;
  }, [all, on, server, ids, workspace, slug]);
}

/** For tests. */
export function resetLightCopiesForTests(): void {
  known = {};
  enabled = null;
}
