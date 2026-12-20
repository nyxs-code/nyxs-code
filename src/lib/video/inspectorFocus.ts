import { useSyncExternalStore } from "react";
import { accountKey } from "@/lib/accountScope";
import type { ClipType } from "./timelineSchema";
import { timelineActions } from "./timelineStore";

/** The parts of the inspector a menu entry or the agent can jump to. */
export type InspectorSection = "speed" | "properties" | "transition";

export interface InspectorFocus {
  clipId: string;
  section: InspectorSection;
  /** Grows with every request, so asking for the same clip twice runs the jump again. */
  at: number;
}

/** The inspector's tabs: the clip's parts, and the transcript that edits the video as text. Which
 *  ones a clip has depends on its type (`clipTabs`). */
export const INSPECTOR_TABS = ["look", "audio", "timing", "animate", "transcript"] as const;
export type InspectorTab = (typeof INSPECTOR_TABS)[number];
export type ClipTab = Exclude<InspectorTab, "transcript">;

export function clipTabs(type: ClipType): ClipTab[] {
  if (type === "video") return ["look", "audio", "timing", "animate"];
  if (type === "audio") return ["audio", "timing"];
  return ["look", "timing", "animate"];
}

/** Where each part is. */
const TAB_OF: Record<InspectorSection, ClipTab> = { speed: "timing", properties: "look", transition: "animate" };

/** Whether the transcript was showing, saved per account like the editor's layout. */
const TAB_KEY = "nyxs.video.inspectorTab";
const savedTab = (): InspectorTab => {
  try {
    return localStorage.getItem(accountKey(TAB_KEY)) === "transcript" ? "transcript" : "look";
  } catch {
    return "look";
  }
};

let tab: InspectorTab | null = null;
const tabListeners = new Set<() => void>();
export const getInspectorTab = (): InspectorTab => (tab ??= savedTab());

export function setInspectorTab(next: InspectorTab): void {
  if (next === getInspectorTab()) return;
  tab = next;
  try { localStorage.setItem(accountKey(TAB_KEY), next === "transcript" ? "transcript" : "properties"); } catch { /* storage unavailable */ }
  for (const l of tabListeners) l();
}

export function useInspectorTab(): InspectorTab {
  return useSyncExternalStore(
    (l) => {
      tabListeners.add(l);
      return () => void tabListeners.delete(l);
    },
    getInspectorTab,
    (): InspectorTab => "look",
  );
}

let current: InspectorFocus | null = null;
let seq = 0;
const listeners = new Set<() => void>();

/** Selects the clip, opens the inspector and scrolls it to one of its rows. The clip menu's
 *  Speed entry and the agent's set_view both come through here. */
export function revealClipSection(clipId: string, section: InspectorSection = "speed"): void {
  timelineActions.showProperties(clipId);
  focusInspectorSection(clipId, section);
}

export function focusInspectorSection(clipId: string, section: InspectorSection = "speed"): void {
  setInspectorTab(TAB_OF[section]);
  current = { clipId, section, at: ++seq };
  for (const listener of listeners) listener();
}

/** The jump is over: the user went to another tab, so coming back must not mark the row again. */
export function clearInspectorFocus(): void {
  if (!current) return;
  current = null;
  for (const listener of listeners) listener();
}

export function subscribeInspectorFocus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The last jump asked for, or null; components re-render when one is. */
export function useInspectorFocus(): InspectorFocus | null {
  return useSyncExternalStore(subscribeInspectorFocus, () => current, () => null);
}
