// How a 3D figure walks from one place to another: where its body is on each frame, and where each foot is.
// The step's phase comes from the distance walked, not from the clock, so a foot on the ground stays where it
// landed while the body goes over it, also as the figure speeds up and slows down.
import { clamp, lerp, pathAt, pathDistance, smoother, type PathKey, type Vec3 } from "./math";
import { turnStepsAt, turnedFoot } from "./turnSteps";

export type Walk = {
  /** Metres, on the ground. */
  from: Vec3;
  to: Vec3;
  /** Frame it sets off. */
  start: number;
  /** 1 walks; under 1 strolls, over 1 hurries. */
  energy?: number;
};

/** Design units (900 = the figure's height). */
export const ANKLE_Y = 64;
/** From the ankle back to the heel and forward to the ball of the foot: what a foot turns on. */
const HEEL = 34;
const BALL = 58;

/**
 * Where a foot on the ground stands, from its ankle along the stride (`z`, units) and its `tilt`: the spot under the
 * ankle when the foot lies flat, which stays put while the foot rolls from the heel to the ball (`footAt`).
 */
export function footSpot(z: number, tilt: number) {
  const t = (Math.abs(tilt) * Math.PI) / 180;
  if (tilt < 0) return z + HEEL - HEEL * Math.cos(t);
  if (tilt > 0) return z - BALL + BALL * Math.cos(t);
  return z;
}

export function gait(energy = 1) {
  return {
    /** Units a foot goes ahead of the hip, and as much behind, while it is on the ground. */
    half: lerp(56, 84, clamp((energy - 0.7) / 0.6)),
    /** Share of the cycle a foot is on the ground. */
    ground: 0.62,
    /** Frames for a cycle of two steps. */
    period: lerp(36, 24, clamp((energy - 0.7) / 0.6)),
  };
}

/** Units a cycle of two steps takes the body forward: as far as a foot goes back while it's on the ground. */
export function cycleUnits(energy = 1) {
  const { half, ground } = gait(energy);
  return (2 * half) / ground;
}

/**
 * Where a foot is at `u` (0..1) of its own cycle, relative to its hip: `z` ahead, `y` the ankle over where it
 * stands, `tilt` degrees toes down, `planted` 1 while it bears the weight. It lands on the heel, rolls flat, turns
 * on the ball of the foot and swings ahead.
 */
export function footAt(u: number, energy = 1, stretch = 1) {
  const { ground } = gait(energy);
  const half = gait(energy).half * stretch;
  u = ((u % 1) + 1) % 1;
  if (u < ground) {
    const v = u / ground;
    // The spot under the ankle when the foot lies flat, going back at the body's pace.
    const flat = half * (1 - 2 * v);
    const heel = -16 * (1 - smoother(clamp(v / 0.2)));
    const toes = 34 * smoother(clamp((v - 0.62) / 0.38));
    if (toes > 0) {
      // Turning on the ball of the foot: it stays where it is and the ankle comes up round it.
      const t = (toes * Math.PI) / 180;
      return { z: flat + BALL - BALL * Math.cos(t), y: BALL * Math.sin(t), tilt: toes, planted: 1 };
    }
    const t = (-heel * Math.PI) / 180;
    return { z: flat - HEEL + HEEL * Math.cos(t), y: HEEL * Math.sin(t), tilt: heel, planted: 1 };
  }
  const v = (u - ground) / (1 - ground);
  const t0 = (34 * Math.PI) / 180;
  const from = { z: -half + BALL - BALL * Math.cos(t0), y: BALL * Math.sin(t0) };
  const to = { z: half - HEEL + HEEL * Math.cos(0.28), y: HEEL * Math.sin(0.28) };
  const e = smoother(v);
  return {
    z: lerp(from.z, to.z, e),
    // Clear of the ground in the middle of the swing.
    y: lerp(from.y, to.y, e) + Math.sin(Math.PI * v) * 20,
    tilt: lerp(34, -16, smoother(clamp(v * 1.2))),
    planted: 0,
  };
}

