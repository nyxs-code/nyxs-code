import { describe, expect, it } from "vitest";
import { bestMoments, change, NUMBERS, pack, scores, spaced, unit } from "../../../../src-tauri/resources/video-template/nyxs/lib/pictureMath.mjs";
import { PICTURE_BYTES, shotFinder, SIDE } from "../../../../src-tauri/resources/video-template/nyxs/lib/shotCuts.mjs";
import { encode, readVocabulary, wordsOf } from "../../../../src-tauri/resources/video-template/nyxs/lib/wordpiece.mjs";

type Picture = Uint8Array;
const FPS = 30;

/** A picture of its own for each `seed`, moved to the side. */
function scene(seed: number, moved = 0): Picture {
  const p = new Uint8Array(PICTURE_BYTES);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      for (let c = 0; c < 3; c++) p[(y * SIDE + x) * 3 + c] = 128 + 110 * Math.sin((x + moved) * (0.2 + seed * 0.13) + y * (0.1 + seed * 0.07) + c * seed);
    }
  }
  return p;
}
const mix = (a: Picture, b: Picture, share: number): Picture => a.map((v, i) => v + (b[i] - v) * share);
const look = (pictures: Picture[]) => {
  const finder = shotFinder(FPS);
  for (const p of pictures) finder.push(p);
  return finder.end();
};
const still = (seed: number, n: number, speed = 0) => Array.from({ length: n }, (_, i) => scene(seed, i * speed));

describe("shotFinder", () => {
  it("finds each cut on its frame, also with the camera moving", () => {
    const { cuts, fades } = look([...still(1, 40), ...still(2, 35, 0.05), ...still(3, 50)]);
    expect(cuts).toEqual([40, 75]);
    expect(fades).toEqual([]);
  });

  it("doesn't take a flash, or a camera that moves, for a cut", () => {
    const flash = [...still(1, 30), new Uint8Array(PICTURE_BYTES).fill(255), ...still(1, 30)];
    expect(look(flash)).toMatchObject({ cuts: [], fades: [] });
    expect(look(still(1, 90, 0.4)).cuts).toEqual([]);
  });

  it("finds a fade by its middle, apart from the cuts", () => {
    const fade = Array.from({ length: 12 }, (_, i) => mix(scene(1), scene(4), (i + 1) / 13));
    const { cuts, fades } = look([...still(1, 40), ...fade, ...still(4, 40)]);
    expect(cuts).toEqual([]);
    expect(fades).toHaveLength(1);
    expect(Math.abs(fades[0] - 46)).toBeLessThanOrEqual(2);
  });

  it("has nothing to say of a single picture, or none", () => {
    expect(look([scene(1)])).toEqual({ count: 1, cuts: [], fades: [] });
    expect(look([])).toEqual({ count: 0, cuts: [], fades: [] });
  });
});

describe("the picture search", () => {
  const vector = (at: number, other = 0) => unit(Array.from({ length: NUMBERS }, (_, i) => (i === at ? 1 : i === at + 1 ? other : 0)));

  it("keeps a picture in bytes without changing how alike it is", () => {
    const text = unit(Array.from({ length: NUMBERS }, (_, i) => Math.sin(i)));
    const picture = unit(Array.from({ length: NUMBERS }, (_, i) => Math.sin(i) + Math.cos(i * 3)));
    const exact = text.reduce((n: number, v: number, i: number) => n + v * picture[i], 0);
    const packed = new Int8Array([...pack(vector(3)), ...pack(picture)]);
    const [far, near] = scores(text, packed);
    expect(near).toBeCloseTo(exact, 2);
    expect(Math.abs(far)).toBeLessThan(0.1);
  });

  it("brings the best moment of each place, and stops where nothing looks like it", () => {
    const files = [
      { id: "a", times: [0, 2, 4, 30], scores: [0.29, 0.3, 0.28, 0.285] },
      { id: "b", times: [0, 2], scores: [0.295, 0.2] },
      { id: "c", times: [0], scores: [0.24] },
    ];
    expect(bestMoments(files, 9).map((m: { id: string; secs: number }) => [m.id, m.secs])).toEqual([["a", 2], ["b", 0], ["a", 30]]);
    expect(bestMoments(files, 1)).toHaveLength(1);
    expect(bestMoments([{ id: "a", times: [0], scores: [0.15] }], 9)).toEqual([]);
    expect(bestMoments([], 9)).toEqual([]);
  });

  it("looks every couple of seconds at what there is", () => {
    expect(spaced([0, 0.5, 1, 1.5, 2, 2.5, 4.1, 4.4], 1.5)).toEqual([0, 3, 6]);
  });

  it("tells a still picture from a new one", () => {
    expect(change(scene(1), scene(1))).toBe(0);
    expect(change(scene(1), scene(2))).toBeGreaterThan(10);
  });
});

describe("wordpiece", () => {
  const vocabulary = readVocabulary(["[PAD]", "[UNK]", "[CLS]", "[SEP]", "un", "bar", "##ca", "##cos", "á", "湖", "?", ""].join("\n"));

  it("reads words by their longest pieces, with their accents", () => {
    expect(encode("un barca", vocabulary)).toEqual([2, 4, 5, 6, 3]);
    expect(encode("barcos?", vocabulary)).toEqual([2, 5, 7, 10, 3]);
    expect(encode("á zzz 湖湖", vocabulary)).toEqual([2, 8, 1, 9, 9, 3]);
  });

  it("splits by spaces, signs and ideographs", () => {
    expect(wordsOf("l'été\tà 湖の, sí")).toEqual(["l", "'", "été", "à", "湖", "の", ",", "sí"]);
  });
});
