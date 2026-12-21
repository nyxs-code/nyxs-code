/**
 * What the user draws over the video to point at something: an arrow, a circle, a rectangle, a free
 * stroke or a number. Pure: how a stroke is read (`markShape`) and where to look under it (`markSamples`).
 *
 * Points are pixels of the composition, so a mark means the same at any zoom of the player and in the
 * picture the agent gets. Marks belong to the message they go with, never to the project.
 */

export type MarkTool = "arrow" | "circle" | "rect" | "pen" | "number";

export interface MarkPoint {
  x: number;
  y: number;
}

export interface VideoMark {
  id: string;
  tool: MarkTool;
  /** "#rrggbb". */
  color: string;
  /** The frame on screen when it was finished: a video that was playing stops a frame or two after the press. */
  frame: number;
  /** An arrow: from where to its tip. A circle or a rectangle: two opposite corners of its box. A number:
   *  its one point. A pen: the stroke. */
  points: MarkPoint[];
}

export interface MarkBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a mark means, whatever it was drawn with. */
export type MarkShape =
  | { kind: "point"; at: MarkPoint }
  | { kind: "arrow"; from: MarkPoint; tip: MarkPoint }
  /** A closed area. `outline`: a free one's edge. */
  | { kind: "zone"; box: MarkBox; round: boolean; outline?: MarkPoint[] }
  | { kind: "line"; from: MarkPoint; to: MarkPoint; path: MarkPoint[] };

export interface FrameSize {
  width: number;
  height: number;
}

/** The most marks a message takes. */
export const MOST_MARKS = 20;
/** The most points a stroke keeps once simplified. */
export const MOST_POINTS = 160;

/** How marks look, as shares of the picture's shorter side. The canvas over the player and the picture the agent
 *  gets (`src-tauri/src/video/marks.rs`) draw with the same numbers. */
export const MARK_LOOK = { stroke: 0.0112, leastStroke: 3, head: 0.0616, headTurn: 0.45, badge: 0.031, leastBadge: 11 } as const;

/** Shares of the composition's shorter side. */
const TAP = 0.012;
const SIMPLE = 0.002;
/** A stroke that ends this near where it began (or went by) is a closed one, as a share of its own size. */
const CLOSE = 0.22;
/** A closed stroke flatter than this went there and back over the same place: a line. */
const FLAT = 0.12;

const dist = (a: MarkPoint, b: MarkPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const short = (size: FrameSize) => Math.min(size.width, size.height);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function boxOf(points: readonly MarkPoint[]): MarkBox {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of points) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

const lengthOf = (points: readonly MarkPoint[]): number => {
  let sum = 0;
  for (let i = 1; i < points.length; i++) sum += dist(points[i - 1], points[i]);
  return sum;
};

/** How far `p` is from the piece of line a–b. */
function away(p: MarkPoint, a: MarkPoint, b: MarkPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len, 0, 1) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** The points a stroke needs to look the same within `tolerance` pixels (Douglas-Peucker). */
export function simplify(points: readonly MarkPoint[], tolerance: number): MarkPoint[] {
  if (points.length < 3) return [...points];
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const pending: [number, number][] = [[0, points.length - 1]];
  while (pending.length) {
    const [a, b] = pending.pop()!;
    let far = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = away(points[i], points[a], points[b]);
      if (d > far) {
        far = d;
        at = i;
      }
    }
    if (at < 0 || far <= tolerance) continue;
    keep[at] = 1;
    pending.push([a, at], [at, b]);
  }
  return points.filter((_, i) => keep[i]);
}

/** A stroke as it's kept: rounded, and with as few points as it needs. */
export function tidyMark(mark: VideoMark, size: FrameSize): VideoMark {
  const inside = mark.points.map((p) => ({ x: Math.round(clamp(p.x, 0, size.width)), y: Math.round(clamp(p.y, 0, size.height)) }));
  let points = inside;
  if (mark.tool === "pen") {
    let tolerance = Math.max(0.5, short(size) * SIMPLE);
    points = simplify(inside, tolerance);
    while (points.length > MOST_POINTS) points = simplify(inside, (tolerance *= 1.6));
  }
  return { ...mark, frame: Math.max(0, Math.round(mark.frame)), points };
}

/** The part of a stroke that closes on itself, or null: people go past where they began, or stop short of it. */
function loopOf(points: readonly MarkPoint[]): MarkPoint[] | null {
  const box = boxOf(points);
  const size = Math.hypot(box.width, box.height);
  const total = lengthOf(points);
  if (points.length < 4 || !size) return null;
  // Of the stroke's beginning and its end, the two points that are nearest.
  let best = { d: Infinity, i: 0, j: points.length - 1 };
  let before = 0;
  for (let i = 0; i < points.length - 2; i++) {
    if (i > 0) before += dist(points[i - 1], points[i]);
    if (before > total * 0.25) break;
    let after = 0;
    for (let j = points.length - 1; j > i + 1; j--) {
      if (j < points.length - 1) after += dist(points[j], points[j + 1]);
      if (after > total * 0.35) break;
      const d = dist(points[i], points[j]);
      // The ends themselves when they are as good: nothing of the stroke is left out for nothing.
      if (d < best.d * 0.7) best = { d, i, j };
    }
  }
  if (best.d > size * CLOSE) return null;
  const loop = points.slice(best.i, best.j + 1);
  return loop.length >= 3 && areaOf(loop) > size * size * FLAT * 0.5 ? loop : null;
}

