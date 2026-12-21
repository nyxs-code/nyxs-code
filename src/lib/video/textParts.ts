// A text that comes in or leaves by letters, words or lines: how it is cut, which part goes when, and where
// each one is at a frame. engine/textPartsView.tsx draws it (player and render alike) and the app's previews can
// too. Two byte-identical copies: this one in the runtime and src/lib/video/textParts.ts in the app (a vitest
// test keeps them equal).
//
// The text is cut once and its elements stay the same while it plays: each frame only changes the `transform`,
// `opacity` and `filter` of the parts that are moving.

import { applyEasing, TEXT_PART_KINDS, type Easing, type TextAnimation, type TextPartState, type TextUnit } from "./timelineSchema";

/** Longer than this, a text goes by words: past a line or two the eye doesn't follow the letters. */
export const MAX_LETTERS = 120;
/** With more parts than these none is blurred: each one is a filter of its own. */
export const MAX_BLURRED = 40;
export const TEXT_STAGGER = 0.6;

/** Whether an animation is drawn by this file, and not as the text ones always were. */
export const goesByParts = (a: TextAnimation | undefined): boolean =>
  !!a && (a.unit !== undefined || a.from !== undefined || a.easing !== undefined || a.strength !== undefined) && TEXT_PART_KINDS.includes(a.kind);

/** A word (or a stretch of one, in a language without spaces) and its letters, or what goes between two. */
export interface TextPiece {
  /** Between words: a space or a line break, drawn as it is. */
  gap: boolean;
  text: string;
  letters: string[];
}

