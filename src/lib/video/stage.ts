import { useSyncExternalStore } from "react";
import type { MarkPoint } from "./marks";
import type { StageRect } from "./playerProtocol";

// Where the open video is inside its player's page: what draws over it from the app goes by this. The page says
// so only when it changes (the panel's size, the zoom, a scroll), so a video that plays costs nothing.

let stage: StageRect | null = null;
const listeners = new Set<() => void>();

export const getStage = (): StageRect | null => stage;

export function setStage(next: StageRect | null): void {
  if (next === stage) return;
  stage = next;
  for (const l of [...listeners]) l();
}

export const useStage = (): StageRect | null =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    getStage,
    () => null,
  );

/** A point of the player's page (its iframe's corner is 0, 0) as a pixel of the composition, and back. */
export const toVideo = (p: MarkPoint, at: StageRect, composition: { width: number; height: number }): MarkPoint => ({
  x: ((p.x - at.left) * composition.width) / at.width,
  y: ((p.y - at.top) * composition.height) / at.height,
});
export const toPage = (p: MarkPoint, at: StageRect, composition: { width: number; height: number }): MarkPoint => ({
  x: at.left + (p.x * at.width) / composition.width,
  y: at.top + (p.y * at.height) / composition.height,
});