/** Distance (metres) walked by `t` frames after setting off, at `speed` metres a frame, easing in and out over `ramp` frames. */
function travelled(t: number, total: number, speed: number, ramp: number) {
  // A trapezoid of speed; a walk too short for both ramps only ramps.
  const r = Math.min(ramp, total / speed);
  const T = total / speed + r;
  if (t <= 0) return 0;
  if (t >= T) return total;
  if (t < r) return (speed * t * t) / (2 * r);
  if (t > T - r) return total - (speed * (T - t) ** 2) / (2 * r);
  return speed * (t - r / 2);
}

/** Frames a walk takes, ramps included. */
export function walkFrames(w: Walk, metresPerUnit: number) {
  const energy = w.energy ?? 1;
  const total = Math.hypot(w.to[0] - w.from[0], w.to[2] - w.from[2]);
  const speed = (cycleUnits(energy) * metresPerUnit) / gait(energy).period;
  return total / speed + Math.min(12, total / speed);
}

/**
 * Where a walking figure is on `frame`: its place, the way it faces, its step's phase, how much it walks (0..1) and
 * its feet (left, right) relative to their hips.
 *
 * It sets off and stops with one foot right under it and the other in the air: the stride is stretched a little so the
 * walk is a whole number of steps. The foot on the ground is never blended with standing (that would slide it); only
 * the one in the air comes down to stand beside it.
 */
export function walkAt(w: Walk, frame: number, metresPerUnit: number) {
  const energy = w.energy ?? 1;
  const dx = w.to[0] - w.from[0];
  const dz = w.to[2] - w.from[2];
  const total = Math.hypot(dx, dz);
  const { ground, period } = gait(energy);
  const natural = cycleUnits(energy) * metresPerUnit;
  const halves = Math.max(1, Math.round(total / (natural / 2)));
  const stretch = total > 0 ? total / (halves * natural / 2) : 1;
  const cycle = natural * stretch;
  const speed = cycle / period;
  const s = travelled(frame - w.start, total, speed, 12);
  const k = total > 0 ? s / total : 1;
  const edge = cycle * 0.2;
  const on = total > 0 ? smoother(clamp(s / edge)) * smoother(clamp((total - s) / edge)) : 0;
  // The right foot starts in the middle of its time on the ground.
  const phase = ground / 2 + s / cycle;
  const feet = [phase + 0.5, phase].map((u) => {
    const f = footAt(u, energy, stretch);
    return f.planted ? f : { ...f, z: f.z * on, y: f.y * on, tilt: f.tilt * on };
  });
  return {
    pos: [w.from[0] + dx * k, w.from[1], w.from[2] + dz * k] as Vec3,
    heading: total > 0 ? (Math.atan2(dx, dz) * 180) / Math.PI : 0,
    phase,
    on,
    feet,
    distance: s,
  };
}

/** How a walker's pace follows its speed (metres a second): a stroll, a walk, a hurry, then a run past `runFrom`. */
const energyOf = (speed: number, runFrom: number) => lerp(0.75 + 0.35 * Math.min(1, speed / 1.4), 1.7, smoother(clamp((speed - runFrom + 1) / 1.6)));

/** Metres a second along a path at `frame`, from half a frame either side. */
function speedAt(path: readonly PathKey[], frame: number, fps: number) {
  const before = pathAt(path, frame - 0.5);
  const after = pathAt(path, frame + 0.5);
  return Math.hypot(after[0] - before[0], after[2] - before[2]) * fps;
}

type Phases = { from: number; cycles: Float64Array; stretch: number };
const PHASES = new Map<string, Phases>();
const PHASES_KEPT = 64;

/**
 * Steps taken along a path by each frame, added up frame by frame with the stride of that frame's pace: the step's
 * phase only goes forward, also as the walker speeds up and slows down, so the feet keep landing in turn. `stretch`
 * makes the whole walk a whole number of steps. Made once per path (one pass over its frames, about 1 µs a frame)
 * and kept by the path's keys, as `direct()` gives a new array each frame.
 */
