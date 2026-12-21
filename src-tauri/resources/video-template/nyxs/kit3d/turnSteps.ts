// How a figure turns on the spot: never faster than `MAX_TURN` degrees a frame, and stepping round as it turns
// instead of pivoting on its feet. Pure: the figure, `footfalls()` and the tests use the same functions.
//
// Each foot keeps its way in the world while it bears weight; the body turns over the feet, and when it is twisted
// more than `TWIST` over them the foot that didn't step last steps round, `STEP` frames in the air, to where the body
// will be when it lands. Once the body stops, a last step puts the feet straight under it. All of it is worked out
// from the last stretch of `SETTLE` still frames, the same from any frame, so out-of-order frames of a check or a
// render agree.
//
// Costs: a frame replays the frames since that still stretch (at most `REACH`, a few µs), kept by the turn
// function (Directed gives one per character and scene), so each frame is worked out once.

import { pathAt, type PathKey, type Vec3 } from "./math";

// What it reads of a directed scene (`direct.ts`'s `ActorState` and `Scene`), by shape: importing their types would
// bring the whole kit into every pure file that walks.
type Facing = { yaw?: number; face: number | "auto" | "back"; path?: readonly PathKey[]; position?: Vec3 };
type Directed = { actor(name: string, frame: number): Facing | null; lens(frame: number): { pos: Vec3 } };

/** Degrees a figure turns at most from one frame to the next: a turn that flips is eased round. */
export const MAX_TURN = 15;
/** Degrees the body may be twisted over its feet before a foot steps round. */
const TWIST = 20;
/** Frames a turning step is in the air. */
const STEP = 5;
/** Frames ahead of its landing the step aims at, so it lands a little ahead of a body still turning. */
const LEAD = 2;
/** Degrees of twist a last step straightens once the body is still: any, so a rest always starts square. */
const SQUARE = 0.05;
/** Design units a foot rises as it swings round. */
const LIFT = 14;
/** Frames told the same turn (under `STILL` degrees apart) that make a rest: the turn's steps start from one. */
const SETTLE = 30;
const STILL = 0.3;
/** Frames looked back for that rest. A turn longer than that (kept facing a camera that circles for 20 s) starts from 20 s back. */
const REACH = 600;

/** One foot while turning: degrees it is turned in the body's space, design units up, and whether it bears weight. */
export type TurnFoot = { yaw: number; lift: number; planted: 0 | 1 };
/** Where it faces (degrees, unwrapped: it may pass 360), its feet, and `on` 1 while a foot is in the air. */
export type TurnStep = { yaw: number; feet: [TurnFoot, TurnFoot]; on: number };

/** Degrees from `a` to `b` the short way round. */
const towards = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (t: number) => {
  const x = clamp01(t);
  return x * x * x * (x * (x * 6 - 15) + 10);
};

const KEPT = new WeakMap<object, Map<number, TurnStep>>();

/**
 * Where a figure that turns by `turn` (degrees a frame; NaN where it isn't told) faces at `frame`, and its feet. A
 * figure standing still has both feet straight under it.
 */
export function turnStepsAt(turn: (frame: number) => number, frame: number): TurnStep {
  let kept = KEPT.get(turn);
  if (!kept) KEPT.set(turn, (kept = new Map()));
  const known = kept.get(frame);
  if (known) return known;
  const made = solve(turn, frame);
  kept.set(frame, made);
  return made;
}

