import { clipTime } from "@/lib/video/clipTime";
import type { Asset, VideoClip } from "@/lib/video/timelineSchema";

/** The closest two pictures of a file are taken, in ms. Every other distance is this one doubled, so close
 *  zooms, and the pieces of a clip that was cut, find the pictures already made. */
export const FINEST_MS = 125;
/** Most pictures one strip draws, however wide the timeline is. */
const MAX_TILES = 80;

export interface PictureTile {
  /** Position inside the clip, in px. */
  x: number;
  /** The moment of the file to show there, in ms. */
  ms: number;
}

export interface TilePlan {
  tiles: PictureTile[];
  /** What the clip plays of its file: no picture from outside it may stand in for one of these. */
  from: number;
  to: number;
  /** How much of the file a tile stands for. */
  span: number;
}

const nearest = (ms: number, step: number) => Math.round(ms / step) * step;

/** The pictures along the visible part of a clip: each one's moment is in the middle of its tile, moved to
 *  the nearest one of those distances, and never to what the clip leaves out. Null when the file can't be
 *  sampled. */
export function tileStrip(clip: VideoClip, asset: Asset | undefined, o: { zoom: number; tileW: number; visFrom: number; visTo: number; fps: number }): TilePlan | null {
  const { zoom, tileW, visFrom, visTo, fps } = o;
  if (!asset?.durationInFrames || !(zoom > 0) || !(fps > 0) || !(tileW > 0) || visTo <= visFrom) return null;
  const perFrame = 1000 / fps;
  const time = clipTime(clip, fps);
  const own = 1000 / (asset.fps && asset.fps > 0 ? asset.fps : fps);
  // The last frame starts one frame before the end: past that there is nothing to read.
  const last = Math.max(0, (asset.durationInFrames - 1) * own);
  const start = clip.trimStart * perFrame;
  const from = Math.min(last, start);
  const to = Math.max(from, Math.min(last, start + time.sourceMs - perFrame));
  const width = clip.durationInFrames * zoom;
  const at = (px: number) => start + time.toSourceMs((Math.min(px, width) / zoom) * perFrame);
  const first = Math.floor(visFrom / tileW);
  const end = Math.min(Math.ceil(Math.min(visTo, width) / tileW), first + MAX_TILES);
  const tiles: PictureTile[] = [];
  let span = 0;
  for (let i = first; i < end; i++) {
    const x = i * tileW;
    const covers = Math.max(1, at(x + tileW) - at(x));
    span = Math.max(span, covers);
    const middle = Math.min(to, Math.max(from, at((x + Math.min(x + tileW, width)) / 2)));
    let step = FINEST_MS;
    // At most a quarter of a tile away from its middle.
    while (step * 4 <= covers) step *= 2;
    let ms = nearest(middle, step);
    while ((ms < from || ms > to) && step > FINEST_MS) ms = nearest(middle, (step /= 2));
    if (ms < from || ms > to) ms = Math.round(middle);
    tiles.push({ x, ms });
  }
  return { tiles, from, to, span };
}
