import { useSyncExternalStore } from "react";
import { setFrameEdit } from "@/lib/video/frameTarget";

/** The parts of a picture's framing, one open at a time: together they don't fit a short inspector. */
export type FramePart = "framing" | "place" | "mask" | "crop" | "cover" | "cutout";
let lastPart: FramePart | null = "framing";
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

function setFramePart(part: FramePart, open: boolean): void {
  lastPart = open ? part : null;
  for (const l of [...listeners]) l();
  setFrameEdit(null);
}

/** Opens a part from elsewhere (a quick action of Nyxs Video's start). */
export const revealFramePart = (part: FramePart): void => setFramePart(part, true);

export function useFramePart(): [FramePart | null, (part: FramePart, open: boolean) => void] {
  return [useSyncExternalStore(subscribe, () => lastPart), setFramePart];
}
