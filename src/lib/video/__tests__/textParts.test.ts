import { describe, expect, it } from "vitest";
import { cutText, goesByParts, lettersOf, MAX_BLURRED, MAX_LETTERS, partProgress, partStyle, prepareText } from "../textParts";
import type { TextAnimation } from "../timelineSchema";

const letters = (text: string) => cutText(text, "letter").filter((p) => !p.gap).map((p) => p.letters);
const words = (text: string) => cutText(text, "word").filter((p) => !p.gap).map((p) => p.text);
const anim = (over: Partial<TextAnimation> = {}): TextAnimation => ({ kind: "slide-up", durationInFrames: 30, unit: "letter", ...over });

describe("cutting a text", () => {
  it("keeps every sign, spaces and line breaks included", () => {
    for (const text of ["Hello,  big\nworld ", "¿Qué tal?", "今日はいい天気です。", "안녕 하세요", "नमस्ते दुनिया"]) {
      for (const unit of ["letter", "word", "line"] as const) expect(cutText(text, unit).map((p) => p.text).join("")).toBe(text);
    }
  });

  it("an accent, an emoji of several signs and a Korean syllable are one letter", () => {
    expect(lettersOf("e\u0301a")).toEqual(["e\u0301", "a"]);
    expect(lettersOf("👩‍👩‍👧🇪🇸")).toEqual(["👩‍👩‍👧", "🇪🇸"]);
    expect(letters("안녕")).toEqual([["안", "녕"]]);
  });

  it("a script that joins its letters, or reads the other way, goes by words", () => {
    expect(letters("नमस्ते")).toEqual([[]]);
    expect(letters("مرحبا")).toEqual([[]]);
    expect(letters("שלום")).toEqual([[]]);
    expect(letters("Hi مرحبا")).toEqual([["H", "i"], []]);
  });

  it("a language without spaces is cut into words, with their punctuation", () => {
    const cut = words("今日はいい天気です。");
    expect(cut.length).toBeGreaterThan(2);
    expect(cut.at(-1)).toMatch(/。$/);
    expect(words("Hello, world!")).toEqual(["Hello,", "world!"]);
  });

  it("a long text goes by words", () => {
    expect(letters("ab ".repeat(MAX_LETTERS / 2)).every((l) => l.length === 2)).toBe(true);
    expect(letters("ab ".repeat(MAX_LETTERS / 2 + 1)).every((l) => l.length === 0)).toBe(true);
  });
});

describe("which part goes when", () => {
  const starts = (over: Partial<TextAnimation>, n = 5) => Array.from(prepareText(anim({ stagger: 0.5, ...over }), n, false, 3).starts, (v) => Math.round(v * 1000) / 1000);

  it("from the start, the end, the middle and at random", () => {
    expect(starts({})).toEqual([0, 0.125, 0.25, 0.375, 0.5]);
    expect(starts({ order: "end" })).toEqual([0.5, 0.375, 0.25, 0.125, 0]);
    expect(starts({ order: "center" })).toEqual([0.5, 0.25, 0, 0.25, 0.5]);
    const random = starts({ order: "random" });
    expect([...random].sort()).toEqual([0, 0.125, 0.25, 0.375, 0.5]);
    expect(starts({ order: "random" })).toEqual(random);
  });

  it("the last one arrives at the end, coming in and leaving", () => {
    for (const leaving of [false, true]) {
      const p = prepareText(anim({ stagger: 0.8 }), 6, leaving, 1);
      const all = (frame: number) => Array.from({ length: 6 }, (_, i) => partProgress(p, i, frame));
      expect(all(0)).toEqual(Array(6).fill(leaving ? 1 : 0));
      expect(all(30).map((v) => Math.round(v * 1e5) / 1e5)).toEqual(Array(6).fill(leaving ? 0 : 1));
    }
  });
});

describe("where a part is", () => {
  it("in its place it has no style of its own", () => {
    expect(partStyle(prepareText(anim(), 3, false, 1), 1, 0)).toBeNull();
  });

  it("starts from the kind's place, or from its own", () => {
    expect(partStyle(prepareText(anim(), 3, false, 1), 0, 0)).toEqual({ transform: "translate(0em, 0.9em)", opacity: "0", filter: "" });
    // Leaving, a slide goes on upwards.
    expect(partStyle(prepareText(anim(), 3, true, 1), 0, 0)!.transform).toBe("translate(0em, -0.9em)");
    const own = partStyle(prepareText(anim({ from: { y: 2, scale: 0.5, rotation: 90, opacity: 0.4, blur: 0.2 } }), 3, false, 1), 0, 0)!;
    expect(own).toEqual({ transform: "translate(0em, 2em) rotate(90deg) scale(0.5)", opacity: "0.4", filter: "blur(0.2em)" });
  });

  it("its strength moves where it comes from, not how it's seen", () => {
    const at = (strength: number) => partStyle(prepareText(anim({ strength, from: { scale: 0.4, rotation: 20 } }), 3, false, 1), 0, 0)!;
    expect(at(0.5)).toEqual(partStyle(prepareText(anim({ from: { scale: 0.4, rotation: 20 } }), 3, false, 1), 0, 0));
    expect(at(1)).toEqual({ transform: "translate(0em, 1.8em) rotate(40deg) scale(0)", opacity: "0", filter: "" });
    expect(at(0).transform).toBe("translate(0em, 0em)");
  });

  it("the space between letters opens from the middle of the line", () => {
    const p = prepareText(anim({ kind: "fade", from: { spacing: 0.5 } }), 3, false, 1);
    expect([-1, 0, 1].map((seat) => partStyle(p, 0, seat)!.transform)).toEqual(["translate(-0.5em, 0em)", "translate(0em, 0em)", "translate(0.5em, 0em)"]);
  });

  it("many letters aren't blurred one by one", () => {
    const a = anim({ kind: "blur" });
    expect(prepareText(a, MAX_BLURRED, false, 1).blur).toBeGreaterThan(0);
    expect(prepareText(a, MAX_BLURRED + 1, false, 1).blur).toBe(0);
  });
});

it("the text animations of before are drawn as they were", () => {
  expect(goesByParts({ kind: "slide-up", durationInFrames: 10 })).toBe(false);
  expect(goesByParts({ kind: "words", durationInFrames: 10 })).toBe(false);
  expect(goesByParts(undefined)).toBe(false);
  expect(goesByParts({ kind: "slide-up", durationInFrames: 10, unit: "word" })).toBe(true);
  expect(goesByParts({ kind: "fade", durationInFrames: 10, easing: "bounce" })).toBe(true);
});