function areaOf(points: readonly MarkPoint[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/** An arrow drawn by hand in one stroke: a long part, then its head in two or three short ones that turn back. */
function handArrow(points: readonly MarkPoint[]): { from: MarkPoint; tip: MarkPoint } | null {
  const total = lengthOf(points);
  const corners = simplify(points, total * 0.035);
  if (corners.length < 4 || corners.length > 7) return null;
  // The tip is where the stroke first turns back sharply.
  for (let i = 1; i < corners.length - 2; i++) {
    const shaft = lengthOf(corners.slice(0, i + 1));
    const head = corners.slice(i);
    const [tip, next] = head;
    const prev = corners[i - 1];
    const cos = ((tip.x - prev.x) * (next.x - tip.x) + (tip.y - prev.y) * (next.y - tip.y)) / Math.max(1e-6, dist(prev, tip) * dist(tip, next));
    if (cos > -0.35) continue;
    const straight = dist(corners[0], tip) > shaft * 0.8;
    const shortHead = head.every((p) => dist(p, tip) < shaft * 0.45);
    return straight && shortHead ? { from: corners[0], tip } : null;
  }
  return null;
}

/** What a mark means: a tap with any tool is a point, and a free stroke is read by its shape. */
export function markShape(mark: Pick<VideoMark, "tool" | "points">, size: FrameSize): MarkShape {
  const { tool, points } = mark;
  const first = points[0] ?? { x: size.width / 2, y: size.height / 2 };
  const last = points[points.length - 1] ?? first;
  const box = boxOf(points.length ? points : [first]);
  const middle = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  if (tool === "number" || Math.max(box.width, box.height) < short(size) * TAP) return { kind: "point", at: tool === "number" ? first : middle };
  if (tool === "arrow") return { kind: "arrow", from: first, tip: last };
  if (tool === "circle" || tool === "rect") return { kind: "zone", box, round: tool === "circle" };
  const loop = loopOf(points);
  if (loop) return { kind: "zone", box: boxOf(loop), round: false, outline: loop };
  const arrow = handArrow(points);
  return arrow ? { kind: "arrow", ...arrow } : { kind: "line", from: first, to: last, path: [...points] };
}

function insideOutline(p: MarkPoint, outline: readonly MarkPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[i];
    const b = outline[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

const inZone = (p: MarkPoint, zone: Extract<MarkShape, { kind: "zone" }>): boolean => {
  const { box, round, outline } = zone;
  if (outline) return insideOutline(p, outline);
  if (!round) return true;
  return ((p.x - box.x) / box.width - 0.5) ** 2 + ((p.y - box.y) / box.height - 0.5) ** 2 <= 0.25;
};

/** Where to look for what a mark points at: `on` is the mark itself, `near` beside it, for one that stops just
 *  short of what it's about (an arrow's tip, a line under a word). */
export interface MarkSamples {
  on: MarkPoint[];
  near: MarkPoint[];
  /** What each point of `on` stands for, in pixels²; 0 for a mark without area. */
  each: number;
}

/** Points across a zone, each way. */
const GRID = 7;
const REACH = 0.045;

export function markSamples(shape: MarkShape, size: FrameSize): MarkSamples {
  const reach = short(size) * REACH;
  const ring = (at: MarkPoint, r: number, n = 6) => Array.from({ length: n }, (_, i) => ({ x: at.x + r * Math.cos((2 * Math.PI * i) / n), y: at.y + r * Math.sin((2 * Math.PI * i) / n) }));
  switch (shape.kind) {
    case "point":
      return { on: [shape.at], near: ring(shape.at, reach * 0.6), each: 0 };
    case "arrow": {
      const { from, tip } = shape;
      const len = Math.max(1, dist(from, tip));
      const ahead = (r: number) => ({ x: tip.x + ((tip.x - from.x) / len) * r, y: tip.y + ((tip.y - from.y) / len) * r });
      return { on: [tip], near: [ahead(reach * 0.5), ahead(reach)], each: 0 };
    }
    case "zone": {
      const { box } = shape;
      const on: MarkPoint[] = [];
      for (let i = 0; i < GRID; i++) {
        for (let j = 0; j < GRID; j++) {
          const p = { x: box.x + (box.width * (i + 0.5)) / GRID, y: box.y + (box.height * (j + 0.5)) / GRID };
          if (inZone(p, shape)) on.push(p);
        }
      }
      if (!on.length) on.push({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
      return { on, near: [], each: (box.width * box.height) / (GRID * GRID) };
    }
    case "line": {
      const { path } = shape;
      const total = lengthOf(path);
      const on: MarkPoint[] = [];
      const steps = 8;
      let i = 1;
      let gone = 0;
      for (let k = 0; k <= steps; k++) {
        const want = (total * k) / steps;
        while (i < path.length - 1 && gone + dist(path[i - 1], path[i]) < want) gone += dist(path[i - 1], path[i++]);
        const span = dist(path[i - 1], path[i]) || 1;
        const t = clamp((want - gone) / span, 0, 1);
        on.push({ x: path[i - 1].x + (path[i].x - path[i - 1].x) * t, y: path[i - 1].y + (path[i].y - path[i - 1].y) * t });
      }
      // A line under some words is about the words over it.
      const box = boxOf(path);
      const flat = box.height < box.width * 0.35;
      return { on, near: flat ? on.map((p) => ({ x: p.x, y: p.y - reach })) : [], each: 0 };
    }
  }
}
