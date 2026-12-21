import { useSyncExternalStore } from "react";

/** The media bin's tabs. The agent's `library` tool opens one, as a click on its icon would. */
export const LIBRARY_TABS = ["media", "sounds", "motion", "transitions", "text", "captions", "color"] as const;
export type LibraryTab = (typeof LIBRARY_TABS)[number];

let tab: LibraryTab = "media";
const listeners = new Set<() => void>();

export function setLibraryTab(next: LibraryTab): void {
  if (next === tab) return;
  tab = next;
  for (const l of listeners) l();
}

export const getLibraryTab = () => tab;

export const useLibraryTab = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => tab,
  );

// The tabs with two kinds of cards, and what each shows: the inspector's "See all" opens the one it's about.

export interface LibraryViews {
  motion: "moves" | "camera";
  /** The part of the clip the movements are for; null, all of them. */
  side: "in" | "loop" | "out" | null;
  text: "templates" | "motions";
}

let views: LibraryViews = { motion: "moves", side: "in", text: "templates" };
const viewListeners = new Set<() => void>();

export function setLibraryViews(patch: Partial<LibraryViews>): void {
  views = { ...views, ...patch };
  for (const l of viewListeners) l();
}

export const useLibraryViews = (): LibraryViews =>
  useSyncExternalStore(
    (l) => {
      viewListeners.add(l);
      return () => void viewListeners.delete(l);
    },
    () => views,
  );
