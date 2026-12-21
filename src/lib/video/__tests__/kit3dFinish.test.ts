import { describe, expect, it, vi } from "vitest";

// Remotion is only installed in the runtime. The kit takes a seeded number from it, nothing else.
vi.mock("remotion", () => ({
  random: (seed: string) => {
    let h = 2166136261;
    for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  },
}));

// Loaded by path at run time: the kit is typed with the runtime's packages, not the app's.
const kit = (file: string) => import(/* @vite-ignore */ `../../../../src-tauri/resources/video-template/nyxs/kit3d/${file}.ts`);
const { BREATH_FRAMES, breathBits, exhaleAt, talkPuffAt } = await kit("breath");
const { PICTURE_FINISH } = await kit("pipeline");

describe("the picture's finish", () => {
  it("starts with everything on in the real look and no shade in the drawn one", () => {
    expect(PICTURE_FINISH.real).toEqual({ occlusion: 1, grain: 1, shutter: 0.25, rays: 1, bokeh: 1 });
    expect(PICTURE_FINISH.toon.occlusion).toBe(0);
  });
});

/** A frame where a breath's puffs are well out of the mouth. */
const puffing = (seed: number) => {
  for (let f = 0; f < 200; f++) if (breathBits(f, 30, { seed, mouth: [0, 0, 0], unit: 1 }).length >= 3) return f + 8;
  throw new Error("no puff");
};

describe("breath in the cold", () => {
  it("lets out one short puff per breath, as the chest starts to fall", () => {
    for (const seed of [1, 2, 7]) {
      let on = 0;
      for (let f = 0; f < BREATH_FRAMES; f++) {
        const e = exhaleAt(f, seed);
        expect(e).toBeGreaterThanOrEqual(0);
        expect(e).toBeLessThanOrEqual(1);
        // `breathe` moves the chest with sin(a): the puff comes where it starts going down.
        const a = (f / BREATH_FRAMES + seed * 0.37) * Math.PI * 2;
        if (e > 0.05) expect(Math.cos(a)).toBeLessThan(0.05);
        if (e > 0) on++;
      }
      expect(on).toBeGreaterThan(5);
      expect(on).toBeLessThan(BREATH_FRAMES * 0.2);
    }
  });

  it("while talking, puffs only when the mouth closes after speaking, spaced out", () => {
    // Speech of 20 frames, a pause of 6, again and again.
    const talking = (f: number) => (((f % 26) + 26) % 26 < 20 ? 0.6 : 0.02);
    const at: number[] = [];
    for (let f = 0; f < 200; f++) if (talkPuffAt(talking, f) > 0) at.push(f);
    expect(at.length).toBeGreaterThan(5);
    for (const f of at) expect(((f % 26) + 26) % 26).toBe(20);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(14);
    // A mouth that keeps moving never fills the air.
    expect(Array.from({ length: 120 }, (_, f) => talkPuffAt(() => 0.5, f)).every((v) => v === 0)).toBe(true);
  });

  it("is born in front of the lips and goes away: faint, never on the mouth, gone in under a second", () => {
    const talking = (f: number) => (((f % 26) + 26) % 26 < 20 ? 0.6 : 0.02);
    for (const o of [{ seed: 4, mouth: [0, 0, 0] as const, unit: 1 }, { seed: 4, talking, mouth: [0, 0, 0] as const, unit: 1 }]) {
      for (let frame = 0; frame < 200; frame += 3) {
        const bits = breathBits(frame, 30, o);
        expect(breathBits(frame, 30, o)).toEqual(bits);
        expect(bits.length).toBeLessThanOrEqual(14);
        for (const b of bits) {
          expect(b.alpha).toBeLessThanOrEqual(0.45);
          expect(b.pos[2]).toBeGreaterThanOrEqual(0.035);
          expect(b.pos[2]).toBeLessThan(0.5);
          expect(b.pos[1]).toBeGreaterThan(0);
          expect(b.size).toBeLessThan(0.25);
          // Close to the lips it is nearly invisible.
          if (b.pos[2] < 0.045) expect(b.alpha).toBeLessThan(0.05);
        }
      }
    }
  });

  it("drifts with the world's wind", () => {
    const f = puffing(2);
    const still = breathBits(f, 30, { seed: 2, mouth: [0, 0, 0], unit: 1 });
    const windy = breathBits(f, 30, { seed: 2, mouth: [0, 0, 0], unit: 1, wind: { strength: 1, dir: [1, 0] } });
    expect(still.length).toBeGreaterThan(0);
    expect(still.every((b: { drift?: unknown }) => !b.drift)).toBe(true);
    expect(Math.max(...windy.map((b: { drift: number[] }) => b.drift[0]))).toBeGreaterThan(0.05);
  });

  it("scales with the space it is drawn in", () => {
    const f = puffing(2);
    const at = (unit: number) => breathBits(f, 30, { seed: 2, mouth: [0, 0, 0], unit });
    const m = at(1);
    const d = at(529);
    expect(m.length).toBeGreaterThan(0);
    expect(d[0].pos[2]).toBeCloseTo(m[0].pos[2] * 529, 6);
    expect(d[0].size).toBeCloseTo(m[0].size * 529, 6);
  });
});
