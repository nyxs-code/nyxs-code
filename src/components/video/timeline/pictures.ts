import { useCallback, useEffect, useSyncExternalStore } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "@/lib/ipc";
import { LruMap } from "@/lib/lruMap";
import { lightCopiesEnabled, onLightCopySettled } from "@/lib/video/lightCopies";
import type { MediaProject } from "./mediaCache";
import { FINEST_MS, type TilePlan } from "./tileStrip";

// The pictures of the footage along the timeline, by the moment of the file they show. Only what is on screen
// is asked for, a few at a time and one request at once: what scrolls away before its turn is never made. The
// backend keeps them on disk (src-tauri/src/video/strip.rs).

interface Picture {
  url: string;
  /** The nearest keyframe, while the light copy of heavy footage isn't ready. */
  rough: boolean;
  /** The asset's round it was asked in. */
  round: number;
}

interface Want {
  project: MediaProject;
  assetId: string;
  times: readonly number[];
}

const AT_ONCE = 4;
const RETRY_MS = 30_000;

const known = new LruMap<string, Picture>(4000);
/** What couldn't be made, and when to try again. */
const failed = new Map<string, number>();
/** Goes up when an asset's exact pictures can be made. */
const rounds = new Map<string, number>();
const listeners = new Set<() => void>();
let wants: readonly Want[] = [];
let busy = false;

const assetKey = (p: MediaProject, assetId: string) => `${p.workspace}\n${p.slug}\n${assetId}`;
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

onLightCopySettled((workspace, slug, assetId) => {
  const key = assetKey({ workspace, slug }, assetId);
  rounds.set(key, (rounds.get(key) ?? 0) + 1);
  for (const k of failed.keys()) if (k.startsWith(`${key}\n`)) failed.delete(k);
  void work();
});

/** The next few nobody has made, of what was asked for last. */
function next(): Want | null {
  for (const want of [...wants].reverse()) {
    const key = assetKey(want.project, want.assetId);
    const round = rounds.get(key) ?? 0;
    const times = [...new Set(want.times)].filter((ms) => {
      const id = `${key}\n${ms}`;
      if ((failed.get(id) ?? 0) > Date.now()) return false;
      const have = known.get(id);
      return !have || (have.rough && have.round < round);
    });
    if (times.length) return { ...want, times: times.slice(0, AT_ONCE) };
  }
  return null;
}

async function work(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    for (let want = next(); want; want = next()) {
      const { project, assetId, times } = want;
      const key = assetKey(project, assetId);
      const round = rounds.get(key) ?? 0;
      const made = await invoke<{ path: string | null; rough: boolean }[]>("video_pictures", { workspace: project.workspace, slug: project.slug, assetId, times, exact: !lightCopiesEnabled() }).catch(() => []);
      times.forEach((ms, i) => {
        const id = `${key}\n${ms}`;
        const path = made?.[i]?.path;
        if (path) known.set(id, { url: convertFileSrc(path), rough: made[i].rough, round });
        else failed.set(id, Date.now() + RETRY_MS);
      });
      for (const l of listeners) l();
    }
  } finally {
    busy = false;
  }
}

/** The picture of a moment or, until it's made, the nearest one there is within a tile and inside the clip. */
function find(key: string, ms: number, from: number, to: number, span: number): string {
  const exact = known.get(`${key}\n${ms}`);
  if (exact) return exact.url;
  let best = "";
  let away = span;
  for (let step = FINEST_MS; step <= span * 4; step *= 2) {
    const near = Math.round(ms / step) * step;
    const d = Math.abs(near - ms);
    if (d > away || near < from || near > to) continue;
    const hit = known.get(`${key}\n${near}`);
    if (hit) [best, away] = [hit.url, d];
  }
  return best;
}

/** The address of each tile's picture, "" for the ones that aren't there yet. */
export function usePictures(project: MediaProject | null, assetId: string | null, plan: TilePlan | null): string[] {
  const key = project && assetId && plan ? assetKey(project, assetId) : "";
  const times = plan?.tiles.map((t) => t.ms).join(",") ?? "";
  const { from = 0, to = 0, span = 0 } = plan ?? {};
  const read = useCallback(() => (key ? times.split(",").map((ms) => find(key, Number(ms), from, to, span)).join("\n") : ""), [key, times, from, to, span]);
  const urls = useSyncExternalStore(subscribe, read, () => "");
  useEffect(() => {
    if (!project || !assetId || !key || !times) return;
    const want: Want = { project, assetId, times: times.split(",").map(Number) };
    wants = [...wants, want];
    void work();
    return () => { wants = wants.filter((w) => w !== want); };
  }, [project, assetId, key, times]);
  return urls ? urls.split("\n") : [];
}

/** For tests. */
export function resetPicturesForTests(): void {
  known.clear();
  failed.clear();
  rounds.clear();
  wants = [];
  busy = false;
}