function solve(turn: (frame: number) => number, frame: number): TurnStep {
  // What it is told, held where it isn't told anything.
  const told = new Map<number, number>();
  const raw = (f: number): number => {
    const v = told.get(f);
    if (v !== undefined) return v;
    let got = turn(f);
    if (!Number.isFinite(got)) {
      got = NaN;
      for (let g = f - 1; g >= f - REACH && Number.isNaN(got); g--) {
        const x = turn(g);
        if (Number.isFinite(x)) got = x;
      }
      if (Number.isNaN(got)) got = 0;
    }
    told.set(f, got);
    return got;
  };
  const still = (f: number) => Math.abs(towards(raw(f - 1), raw(f))) < STILL;
  // Frames told the same turn one after another, the same seen from any of them: from `a` to `b`.
  const blockOf = (g: number): [number, number] => {
    let a = g;
    while (a > frame - REACH && still(a)) a--;
    let b = g;
    while (b < frame && still(b + 1)) b++;
    return [a, b];
  };
  // The turn's start: the last frame of the last rest before this frame's own stretch, or this frame in a rest.
  let start = frame - REACH;
  for (let g = frame; g > frame - REACH; ) {
    const [a, b] = blockOf(g);
    if (b - a >= SETTLE) {
      start = b;
      break;
    }
    g = a - 1;
  }
  // Eased from there: never more than MAX_TURN a frame, unwrapped so that it never jumps by a whole turn.
  const eased = [raw(start)];
  const at = (f: number) => {
    if (f <= start) return eased[0];
    while (start + eased.length - 1 < f) {
      const g = start + eased.length;
      const last = eased[eased.length - 1];
      eased.push(last + Math.max(-MAX_TURN, Math.min(MAX_TURN, towards(last, raw(g)))));
    }
    return eased[f - start];
  };
  // The feet from the rest: straight under the body, then each step as it comes.
  const feet = [at(start), at(start)];
  let stepping: { i: 0 | 1; from: number; to: number; at: number } | null = null;
  let last: 0 | 1 = 1;
  for (let g = start + 1; g <= frame; g++) {
    const body = at(g);
    if (stepping && g - stepping.at >= STEP) {
      feet[stepping.i] = stepping.to;
      stepping = null;
    }
    if (!stepping) {
      const next: 0 | 1 = last === 0 ? 1 : 0;
      const twist = Math.max(Math.abs(body - feet[0]), Math.abs(body - feet[1]));
      const resting = Math.abs(body - at(g - 1)) < 0.01;
      if (twist > TWIST || (resting && twist > SQUARE)) {
        stepping = { i: next, from: feet[next], to: at(g + STEP + LEAD), at: g };
        last = next;
      }
    }
  }
  const yaw = at(frame);
  const made = [0, 1].map((i): TurnFoot => {
    if (!stepping || stepping.i !== i) return { yaw: feet[i] - yaw, lift: 0, planted: 1 };
    const k = (frame - stepping.at) / STEP;
    return { yaw: stepping.from + (stepping.to - stepping.from) * smooth(k) - yaw, lift: LIFT * Math.sin(Math.PI * k), planted: 0 };
  }) as [TurnFoot, TurnFoot];
  // Exactly straight when nothing is left to straighten, as a figure that never turned stands.
  for (const f of made) if (Math.abs(f.yaw) < 1e-9) f.yaw = 0;
  return { yaw, feet: made, on: stepping ? 1 : 0 };
}

/** Where a foot at (`x`, `z`) of the body's space stands once turned `yaw` degrees about the body's middle. */
export function turnedFoot(x: number, z: number, yaw: number): [number, number] {
  const r = (yaw * Math.PI) / 180;
  return [x * Math.cos(r) + z * Math.sin(r), -x * Math.sin(r) + z * Math.cos(r)];
}

/**
 * Degrees a figure turns. Turned to someone or something, the scene gives the real bearing (`yaw`) and that is it:
 * from the side, two people facing each other are seen in profile. Otherwise the scene's `face` says -1 (profile to
 * screen left), 0 (to the camera) or 1 (profile to screen right), as seen from this frame's camera.
 */
export function turnFor(now: Facing, frame: number, camera: Vec3): number | undefined {
  if (now.yaw !== undefined) return now.yaw;
  if (now.face === "auto") return undefined;
  const at = now.path?.length ? pathAt(now.path, frame) : (now.position ?? [0, 0, 0]);
  const toCamera = (Math.atan2(camera[0] - at[0], camera[2] - at[2]) * 180) / Math.PI;
  return toCamera + (now.face === "back" ? 180 : now.face * 90);
}

const ACTOR_TURNS = new WeakMap<Directed, Map<string, (frame: number) => number>>();

/**
 * A character's turn in a directed scene, frame by frame: NaN where it isn't in the scene or follows its walk. One
 * function per scene and name, each frame read once, so its steps on the spot are worked out once (`turnStepsAt`).
 * `<Actor>` gives it to the figure; `footfalls({ turn })` takes it for the steps' sounds, with no browser.
 */
export function actorTurn(scene: Directed, name: string): (frame: number) => number {
  let named = ACTOR_TURNS.get(scene);
  if (!named) ACTOR_TURNS.set(scene, (named = new Map()));
  const known = named.get(name);
  if (known) return known;
  const seen = new Map<number, number>();
  const made = (frame: number) => {
    const kept = seen.get(frame);
    if (kept !== undefined) return kept;
    const now = scene.actor(name, frame);
    const v = (now ? turnFor(now, frame, scene.lens(frame).pos) : undefined) ?? NaN;
    seen.set(frame, v);
    return v;
  };
  named.set(name, made);
  return made;
}