/** Scripts that join their letters, or that a browser would put in the other order one by one. */
const JOINED = /[\u0590-\u08FF\u0900-\u0DFF\u0F00-\u109F\u1780-\u17FF\u1800-\u18AF\uA840-\uA87F\uFB1D-\uFDFF\uFE70-\uFEFF]/;
/** Scripts written without spaces between words. */
const UNSPACED = /[\u0E00-\u0EFF\u1000-\u109F\u1780-\u17FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

export const readsRightToLeft = (text: string): boolean => RIGHT_TO_LEFT.test(text);

type Segmenter = { segment(text: string): Iterable<{ segment: string; isWordLike?: boolean }> };
const segmenters: Record<string, Segmenter | null> = {};

function segmenter(granularity: "grapheme" | "word"): Segmenter | null {
  if (!(granularity in segmenters)) {
    const make = (Intl as unknown as { Segmenter?: new (lang: undefined, o: { granularity: string }) => Segmenter }).Segmenter;
    segmenters[granularity] = make ? new make(undefined, { granularity }) : null;
  }
  return segmenters[granularity];
}

/** The letters of a text as they're read: an accent, an emoji of several signs or a Korean syllable is one. */
export function lettersOf(text: string): string[] {
  const by = segmenter("grapheme");
  if (by) return Array.from(by.segment(text), (s) => s.segment);
  return text.match(/\P{M}\p{M}*/gu) ?? [];
}

/** The words of a stretch without spaces, each with the punctuation that follows it. */
function wordsOf(text: string): string[] {
  const by = UNSPACED.test(text) ? segmenter("word") : null;
  if (!by) return [text];
  const out: string[] = [];
  for (const { segment, isWordLike } of by.segment(text)) {
    if (isWordLike || !out.length) out.push(segment);
    else out[out.length - 1] += segment;
  }
  return out;
}

/** A text cut into words, with the letters of each one when it goes by letters and can. */
export function cutText(text: string, unit: TextUnit | undefined): TextPiece[] {
  if (unit === undefined) return [{ gap: false, text, letters: [] }];
  const pieces: TextPiece[] = [];
  let letters = 0;
  for (const part of text.split(/(\s+)/)) {
    if (part === "") continue;
    if (part.trim() === "") {
      pieces.push({ gap: true, text: part, letters: [] });
      continue;
    }
    for (const word of wordsOf(part)) {
      const own = unit === "letter" && !JOINED.test(word) ? lettersOf(word) : [];
      letters += own.length;
      pieces.push({ gap: false, text: word, letters: own });
    }
  }
  if (letters > MAX_LETTERS) for (const p of pieces) p.letters = [];
  return pieces;
}

/** The unit that needs the text cut the finest: letters for one side serve the words of the other. */
export function finestUnit(a: TextUnit | undefined, b: TextUnit | undefined): TextUnit | undefined {
  if (a === "letter" || b === "letter") return "letter";
  return a ?? b;
}

const FROM: Record<string, TextPartState> = {
  fade: { opacity: 0 },
  "slide-up": { opacity: 0, y: 0.9 },
  "slide-down": { opacity: 0, y: -0.9 },
  "slide-left": { opacity: 0, x: 1.1 },
  "slide-right": { opacity: 0, x: -1.1 },
  scale: { opacity: 0, scale: 0.4 },
  blur: { opacity: 0, blur: 0.3 },
};

/** One side of a text's animation with everything that is the same at all its frames. */
export interface PreparedText {
  /** Each part's start, as a share of the whole animation. */
  starts: Float32Array;
  /** How much of the animation each part takes. */
  span: number;
  frames: number;
  easing: Easing;
  leaving: boolean;
  /** In em, for the parts to move by. */
  x: number;
  y: number;
  scale: number;
  rotation: number;
  blur: number;
  opacity: number;
  spacing: number;
}

/** Always the same shuffle for the same text. */
function shuffled(n: number, seed: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  let s = seed || 1;
  for (let i = n - 1; i > 0; i--) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const j = Math.floor((s / 4294967296) * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** `count` parts, in the order they're read. */
export function prepareText(a: TextAnimation, count: number, leaving: boolean, seed: number): PreparedText {
  const stagger = count > 1 && a.unit !== undefined ? (a.stagger ?? TEXT_STAGGER) : 0;
  const starts = new Float32Array(count);
  if (count > 1) {
    const last = count - 1;
    const places = a.order === "random" ? shuffled(count, seed) : null;
    for (let i = 0; i < count; i++) {
      const turn = places ? places[i] / last : a.order === "end" ? 1 - i / last : a.order === "center" ? Math.abs(i * 2 - last) / last : i / last;
      starts[i] = turn * stagger;
    }
  }
  const from = { ...FROM[a.kind], ...a.from };
  const far = (a.strength ?? 0.5) * 2;
  // A slide goes on the way it came.
  const way = leaving && a.kind.startsWith("slide") ? -1 : 1;
  return {
    starts,
    span: 1 - stagger,
    frames: Math.max(1, a.durationInFrames),
    easing: a.easing ?? "ease-out",
    leaving,
    x: (from.x ?? 0) * way * far,
    y: (from.y ?? 0) * way * far,
    scale: Math.max(0, 1 + ((from.scale ?? 1) - 1) * far),
    rotation: (from.rotation ?? 0) * far,
    blur: count > MAX_BLURRED ? 0 : (from.blur ?? 0) * far,
    opacity: from.opacity ?? 1,
    spacing: (from.spacing ?? 0) * far,
  };
}

/** Where a part is: 0 away, 1 in its place, `frame` counted from the start of the animation. */
export function partProgress(p: PreparedText, part: number, frame: number): number {
  const u = Math.max(0, Math.min(1, (frame / p.frames - p.starts[part]) / p.span));
  return p.leaving ? 1 - u : u;
}

const round = (v: number) => Math.round(v * 1000) / 1000;

export interface PartStyle {
  transform: string;
  opacity: string;
  filter: string;
}

/** The CSS of a part at `u` of its way, written in `out`: `seat` is how many parts it is from the middle of its
 *  line. Null once it's in its place. */
export function partStyle(p: PreparedText, u: number, seat: number, out: PartStyle = { transform: "", opacity: "", filter: "" }): PartStyle | null {
  if (u >= 1) return null;
  const away = 1 - applyEasing(p.easing, u);
  const x = round((p.x + seat * p.spacing) * away);
  const y = round(p.y * away);
  const scale = round(Math.max(0, 1 + (p.scale - 1) * away));
  const turn = round(p.rotation * away);
  // Seen sooner than it arrives, whatever its easing.
  const seen = Math.min(1, u * 1.6);
  const blur = round(Math.max(0, p.blur * away));
  out.transform = `translate(${x}em, ${y}em)${turn ? ` rotate(${turn}deg)` : ""}${scale !== 1 ? ` scale(${scale})` : ""}`;
  out.opacity = String(round(p.opacity + (1 - p.opacity) * seen));
  out.filter = blur > 0.004 ? `blur(${blur}em)` : "";
  return out;
}