function phasesOf(path: readonly PathKey[], fps: number, unit: number, runFrom: number): Phases {
  const key = `${fps}|${unit}|${runFrom}|${path.map((k) => `${k.at},${k.pos.join(",")},${k.ease ?? ""}`).join(";")}`;
  const known = PHASES.get(key);
  if (known) return known;
  const from = Math.floor(path[0].at);
  const to = Math.ceil(path[path.length - 1].at);
  const cycles = new Float64Array(Math.max(1, to - from + 1));
  for (let f = from + 1; f <= to; f++) {
    const ds = pathDistance(path, f) - pathDistance(path, f - 1);
    const natural = cycleUnits(energyOf(speedAt(path, f - 0.5, fps), runFrom)) * unit;
    cycles[f - from] = cycles[f - from - 1] + ds / natural;
  }
  const total = cycles[cycles.length - 1];
  const made = { from, cycles, stretch: total > 0 ? total / (Math.max(1, Math.round(total * 2)) / 2) : 1 };
  if (PHASES.size >= PHASES_KEPT) PHASES.delete(PHASES.keys().next().value as string);
  PHASES.set(key, made);
  return made;
}

/**
 * Walks a sampled `path` (as `direct()` passes), keeping the feet in step with the
 * metres walked along each leg so they never slide and settle cleanly when stopping.
 */
export function pathWalkAt(path: readonly PathKey[], frame: number, fps: number, metresPerUnit: number, runFrom = 2.6) {
  const pos = pathAt(path, frame);
  const before = pathAt(path, frame - 0.5);
  const after = pathAt(path, frame + 0.5);
  const dir: Vec3 = [after[0] - before[0], 0, after[2] - before[2]];
  const speed = Math.hypot(dir[0], dir[2]) * fps;
  let lookDir = dir;
  for (let f = frame; Math.hypot(lookDir[0], lookDir[2]) < 1e-4 && f > path[0].at; f -= 2) {
    const a = pathAt(path, f - 2);
    const b = pathAt(path, f);
    lookDir = [b[0] - a[0], 0, b[2] - a[2]];
  }
  const heading = Math.hypot(lookDir[0], lookDir[2]) > 1e-4 ? (Math.atan2(lookDir[0], lookDir[2]) * 180) / Math.PI : 0;
  const energy = energyOf(speed, runFrom);
  const { ground } = gait(energy);
  const s = pathDistance(path, frame);
  const total = pathDistance(path, path[path.length - 1].at);
  const steps = phasesOf(path, fps, metresPerUnit, runFrom);
  const stretch = steps.stretch;
  const cycle = cycleUnits(energy) * metresPerUnit * stretch;
  const edge = cycle * 0.2;
  const on = total > 0 && speed > 0.02 ? smoother(clamp(s / edge)) * smoother(clamp((total - s) / edge)) * smoother(clamp(speed / 0.35)) : 0;
  // Between two frames of the table, as a figure may be drawn between frames.
  const x = clamp(frame - steps.from, 0, steps.cycles.length - 1);
  const i = Math.floor(x);
  const done = lerp(steps.cycles[i], steps.cycles[Math.min(i + 1, steps.cycles.length - 1)], x - i);
  const phase = ground / 2 + done / stretch;
  const feet = [phase + 0.5, phase].map((u) => {
    const f = footAt(u, energy, stretch);
    return f.planted ? f : { ...f, z: f.z * on, y: f.y * on, tilt: f.tilt * on };
  });
  return { pos, heading, phase, on, feet, distance: s, energy };
}

/** Units from the body's middle to each ankle, for a figure of the usual width (`Figure`'s `TW * 0.27`). */
const ANKLE_OUT = 176 * 0.27;

export type Footfall = {
  /** The frame the heel lands, of the world the figure is in. */
  frame: number;
  foot: "L" | "R";
  /** Metres on the ground where it lands: x and z of the world. */
  at: readonly [number, number];
  /** Metres a second the body goes then: a run lands harder than a stroll. */
  speed: number;
};

