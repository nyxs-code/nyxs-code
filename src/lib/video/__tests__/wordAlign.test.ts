import { describe, expect, it } from "vitest";
import { alignWords, isUnspaced, pausesOf, pausesWithin, splitWords, spreadPhrases, spreadWords, tightPhrases, wordWeight, type Range } from "@/lib/video/wordAlign";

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

describe("alignWords by the phrases heard", () => {
  // Eight sentences said at very different paces: by the sound alone, some go to the pause of another.
  const said = ["Ayer fuimos todos juntos al mercado.", "Compramos pan.", "Luego volvimos andando despacio por la orilla.", "Nadie dijo nada.", "Era tarde.", "Cenamos en casa de mi abuelo con las ventanas abiertas.", "Hacía calor.", "Al final nos quedamos dormidos."];
  const pauses: Range[] = [[1307, 1678], [2558, 2936], [7007, 7286], [8168, 8276], [9236, 9581], [11407, 11645], [12423, 12557]];
  const length = 13_666;
  const words = said.flatMap((x) => x.split(" "));
  const starts = [0, ...pauses.map((x) => x[1])];
  const ends = [...pauses.map((x) => x[0]), length];
  let first = 0;
  const heard = said.map((x, i) => {
    const phrase = { first, startMs: starts[i], endMs: ends[i] };
    first += x.split(" ").length;
    return phrase;
  });
  const startsOf = (phrases: typeof heard) => {
    const placed = alignWords(words, length, pauses, phrases)!;
    return heard.map((x) => placed[x.first].startMs);
  };

  it("puts each sentence where it was heard", () => {
    expect(startsOf(heard)).toEqual(starts);
    // A little early or late, as they come.
    expect(startsOf(heard.map((x, i) => ({ ...x, startMs: x.startMs + (i % 2 ? 180 : -180), endMs: x.endMs + 150 })))).toEqual(starts);
    expect(startsOf([])).not.toEqual(starts);
  });

  it("isn't fooled by a phrase stretched over what follows", () => {
    expect(startsOf(heard.map((x, i) => (i === 1 ? { ...x, endMs: x.endMs + 3000 } : x)))).toEqual(starts);
  });

  it("goes by the sound alone when their times don't agree with it", () => {
    const alone = startsOf([]);
    expect(startsOf(heard.map((x) => ({ ...x, startMs: 0, endMs: 0 })))).toEqual(alone);
    expect(startsOf(heard.map((x) => ({ ...x, startMs: x.startMs + 1500, endMs: x.endMs + 1500 })))).toEqual(alone);
  });
});

describe("tightPhrases", () => {
  // Half a second a word, but the first phrase is told from the start of the music, 8 s before.
  const text = ["Me gusta la música.", "Siempre fue así para mí.", "Quería hacer esas cosas.", "Y nunca lo dejé.", "Así empezó todo."];
  const words = text.flatMap((t) => t.split(" "));
  let first = 0;
  const phrases = text.map((t, i) => {
    const p = { first, startMs: 10_000 + i * 3000, endMs: 12_200 + i * 3000 };
    first += t.split(" ").length;
    return p;
  });

  it("brings a phrase stretched over the music to the pace of the rest, by its end", () => {
    const tight = tightPhrases(words, [{ ...phrases[0], startMs: 2000 }, ...phrases.slice(1)], 30_000, [[0, 2000]]);
    expect(tight.phrases[0].endMs).toBe(12_200);
    expect(tight.phrases[0].startMs).toBeGreaterThan(8500);
    // The music counts as silence from there on.
    expect(tight.pauses[0][0]).toBe(0);
    expect(tight.pauses[0][1]).toBe(tight.phrases[0].startMs);
    expect(tight.phrases.slice(1)).toEqual(phrases.slice(1));
  });

  it("keeps the start of one that goes on from another", () => {
    const joined = phrases.map((p, i) => (i === 4 ? { ...p, startMs: 19_300 + 2000, endMs: 35_000 } : i === 3 ? { ...p, endMs: 21_200 } : p));
    const { phrases: out } = tightPhrases(words, joined, 40_000, []);
    expect(out[4].startMs).toBe(21_300);
    expect(out[4].endMs).toBeLessThan(25_000);
  });

  it("leaves alone a normal talk, a phrase that runs into the next one, and too few of them", () => {
    expect(tightPhrases(words, phrases, 30_000, [])).toEqual({ phrases, pauses: [] });
    const over = phrases.map((p, i) => (i === 1 ? { ...p, endMs: p.endMs + 9000 } : p));
    expect(tightPhrases(words, over, 30_000, []).phrases).toEqual(over);
    const two = [{ ...phrases[0], startMs: 0 }, phrases[1]];
    expect(tightPhrases(words.slice(0, 9), two, 30_000, []).phrases).toEqual(two);
  });
});

describe("spreadPhrases", () => {
  const words = ["a", "b", "c", "d"];

  it("keeps each phrase in its voice, without the silence its end was stretched over", () => {
    const out = spreadPhrases(words, [{ first: 0, startMs: 0, endMs: 5000 }, { first: 2, startMs: 5000, endMs: 6000 }], 6000, [[1000, 5000]])!;
    expect([out[0].startMs, out[1].endMs, out[2].startMs, out[3].endMs]).toEqual([0, 1000, 5000, 6000]);
  });

  it("gives up with times that can't be, or a single phrase", () => {
    expect(spreadPhrases(words, [{ first: 0, startMs: 0, endMs: 3000 }, { first: 2, startMs: 2000, endMs: 2010 }], 6000, [])).toBeNull();
    expect(spreadPhrases(words, [{ first: 0, startMs: 0, endMs: 3000 }], 6000, [])).toBeNull();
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
