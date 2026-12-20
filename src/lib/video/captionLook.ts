// How each word of a caption page looks at a moment: the word being said (its colour, a pill
// behind it, a pop in size, a glow, a slant), the words around it (dimmed, or not shown yet when
// words appear as they're said), a karaoke fill and a gradient. engine/captions.tsx draws the
// video's captions with it (player and render alike) and the Subtitles tab draws its cards with
// it, so a card shows what the clip will. Two byte-identical copies: this one in the runtime and
// src/lib/video/captionLook.ts in the app (a vitest test keeps them equal). No imports.

type Css = Record<string, string | number>;

/** The look of the word being said. Sizes are in em, so they follow the caption's font size. */
export interface CaptionActiveLook {
  color?: string;
  /** A pill behind the word. */
  background?: string;
  /** 1 = the size of the other words. */
  scale?: number;
  /** Pill corners, em. */
  radius?: number;
  /** Pill padding left and right, em. */
  padding?: number;
  /** A coloured glow around the word. */
  glow?: string;
  /** Slant, degrees (a marker stroke). */
  skew?: number;
}

export interface CaptionLookInput {
  mode: "line" | "word-highlight" | "karaoke";
  highlightColor?: string;
  active?: CaptionActiveLook;
  /** Opacity of the words not being said (karaoke: the ones not sung yet). */
  dim?: number;
  /** Words show up as they're said. */
  reveal?: boolean;
  /** A CSS gradient the words are painted with. */
  gradient?: string;
}

export interface CaptionToken {
  text: string;
  fromMs: number;
  toMs: number;
}

export interface CaptionWord {
  /** The word without its leading space: words are inline blocks (to scale or carry a pill), and
   *  a line can only wrap at the plain spaces drawn between them. */
  text: string;
  /** A space goes before it. */
  space: boolean;
  /** It starts a new line (another person speaks). */
  newLine?: boolean;
  css: Css;
  /** Karaoke: how much of the word is filled, 0 to 1, drawn as a clipped copy in `fillColor`. */
  fill?: number;
  fillColor?: string;
}

const DEFAULT_HIGHLIGHT = "#FFD60A";

/** Scripts written without spaces between words, and their punctuation. */
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\u3000-\u303f\uff00-\uffefー]/u;

/** Whether a word written without its space gets one after `before`. */
export function needsSpace(before: string, word: string): boolean {
  return !WIDE.test([...before].at(-1) ?? "") && !WIDE.test([...word][0] ?? "");
}

export interface CaptionPage {
  startMs: number;
  /** When it leaves the screen. */
  endMs: number;
  text: string;
  tokens: CaptionToken[];
}

interface TimedCaption {
  text: string;
  startMs: number;
  endMs: number;
  phraseEnd?: boolean;
  pageEnd?: boolean;
}

/** With its screens marked, one only ends by time when a cut took its mark away. */
const MARKED_PAGE_MS = 5500;

/** The words as the screens they are shown in: `maxWords` at a time, or by time without it. A sentence's
 *  end also ends a page, so two never share one, and a phrase that came whole from a file is kept whole.
 *  A page stays until the next one, or until the end of its phrase. */
