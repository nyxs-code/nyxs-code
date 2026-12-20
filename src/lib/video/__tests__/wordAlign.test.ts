import { describe, expect, it } from "vitest";
import { alignWords, isUnspaced, pausesOf, pausesWithin, splitWords, spreadWords, wordWeight, type Range } from "@/lib/video/wordAlign";

const RATE = 16000;

/** A tone in each stretch [from, to] (seconds) and near silence elsewhere. */
function speech(seconds: number, voiced: Range[]): Float32Array {
  const out = new Float32Array(seconds * RATE);
  for (let i = 0; i < out.length; i++) out[i] = 0.0005 * Math.sin(i);
  for (const [a, b] of voiced) for (let i = Math.round(a * RATE); i < b * RATE; i++) out[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / RATE);
  return out;
}

describe("pausesOf", () => {
  it("finds the quiet stretches, the short ones aside", () => {
    const pauses = pausesOf(speech(6, [[0.5, 2], [2.04, 3], [3.4, 5.5]]), RATE);
    expect(pauses).toHaveLength(3);
    [[0, 500], [3000, 3400], [5500, 6000]].forEach(([s, e], i) => {
      expect(Math.abs(pauses[i][0] - s)).toBeLessThanOrEqual(20);
      expect(Math.abs(pauses[i][1] - e)).toBeLessThanOrEqual(20);
    });
  });

  it("finds nothing in no sound at all", () => {
    expect(pausesOf(new Float32Array(0), RATE)).toEqual([]);
  });

  it("cuts them to a stretch, from its start", () => {
    expect(pausesWithin([[0, 100], [400, 900], [1500, 1600]], 500, 1500)).toEqual([[0, 400]]);
  });
});

describe("splitWords", () => {
  it("keeps the space before each word", () => {
    expect(splitWords("  Hola,  mundo\ncruel ")).toEqual(["Hola,", " mundo", "\ncruel"]);
  });

  it("takes the words of a language without spaces, with their punctuation", () => {
    const words = splitWords("今天天气很好，我们去公园。");
    expect(words.length).toBeGreaterThan(4);
    expect(words.join("")).toBe("今天天气很好，我们去公园。");
    expect(words.some((w) => w.endsWith("，"))).toBe(true);
    expect(words.every((w) => /[\p{L}]/u.test(w))).toBe(true);
  });

  it("doesn't cut a Latin name or a figure inside one", () => {
    expect(splitWords("我用A/B测试和3.5版本").join("|")).toContain("A/B");
    expect(splitWords("我用A/B测试和3.5版本").join("|")).toContain("3.5");
  });

  it("knows which languages go without spaces", () => {
    expect(isUnspaced("สวัสดีครับ")).toBe(true);
    expect(isUnspaced("안녕하세요 여러분")).toBe(false);
    expect(isUnspaced("Tokio 東京 is big")).toBe(false);
    expect(isUnspaced("123")).toBe(false);
  });
});

describe("alignWords", () => {
  // Two sentences said at different speeds: by length alone the cut would fall inside the second one.
  const words = splitWords("Today we go up. Tomorrow we come down.");

  it("puts a sentence's end at the pause", () => {
    const out = alignWords(words, 5000, [[0, 200], [1500, 2000], [4800, 5000]])!;
    expect(out).toHaveLength(words.length);
    expect(out[0].startMs).toBe(200);
    expect(out[3].endMs).toBe(1500);
    expect(out[4].startMs).toBe(2000);
    expect(out[7].endMs).toBe(4800);
  });

  it("keeps the words in order, inside the audio", () => {
    const out = alignWords(words, 5000, [[1500, 2000]])!;
    out.forEach((w, i) => {
      expect(w.endMs).toBeGreaterThanOrEqual(w.startMs);
      if (i) expect(w.startMs).toBeGreaterThanOrEqual(out[i - 1].endMs);
    });
    expect(out[0].startMs).toBe(0);
    expect(out[out.length - 1].endMs).toBe(5000);
  });

  it("gives up when the text has no punctuation to match the pauses", () => {
    expect(alignWords(splitWords("today we go up tomorrow we come down"), 5000, [[1500, 2000], [3000, 3300]])).toBeNull();
  });

  it("gives up when there isn't sound for the words, or no words", () => {
    expect(alignWords(words, 90, [])).toBeNull();
    expect(alignWords([], 5000, [])).toBeNull();
    expect(alignWords(words, 5000, [[0, 5000]])).toBeNull();
  });
});

describe("spreadWords", () => {
  it("gives each word time by its length, over the voiced parts only", () => {
    const out = spreadWords(["aaa", " bbb"], 4000, [[0, 1000], [3000, 4000]]);
    expect(out.map((w) => [w.startMs, w.endMs])).toEqual([[0, 1000], [1000, 4000]]);
  });

  it("takes the whole span without them", () => {
    expect(spreadWords(["a", "b"], 1000).map((w) => [w.startMs, w.endMs])).toEqual([[0, 500], [500, 1000]]);
    expect(spreadWords([], 1000)).toEqual([]);
  });
});

it("weighs a word by how long it takes to say", () => {
  expect(wordWeight("determination")).toBeGreaterThan(wordWeight("cat") * 2);
  expect(wordWeight("1984")).toBeGreaterThan(wordWeight("one"));
  expect(wordWeight("東京都")).toBeGreaterThan(wordWeight("東"));
});
