import { useSyncExternalStore } from "react";
import type { Reordered } from "@/lib/video/reorder";
import type { Timeline } from "@/lib/video/timelineSchema";
import { getTimelineState } from "@/lib/video/timelineStore";

/** What the last change of order left behind. */
export interface ReorderTold {
  stays: string[];
  lost: number;
  /** The document it left: after anything else, there is nothing to tell. */
  timeline: Timeline | null;
}

let told: ReorderTold | null = null;
const listeners = new Set<() => void>();
const set = (next: ReorderTold | null) => {
  told = next;
  for (const l of [...listeners]) l();
};

export function tellReordered(done: Reordered): void {
  const lost = done.lostTransitions.length;
  set(done.stays.length || lost ? { stays: done.stays.map((s) => s.name), lost, timeline: getTimelineState().timeline } : null);
}

export const forgetReordered = () => set(null);

export const useReorderTold = (): ReorderTold | null =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => told,
    () => null,
  );