/**
 * Every frame a figure puts a foot down, and where: pure, from the same `walk` or `path` the figure gets (`Figure`'s
 * props, or what `direct()` passes it), so it runs without a browser. `height` is the figure's in metres (its
 * design's `height` times `scale`, 1.7 by default). A landing is the frame a foot's `planted` turns on while the
 * figure walks (`on` over 0.2); the slow first and last steps count too. About 2 µs a frame.
 *
 * With `turn` (degrees a frame, as `Figure` takes it; `actorTurn(scene, name)` in a directed scene) it also gives the
 * steps it takes turning on the spot (`turnStepsAt`), on the frames from `from` to `to` it isn't walking; `where`
 * says where it stands on a frame (`scene.where(name, f)`), else the end of its walk or path, else the origin.
 */
export function footfalls(o: {
  walk?: Walk;
  path?: readonly PathKey[];
  turn?: (frame: number) => number;
  where?: (frame: number) => Vec3 | null;
  fps: number;
  height?: number;
  runFrom?: number;
  from?: number;
  to?: number;
}): Footfall[] {
  const unit = (o.height ?? 1.7) / 900;
  const path = o.path && o.path.length > 0 ? o.path : null;
  if (!o.walk && !path && !o.turn) return [];
  const first = o.from ?? (o.walk ? Math.floor(o.walk.start) : path ? Math.floor(path[0].at) : 0);
  const last = o.to ?? (o.walk ? Math.ceil(o.walk.start + walkFrames(o.walk, unit)) + 1 : path ? Math.ceil(path[path.length - 1].at) + 1 : first);
  const walking = o.walk || path;
  const at = (f: number) => (o.walk ? { ...walkAt(o.walk, f, unit), energy: o.walk.energy ?? 1 } : pathWalkAt(path!, f, o.fps, unit, o.runFrom));
  const out: Footfall[] = [];
  let before = walking ? at(first - 1) : null;
  let turnedBefore = o.turn ? turnStepsAt(o.turn, first - 1) : null;
  for (let f = first; f <= last; f++) {
    const now = walking ? at(f) : null;
    if (now && before) {
      for (const i of [0, 1] as const) {
        if (!now.feet[i].planted || before.feet[i].planted || now.on < 0.2) continue;
        const h = (now.heading * Math.PI) / 180;
        const side = (i ? 1 : -1) * ANKLE_OUT * unit;
        const ahead = now.feet[i].z * unit;
        // The figure's +x is its right and +z its front, turned by its heading about the upright.
        out.push({
          frame: f,
          foot: i ? "R" : "L",
          at: [round3(now.pos[0] + side * Math.cos(h) + ahead * Math.sin(h)), round3(now.pos[2] - side * Math.sin(h) + ahead * Math.cos(h))],
          speed: round3(Math.hypot(now.pos[0] - before.pos[0], now.pos[2] - before.pos[2]) * o.fps),
        });
      }
    }
    // Turning on the spot, as `Figure` does it: only while it doesn't walk.
    const turned = o.turn ? turnStepsAt(o.turn, f) : null;
    if (turned && turnedBefore && !(now && now.on > 0.01)) {
      const stands = o.where?.(f) ?? (o.walk ? o.walk.to : path ? path[path.length - 1].pos : [0, 0, 0]);
      for (const i of [0, 1] as const) {
        const was = turnedBefore.feet[i];
        if (!turned.feet[i].planted || was.planted || was.lift < 0.5) continue;
        const [x, z] = turnedFoot((i ? 1 : -1) * ANKLE_OUT, 0, turned.feet[i].yaw);
        const h = (turned.yaw * Math.PI) / 180;
        out.push({
          frame: f,
          foot: i ? "R" : "L",
          at: [round3(stands[0] + (x * Math.cos(h) + z * Math.sin(h)) * unit), round3(stands[2] + (-x * Math.sin(h) + z * Math.cos(h)) * unit)],
          // A short step round: as soft as a slow walk.
          speed: 0.4,
        });
      }
    }
    before = now;
    turnedBefore = turned;
  }
  return out;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

