import { describe, expect, it, vi } from "vitest";
import type { Phrase } from "@/lib/video/captionLanguages";
import { isWideLanguage, letterLimit, readTranslations, translatePhrases, translationBlocks, translationPrompt } from "@/lib/video/subtitleTranslate";

const phrases = (n: number): Phrase[] => Array.from({ length: n }, (_, i) => ({ startMs: i * 2000, endMs: i * 2000 + 1900, text: `esta es la frase ${i + 1}`, whole: false }));
/** The numbers a prompt asks for. */
const asked = (prompt: string) => [...prompt.split("Subtitles:")[1].split("Said just after")[0].matchAll(/^(\d+)\|/gm)].map((m) => Number(m[1]));
const answer = (numbers: number[]) => numbers.map((n) => `${n}| this is line ${n}`).join("\n");

describe("translatePhrases", () => {
  it("asks block by block and gives one translation per phrase", async () => {
    const ask = vi.fn(async (p: string) => answer(asked(p)));
    const steps: number[] = [];
    const out = await translatePhrases(phrases(100), { to: "English", ask, onProgress: (d) => steps.push(d) });
    expect(out).toEqual(Array.from({ length: 100 }, (_, i) => `this is line ${i + 1}`));
    expect(ask).toHaveBeenCalledTimes(3);
    expect(steps).toEqual([0, 40, 80, 100]);
    // The second block knows what came before, and how it was translated.
    expect(ask.mock.calls[1][0]).toContain("esta es la frase 40 => this is line 40");
  });

  it("asks again only for what is missing", async () => {
    const ask = vi.fn(async (p: string) => answer(asked(p).filter((n) => ask.mock.calls.length > 1 || n % 5 !== 0)));
    await expect(translatePhrases(phrases(10), { to: "English", ask })).resolves.toHaveLength(10);
    expect(asked(ask.mock.calls[1][0])).toEqual([5, 10]);
  });

  it("asks again when the text comes back as it was", async () => {
    const ask = vi.fn(async (p: string) => (ask.mock.calls.length === 1 ? asked(p).map((n) => `${n}| Esta es la frase ${n}.`).join("\n") : answer(asked(p))));
    expect((await translatePhrases(phrases(5), { to: "English", ask }))[0]).toBe("this is line 1");
  });

  it("fails as a whole when lines never come, or the model fails", async () => {
    await expect(translatePhrases(phrases(5), { to: "English", ask: async (p) => answer(asked(p).filter((n) => n !== 3)) })).rejects.toMatchObject({ reason: "incomplete" });
    await expect(translatePhrases(phrases(5), { to: "English", ask: async () => Promise.reject(new Error("429")) })).rejects.toMatchObject({ reason: "failed", message: "429" });
  });

  it("goes on after one failed request", async () => {
    const ask = vi.fn(async (p: string) => {
      if (ask.mock.calls.length === 1) throw new Error("network");
      return answer(asked(p));
    });
    await expect(translatePhrases(phrases(3), { to: "English", ask })).resolves.toHaveLength(3);
  });

  it("stops at once when it's cancelled", async () => {
    const stop = new AbortController();
    const ask = vi.fn(async (p: string) => {
      stop.abort();
      return answer(asked(p));
    });
    await expect(translatePhrases(phrases(100), { to: "English", ask, signal: stop.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("asks nothing for no phrases", async () => {
    const ask = vi.fn();
    await expect(translatePhrases([], { to: "English", ask })).resolves.toEqual([]);
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("readTranslations", () => {
  it("reads the lines however the model dresses them", () => {
    const got = readTranslations("<think>1| no</think>Sure! Here you go:\n```\n1| One\n[2]: Two: the return\n- 3 | (24) Three\n4|\n9| Not asked\n```", [0, 1, 2, 3]);
    expect([...got]).toEqual([[0, "One"], [1, "Two: the return"], [2, "Three"]]);
  });

  it("brings back a dialogue's lines", () => {
    expect(readTranslations("1| - Hi. / - Hello.\n2| one / two", [0, 1])).toEqual(new Map([[0, "- Hi.\n- Hello."], [1, "one two"]]));
  });
});

it("gives each phrase the letters its time lets read", () => {
  expect(letterLimit(0.5, false)).toBe(24);
  expect(letterLimit(3, false)).toBe(51);
  expect(letterLimit(20, false)).toBe(84);
  expect(letterLimit(3, true)).toBe(24);
  expect(isWideLanguage("ja-JP")).toBe(true);
  expect(isWideLanguage("jv")).toBe(false);
});

it("cuts the blocks by letters too", () => {
  expect(translationBlocks(Array.from({ length: 6 }, () => ({ text: "x".repeat(1000) })))).toEqual([[0, 3], [3, 6]]);
  expect(translationBlocks([{ text: "x".repeat(9000) }])).toEqual([[0, 1]]);
});

it("writes a phrase of several lines in one", () => {
  expect(translationPrompt([{ startMs: 0, endMs: 2000, text: "- Hola\n- Buenas", whole: true }], [0], new Map(), { to: "English" })).toContain("1| (34) - Hola / - Buenas");
});
