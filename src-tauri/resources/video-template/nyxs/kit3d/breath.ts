// Breath that shows in cold air: when a puff of vapour leaves the mouth and where it goes, as pure functions of the
// frame. In the rhythm `breathe` (poses.ts) moves the chest, so the puff comes as the chest falls. After
// animation-engine's `Air.breath` (Apache-2.0, THIRD_PARTY.md). Drawn by `vapour.tsx`.
import type { Soft } from "./fxreal";
import { clamp, rnd, rnd1, smoother, type Vec3 } from "./math";

/** Frames of one breath: the same as `breathe` in poses.ts. */
export const BREATH_FRAMES = 62;

/** 0..1: how hard someone breathes out at a frame, in the phase `breathe` gives the same `seed`; talking breathes out too. */
export function exhaleAt(frame: number, seed: number, talking = 0): number {
  const a = (frame / BREATH_FRAMES + seed * 0.37) * Math.PI * 2;
  // The chest falls while the sine of `breathe` goes down.
  const out = Math.max(0, -Math.cos(a)) ** 1.5;
  return Math.max(out, 0.75 * clamp(talking));
}

/**
 * The puffs of a breath at a frame, in a space where the mouth is at `mouth`, +z is the way the face looks and
 * `unit` is how many of its units make a metre. Everything comes from the frame: a puff born at frame `f` is
 * where its age puts it.
 */
export function breathBits(frame: number, fps: number, o: { seed: number; talking?: (frame: number) => number; mouth: Vec3; unit: number; size?: number }): Soft[] {
  const life = Math.max(8, Math.round(0.85 * fps));
  const every = Math.max(1, Math.round(fps / 15));
  const k = o.unit * (o.size ?? 1);
  const bits: Soft[] = [];
  for (let f = Math.floor((frame - life) / every) * every; f <= frame; f += every) {
    const t = (frame - f) / life;
    if (t < 0 || t >= 1) continue;
    const e = exhaleAt(f, o.seed, o.talking?.(f) ?? 0);
    if (e < 0.04) continue;
    const go = 1 - (1 - t) ** 2;
    const side = rnd1("bx", o.seed, f);
    bits.push({
      pos: [
        o.mouth[0] + (side * 0.05 * t + Math.cos(9 * t + f) * 0.015) * k,
        // Out a little low, then warm air lifts it.
        o.mouth[1] + (-0.05 * t + 0.13 * t * t) * k,
        o.mouth[2] + (0.02 + 0.42 * go * (0.8 + 0.4 * rnd("bz", o.seed, f))) * k,
      ],
      size: (0.05 + 0.24 * Math.sqrt(t)) * k,
      spin: side * 3 + t * 0.8,
      alpha: 0.32 * e * Math.min(1, t * 7) * (1 - smoother(t)),
    });
  }
  return bits;
}
