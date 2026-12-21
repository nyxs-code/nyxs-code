// Breath that shows in cold air: when a puff of vapour leaves the mouth and where it goes, as pure functions of the
// frame. A puff at each breath out, in the rhythm `breathe` (poses.ts) moves the chest, and a small one when the mouth
// closes after speaking: spaced puffs, never a cloud held in front of the face. After animation-engine's `Air.breath`
// (Apache-2.0, THIRD_PARTY.md). Drawn by `vapour.tsx`.
import type { Soft } from "./fxreal";
import { clamp, rnd, rnd1, smoother, type Vec3 } from "./math";

/** Frames of one breath: the same as `breathe` in poses.ts. */
export const BREATH_FRAMES = 62;
/** Share of a breath, from the moment the chest starts to fall, that a breath's puff takes to leave the mouth. */
const PUFF_SPAN = 0.16;
/** Frames the mouth must have been open before it closes for a puff, and the fewest frames between two talking puffs. */
const SPOKE = 6;
const TALK_GAP = 14;
/** Seconds a puff lives. */
const LIFE = 0.8;

/** 0..1: how hard a breath's puff leaves the mouth at a frame: a short pulse as the chest starts to fall. */
export function exhaleAt(frame: number, seed: number): number {
  const p = (((frame / BREATH_FRAMES + seed * 0.37 - 0.25) % 1) + 1) % 1;
  return p < PUFF_SPAN ? Math.sin((p / PUFF_SPAN) * Math.PI) : 0;
}

/** Whether the mouth closes at frame `f` after speaking: the end of a phrase or a word said out. */
function closesAt(talking: (frame: number) => number, f: number): boolean {
  if (talking(f) > 0.12 || talking(f - 1) <= 0.12) return false;
  let open = 0;
  for (let i = 1; i <= SPOKE; i++) if (talking(f - i) > 0.25) open++;
  return open >= SPOKE - 1;
}

/** Whether a talking puff starts at `f`: the mouth closes after speaking, at most once every `TALK_GAP` frames. */
export function talkPuffAt(talking: ((frame: number) => number) | undefined, f: number): number {
  if (!talking || !closesAt(talking, f)) return 0;
  for (let g = f - TALK_GAP; g < f; g++) if (closesAt(talking, g)) return 0;
  return 1;
}

/** Frames a talking puff takes to leave the mouth. */
const TALK_PULSE = 6;

/** 0..1: how hard a talking puff leaves the mouth at `f`: a short pulse from each `talkPuffAt`. */
function talkPulseAt(talking: ((frame: number) => number) | undefined, f: number): number {
  if (!talking) return 0;
  for (let d = 0; d < TALK_PULSE; d++) if (talkPuffAt(talking, f - d)) return Math.sin(((d + 0.5) / TALK_PULSE) * Math.PI);
  return 0;
}

export type BreathOptions = {
  seed: number;
  talking?: (frame: number) => number;
  /** Where the mouth is, in the space the bits are drawn in. */
  mouth: Vec3;
  /** That space's units in a metre. */
  unit: number;
  size?: number;
  /** The world's wind, carried as a world offset (`Soft.drift`, metres). */
  wind?: { strength: number; dir: readonly [number, number] };
};

/**
 * The puffs of a breath at a frame, in a space where the mouth is at `mouth`, +z is the way the face looks and
 * `unit` is how many of its units make a metre. A puff is born a few centimetres in front of the lips, goes away
 * forward and a little up, grows, thins and is gone in under a second. Everything comes from the frame.
 */
export function breathBits(frame: number, fps: number, o: BreathOptions): Soft[] {
  const life = Math.max(8, Math.round(LIFE * fps));
  const k = o.unit * (o.size ?? 1);
  const bits: Soft[] = [];
  for (let f = frame - life + 1; f <= frame; f++) {
    // Talking: only the small puff as a phrase ends; the breath's own puff, smaller, keeps its rhythm.
    const speaking = o.talking ? o.talking(f) > 0.12 || o.talking(f - SPOKE) > 0.12 : false;
    const breath = exhaleAt(f, o.seed) * (speaking ? 0.6 : 1);
    const talk = talkPulseAt(o.talking, f) * 0.8;
    const e = Math.max(breath, talk);
    // A puff every other frame of its pulse, so it is a few soft blobs and not a stream.
    if (e < 0.05 || f % 2 !== 0) continue;
    const t = (frame - f) / life;
    const go = 1 - (1 - t) ** 2;
    const side = rnd1("bx", o.seed, f);
    const away = 0.035 + 0.28 * go * (0.85 + 0.3 * rnd("bz", o.seed, f));
    const w = o.wind ? o.wind.strength * 0.7 * t ** 1.5 : 0;
    bits.push({
      pos: [
        o.mouth[0] + side * 0.04 * go * k,
        // Out level, then warm air lifts it.
        o.mouth[1] + (0.01 + 0.09 * t * t) * k,
        o.mouth[2] + away * k,
      ],
      size: (0.04 + 0.2 * Math.sqrt(t)) * k * (0.6 + 0.4 * e),
      spin: side * 3 + t * 0.8,
      // Shows from a few centimetres off the lips, at its densest ~8 cm out, and fades as it spreads.
      alpha: 0.45 * e * smoother(clamp(t * 10)) * (1 - smoother(t)),
      drift: o.wind ? [o.wind.dir[0] * w, 0, o.wind.dir[1] * w] : undefined,
    });
  }
  return bits;
}
