import { useSyncExternalStore } from "react";

/** Which clip "Separate into shots…" is open for, and the cuts it found, for the timeline to mark. */

export interface OpenShots {
  clipId: string;
  /** Where the menu was opened. */
  x: number;
  y: number;
}

let state: { open: OpenShots | null; marks: { clipId: string; frames: readonly number[] } | null } = { open: null, marks: null };
const listeners = new Set<() => void>();
const set = (next: typeof state) => {
  state = next;
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const openShots = (clipId: string, x: number, y: number): void => set({ open: { clipId, x, y }, marks: null });
export const closeShots = (): void => set({ open: null, marks: null });
export const markShots = (clipId: string, frames: readonly number[]): void => {
  if (state.open?.clipId === clipId) set({ ...state, marks: { clipId, frames } });
};

export const getOpenShots = (): OpenShots | null => state.open;
export const useOpenShots = (): OpenShots | null => useSyncExternalStore(subscribe, () => state.open, () => null);
export const useShotMarks = (clipId: string): readonly number[] | null => useSyncExternalStore(subscribe, () => (state.marks?.clipId === clipId ? state.marks.frames : null), () => null);