export function captionPages({ captions, mode, maxWords }: { captions: readonly TimedCaption[]; mode: CaptionLookInput["mode"]; maxWords?: number }): CaptionPage[] {
  const sorted = [...captions].sort((a, b) => a.startMs - b.startMs);
  const marked = !maxWords && mode === "line" && sorted.some((c) => c.pageEnd);
  const byTime = maxWords || sorted.some((c) => c.phraseEnd) ? Infinity : marked ? MARKED_PAGE_MS : mode === "line" ? 2400 : 1200;
  const pages: (CaptionPage & { whole: boolean })[] = [];
  let tokens: CaptionToken[] = [];
  let count = 0;
  let before = "";
  const close = (whole: boolean) => {
    if (tokens.length) pages.push({ startMs: tokens[0].fromMs, endMs: tokens[tokens.length - 1].toMs, text: tokens.map((t) => t.text).join(""), tokens, whole });
    tokens = [];
    count = 0;
  };
  for (const c of sorted) {
    const word = c.text.trim();
    if (word) {
      if (tokens.length && tokens[tokens.length - 1].toMs - tokens[0].fromMs > byTime) close(false);
      // In a file, a line that starts with a dash is another person speaking: the only break kept.
      const gap = !before ? "" : /^\s*\n\s*[-–—]/.test(c.text) ? "\n" : /^[^\S\n]/.test(c.text) || needsSpace(before, word) ? " " : "";
      tokens.push({ text: tokens.length ? gap + word : word, fromMs: c.startMs, toMs: c.endMs });
      before = word;
      count += word.split(/\s+/).length;
    }
    if (c.phraseEnd) close(true);
    else if (marked && c.pageEnd) close(false);
    else if (maxWords && (count >= maxWords || /[.!?…。！？]["'”’)」』]*$/.test(word))) close(false);
  }
  close(false);
  return pages.map(({ whole, ...page }, i) => ({ ...page, endMs: whole || i === pages.length - 1 ? page.endMs : pages[i + 1].startMs }));
}

/** The second language's phrase at `ms`: it stays until the next one, as the pages do. */
export function phraseAt(captions: readonly TimedCaption[], ms: number): string | null {
  let found = -1;
  captions.forEach((c, i) => {
    if (c.startMs <= ms && (found < 0 || c.startMs >= captions[found].startMs)) found = i;
  });
  if (found < 0) return null;
  const c = captions[found];
  const last = !captions.some((o) => o.startMs > c.startMs);
  return (c.phraseEnd || last) && ms >= c.endMs ? null : c.text.trim() || null;
}

export const SECOND_SIZE = 0.72;

/** A caption's text style at another size, with its outline, box and shadow in proportion. */
export function sizedStyle<T extends { fontSize: number; strokeWidth?: number; letterSpacing?: number; padding?: number; shadow?: string }>(style: T, size: number): T {
  const px = (v: number) => Math.round(v * size * 10) / 10;
  return {
    ...style,
    fontSize: Math.max(8, Math.round(style.fontSize * size)),
    ...(style.strokeWidth !== undefined ? { strokeWidth: px(style.strokeWidth) } : {}),
    ...(style.letterSpacing !== undefined ? { letterSpacing: px(style.letterSpacing) } : {}),
    ...(style.padding !== undefined ? { padding: px(style.padding) } : {}),
    ...(style.shadow !== undefined ? { shadow: style.shadow.replace(/(-?\d+(?:\.\d+)?)px/g, (_, n: string) => `${px(Number(n))}px`) } : {}),
  };
}

/** Whether the look needs each word on its own (any per-word change), or the page can be one run of text. */
export function captionNeedsWords(look: CaptionLookInput): boolean {
  return look.mode !== "line" || !!look.reveal || !!look.gradient || look.dim !== undefined;
}

/** The words of a page at `ms`: each with its CSS, and the karaoke fill when there is one. */
export function captionWords(look: CaptionLookInput, tokens: CaptionToken[], ms: number): CaptionWord[] {
  const highlight = look.active?.color ?? look.highlightColor ?? DEFAULT_HIGHLIGHT;
  return tokens.map((token, i) => {
    const text = token.text.trimStart();
    const space = i > 0 && /^\s/.test(token.text);
    const newLine = i > 0 && token.text.startsWith("\n") ? { newLine: true } : {};
    const said = ms >= token.toMs;
    const saying = ms >= token.fromMs && ms < token.toMs;
    const css: Css = { display: "inline-block" };
    if (look.gradient) {
      css.backgroundImage = look.gradient;
      css.WebkitBackgroundClip = "text";
      css.backgroundClip = "text";
      css.color = "transparent";
    }
    if (look.reveal && !said && !saying) css.visibility = "hidden";
    if (look.mode === "karaoke") {
      const fill = said ? 1 : saying ? (ms - token.fromMs) / Math.max(1, token.toMs - token.fromMs) : 0;
      if (look.dim !== undefined && fill === 0) css.opacity = look.dim;
      return { text, space, ...newLine, css, fill: Math.round(fill * 1000) / 1000, fillColor: highlight };
    }
    if (look.mode === "word-highlight" && saying) {
      Object.assign(css, activeCss(look.active, highlight));
    } else if (look.dim !== undefined && !saying) {
      css.opacity = look.dim;
    }
    return { text, space, ...newLine, css };
  });
}

/** The CSS of the word being said. */
function activeCss(active: CaptionActiveLook | undefined, highlight: string): Css {
  const css: Css = { color: highlight };
  if (!active) return css;
  const transforms: string[] = [];
  if (active.scale && active.scale !== 1) transforms.push(`scale(${active.scale})`);
  if (active.skew) transforms.push(`skewX(${active.skew}deg)`);
  if (transforms.length) {
    css.transform = transforms.join(" ");
    css.transformOrigin = "50% 60%";
  }
  // A transform doesn't move the words around it: a bigger word would cover the spaces beside
  // it. Its growth, for a word of about two and a half em, goes to its sides as margin.
  if (active.scale && active.scale > 1) css.margin = `0 ${Math.round((active.scale - 1) * 1.25 * 1000) / 1000}em`;
  if (active.background) {
    css.backgroundColor = active.background;
    css.borderRadius = `${active.radius ?? 0.18}em`;
    css.padding = `0.04em ${active.padding ?? 0.16}em`;
    // The outline is for words over the picture: on a pill it only thickens the letters.
    css.WebkitTextStroke = "0";
    css.textShadow = "none";
  }
  if (active.glow) css.textShadow = `0 0 0.22em ${active.glow}, 0 0 0.6em ${active.glow}`;
  return css;
}
