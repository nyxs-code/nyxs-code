// What the versions' interface has open, kept outside it: the panel closes while a version is looked at, and a
// restoration may wait for the agent.

import { useSyncExternalStore } from "react";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { setFrameEdit } from "@/lib/video/frameTarget";
import { describeError } from "@/lib/ipc";
import type { Timeline } from "@/lib/video/timelineSchema";
import { flushSave, getTimelineState, parseDocument, undo, viewVersion } from "@/lib/video/timelineStore";
import { inProjectTurn, restoreVersion } from "@/lib/video/videoControl";
import { deleteVersion, listVersions, renameVersion, saveVersion, versionDocument, type VersionList, type VideoVersion } from "@/lib/video/videoHistory";

interface State {
  /** Where the panel is open, in the window. */
  at: { x: number; y: number } | null;
  list: VersionList | null;
  error: string | null;
  /** The version on screen; the store has its document. */
  viewing: VideoVersion | null;
  /** The version being read or restored. */
  busy: { id: string; restoring: boolean } | null;
  /** What was just restored, while it's the last thing done. */
  restored: { at: number; timeline: Timeline | null } | null;
  /** When any of it last changed: "today" and "yesterday" are told from here. */
  now: number;
}

const EMPTY: State = { at: null, list: null, error: null, viewing: null, busy: null, restored: null, now: 0 };
let state = EMPTY;
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch, now: Date.now() };
  for (const l of [...listeners]) l();
};

export const useVersions = (): State =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => state,
    () => EMPTY,
  );

const words = (e: unknown) => describeError(e, getTranslations(getLanguage()));
const open = () => getTimelineState().project;

export function openVersions(at: { x: number; y: number }): void {
  set({ at, error: null });
  void reload();
}
export const closeVersions = () => set({ at: null, error: null });
/** Another project, or none: nothing of this one stays. */
export const resetVersions = () => set(EMPTY);

async function reload(): Promise<void> {
  const p = open();
  if (!p) return;
  try {
    const list = await listVersions(p.workspace, p.slug);
    if (open()?.slug === p.slug) set({ list });
  } catch (e) {
    set({ error: words(e) });
  }
}

async function change(run: (workspace: string, slug: string) => Promise<unknown>): Promise<void> {
  const p = open();
  if (!p) return;
  set({ error: null });
  try {
    await run(p.workspace, p.slug);
  } catch (e) {
    set({ error: words(e) });
    return;
  }
  await reload();
}

/** Keeps the video as it is on screen, with a name: those are never deleted by themselves. */
export const saveNamed = (name: string) =>
  change(async (workspace, slug) => {
    await flushSave();
    await saveVersion(workspace, slug, "named", name);
  });
export const nameVersion = (id: string, name: string) => change((workspace, slug) => renameVersion(workspace, slug, id, name));
export const removeVersion = (id: string) => change((workspace, slug) => deleteVersion(workspace, slug, id));

/** Shows a version in the player and the timeline, only to look at. Answers why not, when it can't. */
export async function lookAt(version: VideoVersion): Promise<string | null> {
  const p = open();
  if (!p || state.busy) return "another version is being opened";
  set({ busy: { id: version.id, restoring: false }, error: null });
  try {
    const timeline = parseDocument(await versionDocument(p.workspace, p.slug, version.id));
    if (!timeline) set({ error: getTranslations(getLanguage()).videoPanel.verUnreadable });
    else if (open()?.slug === p.slug) {
      setFrameEdit(null);
      viewVersion({ id: version.id, timeline });
      set({ viewing: version, at: null, restored: null });
    }
  } catch (e) {
    set({ error: words(e) });
  } finally {
    set({ busy: null });
  }
  return state.error;
}

export function stopLooking(): void {
  viewVersion(null);
  set({ viewing: null, error: null });
}

/** The version is the video again, as one step to undo. It waits for the step the agent is on. */
export async function bringBack(version: VideoVersion): Promise<void> {
  const p = open();
  if (!p || state.busy) return;
  set({ busy: { id: version.id, restoring: true }, error: null });
  try {
    await inProjectTurn(p.workspace, p.slug, (target) => restoreVersion(target, version.id));
    if (open()?.slug === p.slug) {
      viewVersion(null);
      set({ viewing: null, at: null, restored: { at: version.at, timeline: getTimelineState().timeline } });
    }
  } catch (e) {
    set({ error: words(e) });
  } finally {
    set({ busy: null });
  }
}

export const dismissRestored = () => set({ restored: null });
export function undoRestored(): void {
  if (state.restored?.timeline === getTimelineState().timeline) undo();
  dismissRestored();
}
