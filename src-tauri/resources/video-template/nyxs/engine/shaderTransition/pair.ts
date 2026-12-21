import type { SidePicture } from "./painter";

// Where the two clips of a shader transition meet: each hands its frames here, by the id of the clip
// coming in, and the canvas that draws the transition listens. Both clips are separate Sequences, so
// this is the only place they share.

interface Pair {
  from: SidePicture | null;
  to: SidePicture | null;
  listeners: Set<() => void>;
}

const pairs = new Map<string, Pair>();

function pairOf(id: string): Pair {
  let p = pairs.get(id);
  if (!p) {
    p = { from: null, to: null, listeners: new Set() };
    pairs.set(id, p);
  }
  return p;
}

/** A side's newest frame; the canvas redraws at once, so a render captures both sides of this frame. */
export function handFrame(id: string, side: "from" | "to", picture: SidePicture): void {
  const p = pairOf(id);
  p[side] = picture;
  for (const l of [...p.listeners]) l();
}

export function readPair(id: string): { from: SidePicture | null; to: SidePicture | null } {
  return pairOf(id);
}

export function listenPair(id: string, listener: () => void): () => void {
  const p = pairOf(id);
  p.listeners.add(listener);
  return () => {
    p.listeners.delete(listener);
    if (!p.listeners.size && !p.from && !p.to) pairs.delete(id);
  };
}

/** Forgets a pair once neither clip is on screen, so its frames don't stay in memory. */
export function dropPair(id: string): void {
  const p = pairs.get(id);
  if (p && !p.listeners.size) pairs.delete(id);
}

/** The size of what a clip hands over. */
export function sizeOf(source: CanvasImageSource): { width: number; height: number } {
  if (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement) return { width: source.videoWidth, height: source.videoHeight };
  if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement) return { width: source.naturalWidth, height: source.naturalHeight };
  const s = source as { width?: number | { baseVal?: { value: number } }; height?: number | { baseVal?: { value: number } }; displayWidth?: number; displayHeight?: number };
  if (typeof s.displayWidth === "number" && typeof s.displayHeight === "number") return { width: s.displayWidth, height: s.displayHeight };
  return { width: typeof s.width === "number" ? s.width : 0, height: typeof s.height === "number" ? s.height : 0 };
}
