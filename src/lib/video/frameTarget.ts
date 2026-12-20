import { useSyncExternalStore } from "react";
import { coversPart } from "./frameFields";
import { locateClip } from "./timelineOps";
import { useTimelineStore } from "./timelineStore";

/** The part of a clip whose handles are over the video: its crop, its mask, or one of the areas it
 *  covers (its place in the clip's effects). The player's page has the same type (frameOverlay.tsx). */
export interface FrameEdit {
  clipId: string;
  target: "crop" | "mask" | { cover: number };
}

let current: FrameEdit | null = null;
const listeners = new Set<() => void>();

export const getFrameEdit = () => current;

export function setFrameEdit(next: FrameEdit | null): void {
  if (next === current || (next && current && next.clipId === current.clipId && JSON.stringify(next.target) === JSON.stringify(current.target))) return;
  current = next;
  for (const l of listeners) l();
}

/** What is being adjusted, while its clip is the one selected and still has that part. */
export function useFrameEdit(): FrameEdit | null {
  const edit = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    getFrameEdit,
    () => null,
  );
  const there = useTimelineStore((s) => {
    if (!edit || s.selection.clipIds.length !== 1 || s.selection.clipIds[0] !== edit.clipId) return false;
    const comp = s.timeline?.compositions.find((c) => c.id === s.compositionId);
    const loc = comp && locateClip(comp, edit.clipId);
    return !!loc && !loc.track.locked && coversPart(loc.clip, edit.target);
  });
  return there ? edit : null;
}
