// How the camera moves on the screen, measured from the lens alone: nothing is drawn. The channel's rule is a shot
// that never stops, and "the camera gets stuck" was judged by eye; these numbers let the plan say it first. The
// measures (speed, acceleration, jerk and turn per frame, and their lone peaks) follow animation-engine's camera metrics.
import type { CameraState } from "./camera";
import type { Vec3 } from "./math";
import { axes, dot, project } from "./place";

/** The limits the plan holds the camera to. Pixels are of the picture at 1080 on its short side (1080 x 1920 for a short). */
export const STEADY = {
  /**
   * The picture is moving on a frame when the points seen go this many pixels a second or more. The slow push on a held
   * wide framing alone is 4 to 9, so that reads as stopped; on a close one 18 to 25. The channel's approved gentle drifts
   * go at 15 to 55 the whole way: 30 counted half of them as still (smashing-bar, scenes 10 and 11, 2026-12-21).
   */
  moving: 12,
  /** Nearly still: under this many pixels a second (a pixel in five frames). */
  still: 6,
  /** Frames nearly still in a row that make a stop. */
  stopFrames: 3,
  /** A scene with `flow` moves on this share of its frames or more (the channel's reference is 0.93). */
  flowShare: 0.85,
  /**
   * A jolt: the lens's acceleration on one frame over the frames `JOLT_REACH` away by this share of the shot's largest,
   * and by at least `joltFloor` m/s². A step in speed or a frame out of place is such a lone peak (its jerk is a burst
   * that flips sign from frame to frame). The jerk of an eased move jumps to its largest where it starts and ends, by
   * design, but its acceleration grows smoothly: a lone peak of jerk would find every move.
   */
  joltShare: 0.05,
  joltFloor: 1,
  /** A twitch: the turn in one frame over the frames `JOLT_REACH` away by this many degrees (or `joltShare` of the shot's largest turn). */
  turnStep: 0.1,
};
/** Frames away a jolt or a twitch is measured against: a frame out of place spreads over two. */
export const JOLT_REACH = 3;
/**
 * How sharp a lone peak is: what it stands over the frames next to it, as a share of what it stands over the frames
 * `reach` away. A frame out of place is 0.5, a step in speed 1 (0.33 split over two frames); the round top of a short
 * eased move's acceleration is about 0.11, and stood 7 to 12 % over the frames two away, as a jolt would.
 */
const SHARP = 0.3;

export type CameraMotion = {
  /** Pixels a second the picture moves from each frame to the next: the mean of the points seen. NaN on a cut. */
  speed: Float32Array;
  /** The mean way it moves, in the same pixels (x to the right, y down). A push in spreads the points and comes out near 0. */
  shiftX: Float32Array;
  shiftY: Float32Array;
  /** Metres a second squared of the lens on each frame. NaN where a cut or an end is too near. */
  accel: Float32Array;
  /** Metres a second cubed of the lens between each frame and the next: how sharply its acceleration changes. NaN where a cut or an end is too near. */
  jerk: Float32Array;
  /** Degrees the lens turns from each frame to the next. NaN on a cut. */
  turn: Float32Array;
};

/**
 * The camera's motion over `lenses` (frames 0 to n), from each frame to the next. `points` gives what is seen on a
 * frame, fixed in the world for that step, so only the camera moves them; `cuts` are the frames a cut lands on.
 */
