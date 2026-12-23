// The width of the sidebar of Nyxs Video's window: the user drags its edge, the agent sets it
// (`app.sidebar`). Its own, kept per account; Nyxs Code's sidebar has another.

import { useSyncExternalStore } from "react";
import { accountKey } from "@/lib/accountScope";
import { clampSidebarWidth } from "@/lib/sidebarWidth";

export const VIDEO_SIDEBAR_DEFAULT = 280;
const KEY = "nyxs.video.sidebarWidth";
const listeners = new Set<() => void>();

export function getVideoSidebarWidth(): number {
  try {
    const v = Number.parseInt(localStorage.getItem(accountKey(KEY)) ?? "", 10);
    return Number.isNaN(v) ? VIDEO_SIDEBAR_DEFAULT : clampSidebarWidth(v);
  } catch {
    return VIDEO_SIDEBAR_DEFAULT;
  }
}

export function setVideoSidebarWidth(w: number): void {
  try {
    localStorage.setItem(accountKey(KEY), String(clampSidebarWidth(w)));
  } catch {
    /* storage full: the width just isn't kept */
  }
  for (const l of [...listeners]) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useVideoSidebarWidth = (): number => useSyncExternalStore(subscribe, getVideoSidebarWidth, getVideoSidebarWidth);
