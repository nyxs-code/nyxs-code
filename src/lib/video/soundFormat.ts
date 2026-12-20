// The files of a project whose sound is in a format that can't be read (src-tauri/src/video/sound_format.rs):
// they're used without it, and everything that would need it says so.

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { accountKey } from "@/lib/accountScope";
import { describeError } from "@/lib/ipc";
import type { Translations } from "@/lib/i18n";
import type { Asset, Composition, Timeline } from "./timelineSchema";
import { useTimeline } from "./timelineStore";
import { unreadableSounds } from "./videoApi";

const projectKey = (workspace: string, slug: string) => `${workspace}\n${slug}`;

/** By project, the format of each asset that can't be heard. A new object on every change. */
let known: Readonly<Record<string, Readonly<Record<string, string>>>> = {};
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const changed = () => {
  for (const l of listeners) l();
};
const NONE: Readonly<Record<string, string>> = {};

const timed = (a: Asset) => (a.kind === "video" || a.kind === "audio") && !/^https?:/i.test(a.src);

/** Asks about these assets; for the agent's tools, which answer with it. */
export async function askUnreadable(workspace: string, slug: string, assets: readonly Asset[]): Promise<{ asset: Asset; format: string }[]> {
  const ours = assets.filter(timed);
  if (!ours.length) return [];
  const found = (await unreadableSounds(workspace, slug, ours.map((a) => a.id)).catch(() => null)) ?? NONE;
  return ours.filter((a) => found[a.id]).map((asset) => ({ asset, format: found[asset.id] }));
}

/** Keeps the open project's files looked at: those it has and each one that comes. */
export function useUnreadableWatch(workspace: string, slug: string): void {
  const timeline = useTimeline();
  const ids = useMemo(() => (timeline?.assets ?? []).filter(timed).map((a) => a.id).join("\n"), [timeline]);
  useEffect(() => {
    if (!ids) return;
    let alive = true;
    void unreadableSounds(workspace, slug, ids.split("\n")).then(
      (found) => {
        if (!alive) return;
        const key = projectKey(workspace, slug);
        if (JSON.stringify(known[key] ?? NONE) === JSON.stringify(found ?? NONE)) return;
        known = { ...known, [key]: found ?? NONE };
        changed();
      },
      // Not known: what needs the sound will say it if it can't be had.
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [workspace, slug, ids]);
}

export const useUnreadableSounds = (workspace: string, slug: string): Readonly<Record<string, string>> =>
  useSyncExternalStore(subscribe, () => known[projectKey(workspace, slug)] ?? NONE, () => NONE);

/** The format of an asset's sound when it can't be read. */
export function useUnreadableSound(project: { workspace: string; slug: string } | null, assetId: string | undefined): string | null {
  const read = () => (project && assetId ? known[projectKey(project.workspace, project.slug)]?.[assetId] : undefined) ?? null;
  return useSyncExternalStore(subscribe, read, () => null);
}

/** The assets a composition would be heard from, and can't. */
export function silentIn(comp: Composition, timeline: Timeline, unreadable: Readonly<Record<string, string>>): Asset[] {
  const ids = new Set(
    comp.tracks
      .filter((t) => !t.muted && !t.hidden)
      .flatMap((t) => t.clips)
      .flatMap((c) => ((c.type === "video" || c.type === "audio") && c.volume !== 0 && unreadable[c.assetId] ? [c.assetId] : [])),
  );
  return timeline.assets.filter((a) => ids.has(a.id));
}

/** The backend's error for one of these files (`message` in sound_format.rs). */
export const isUnreadable = (e: unknown): boolean => /is in a format Nyxs can't read \(/.test(e instanceof Error ? e.message : String(e));

/** An error with a file's sound, as the user reads it. */
export const soundTrouble = (e: unknown, t: Translations): string => (isUnreadable(e) ? t.videoPanel.soundCantRead : describeError(e, t));

/** "X has a sound format that…", for one file or several. */
export function unreadableText(assets: readonly Asset[], t: Translations["videoPanel"]): string {
  const names = assets.map((a) => a.name).join(", ");
  return (assets.length === 1 ? t.soundUnreadableOne : t.soundUnreadableMany).replace("{name}", names).replace("{names}", names);
}

// What the user already read: told once for each file.

const TOLD_KEY = "nyxs.video.silentFiles";
const MOST_TOLD = 300;
let told: ReadonlySet<string> | null = null;

function readTold(): ReadonlySet<string> {
  if (!told) {
    try {
      const list: unknown = JSON.parse(localStorage.getItem(accountKey(TOLD_KEY)) ?? "[]");
      told = new Set(Array.isArray(list) ? list.map(String) : []);
    } catch {
      told = new Set();
    }
  }
  return told;
}

const toldKey = (workspace: string, slug: string, assetId: string) => `${projectKey(workspace, slug)}\n${assetId}`;

export function tellNoMore(workspace: string, slug: string, assets: readonly Asset[]): void {
  told = new Set([...readTold(), ...assets.map((a) => toldKey(workspace, slug, a.id))].slice(-MOST_TOLD));
  try {
    localStorage.setItem(accountKey(TOLD_KEY), JSON.stringify([...told]));
  } catch {
    // Storage unavailable: told again the next time it opens.
  }
  changed();
}

/** The open project's files without sound the user hasn't been told about. */
export function useUntold(workspace: string, slug: string): Asset[] {
  const timeline = useTimeline();
  const unreadable = useUnreadableSounds(workspace, slug);
  const read = useSyncExternalStore(subscribe, readTold, readTold);
  return useMemo(() => (timeline?.assets ?? []).filter((a) => unreadable[a.id] && !read.has(toldKey(workspace, slug, a.id))), [timeline, unreadable, read, workspace, slug]);
}

export function resetSoundFormatsForTests(): void {
  known = {};
  told = null;
  changed();
}
