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
const { BREATH_FRAMES, breathBits, exhaleAt } = await kit("breath");
const { PICTURE_FINISH } = await kit("pipeline");

describe("the picture's finish", () => {
  it("starts with everything on in the real look and no shade in the drawn one", () => {
    expect(PICTURE_FINISH.real).toEqual({ occlusion: 1, grain: 1, shutter: 0.25, rays: 1, bokeh: 1 });
    expect(PICTURE_FINISH.toon.occlusion).toBe(0);
  });
});

describe("breath in the cold", () => {
  it("breathes out while the chest falls, in the rhythm of `breathe`", () => {
    for (const seed of [1, 2, 7]) {
      let out = 0;
      for (let f = 0; f < BREATH_FRAMES; f++) {
        const e = exhaleAt(f, seed);
        expect(e).toBeGreaterThanOrEqual(0);
        expect(e).toBeLessThanOrEqual(1);
        // `breathe` moves the chest with sin(a): breathing out is where it goes down.
        const a = (f / BREATH_FRAMES + seed * 0.37) * Math.PI * 2;
        if (e > 0.05) expect(Math.cos(a)).toBeLessThan(0);
        if (e > 0) out++;
      }
      expect(out).toBeGreaterThan(BREATH_FRAMES * 0.4);
      expect(out).toBeLessThan(BREATH_FRAMES * 0.6);
    }
  });

  it("keeps breathing out while someone talks", () => {
    for (let f = 0; f < BREATH_FRAMES; f++) expect(exhaleAt(f, 3, 1)).toBeGreaterThanOrEqual(0.75);
  });

  it("is a pure function of the frame: the same puffs, few, faint and going out of the mouth", () => {
    const o = { seed: 4, mouth: [0, 0, 0] as const, unit: 1 };
    for (let frame = 0; frame < 200; frame += 7) {
      const bits = breathBits(frame, 30, o);
      expect(breathBits(frame, 30, o)).toEqual(bits);
      expect(bits.length).toBeLessThanOrEqual(Math.ceil(26 / 2) + 2);
      for (const b of bits) {
        expect(b.alpha).toBeLessThanOrEqual(0.32);
        expect(b.pos[2]).toBeGreaterThan(0);
        expect(b.pos[2]).toBeLessThan(0.6);
        expect(b.size).toBeLessThan(0.3);
      }
    }
  });

  it("scales with the space it is drawn in", () => {
    const at = (unit: number) => breathBits(40, 30, { seed: 2, talking: () => 1, mouth: [0, 0, 0], unit });
    const m = at(1);
    const d = at(529);
    expect(m.length).toBeGreaterThan(0);
    expect(d[0].pos[2]).toBeCloseTo(m[0].pos[2] * 529, 6);
    expect(d[0].size).toBeCloseTo(m[0].size * 529, 6);
  });
});