export function measureCamera(lenses: readonly CameraState[], points: (frame: number) => readonly Vec3[], cuts: ReadonlySet<number>, aspect: number, fps: number): CameraMotion {
  const n = Math.max(0, lenses.length - 1);
  const speed = new Float32Array(n);
  const shiftX = new Float32Array(n);
  const shiftY = new Float32Array(n);
  const accel = new Float32Array(n).fill(Number.NaN);
  const jerk = new Float32Array(n).fill(Number.NaN);
  const turn = new Float32Array(n);
  const w = 1080 * Math.max(1, aspect);
  const h = w / aspect;
  const cutAfter = (f: number) => cuts.has(f + 1);
  for (let f = 0; f < n; f++) {
    if (cutAfter(f)) {
      speed[f] = shiftX[f] = shiftY[f] = turn[f] = Number.NaN;
      continue;
    }
    const [a, b] = [lenses[f], lenses[f + 1]];
    let sum = 0;
    let sx = 0;
    let sy = 0;
    let count = 0;
    // A point counts less as it nears the picture's edge or the lens: one that went out of the picture at once made
    // the mean jump by half.
    const take = (p: Vec3) => {
      const p0 = project(a, aspect, p);
      const weight = edgeWeight(p0.x) * edgeWeight(p0.y) * Math.min(1, Math.max(0, (p0.z - 0.3) / 0.5));
      if (weight <= 0) return;
      const p1 = project(b, aspect, p);
      if (p1.z < 0.05) return;
      const dx = (p1.x - p0.x) * w;
      const dy = (p1.y - p0.y) * h;
      sum += weight * Math.hypot(dx, dy);
      sx += weight * dx;
      sy += weight * dy;
      count += weight;
    };
    for (const p of points(f)) take(p);
    if (count < 1e-3) {
      sum = sx = sy = count = 0;
      take(a.look);
    }
    speed[f] = count ? (sum / count) * fps : 0;
    shiftX[f] = count ? (sx / count) * fps : 0;
    shiftY[f] = count ? (sy / count) * fps : 0;
    const [ra, rb] = [axes(a), axes(b)];
    const trace = dot(ra.f, rb.f) + dot(ra.r, rb.r) + dot(ra.u, rb.u);
    turn[f] = (Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * 180) / Math.PI;
  }
  // The second difference round each frame and the third round each step, as long as no cut is in them.
  for (let f = 1; f < n; f++) {
    if (cutAfter(f - 1) || cutAfter(f)) continue;
    const [p0, p1, p2] = [lenses[f - 1].pos, lenses[f].pos, lenses[f + 1].pos];
    const d = (i: number) => p2[i] - 2 * p1[i] + p0[i];
    accel[f] = Math.hypot(d(0), d(1), d(2)) * fps ** 2;
  }
  for (let f = 1; f + 2 <= n; f++) {
    if (cutAfter(f - 1) || cutAfter(f) || cutAfter(f + 1)) continue;
    const [p0, p1, p2, p3] = [lenses[f - 1].pos, lenses[f].pos, lenses[f + 1].pos, lenses[f + 2].pos];
    const d = (i: number) => p3[i] - 3 * p2[i] + 3 * p1[i] - p0[i];
    jerk[f] = Math.hypot(d(0), d(1), d(2)) * fps ** 3;
  }
  return { speed, shiftX, shiftY, accel, jerk, turn };
}

/** Runs of at least `min` frames, between `from` and `to`, where `x` is under `below`: first and last frame of each. A cut (NaN) ends a run. */
export function stretches(x: Float32Array, below: number, min: number, from = 0, to = x.length - 1): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let f = from; f <= to + 1; f++) {
    const under = f <= to && x[f] < below;
    if (under && start < 0) start = f;
    if (!under && start >= 0) {
      if (f - start >= min) out.push([start, f - 1]);
      start = -1;
    }
  }
  return out;
}

/** 1 inside the picture, down to 0 a tenth of it past the edge. */
const edgeWeight = (v: number) => Math.min(1, Math.max(0, 1 + Math.min(v, 1 - v) / 0.1));

/**
 * Frames between `from` and `to` that stand over the frames `reach` away on both sides by more than `by`, and sharply
 * (`SHARP`), each the highest of its peak: the frame and by how much. A frame whose value or whose comparison is NaN (a
 * cut) never counts.
 */
export function isolated(x: Float32Array, by: number, from = 0, to = x.length - 1, reach = 1): [number, number][] {
  const out: [number, number][] = [];
  for (let f = Math.max(reach, from + reach); f <= Math.min(x.length - 1 - reach, to - reach); f++) {
    const over = x[f] - Math.max(x[f - reach], x[f + reach]);
    if (!(over > by) || !(x[f] - Math.max(x[f - 1], x[f + 1]) >= SHARP * over)) continue;
    const last = out.at(-1);
    if (last && f - last[0] <= reach) {
      if (x[f] > x[last[0]]) out[out.length - 1] = [f, over];
    } else out.push([f, over]);
  }
  return out;
}
