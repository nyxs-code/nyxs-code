import { endsClause, endsSentence, isUnspaced, splitWords } from "./wordAlign";

/** Subtitle files, SubRip (.srt) and WebVTT (.vtt): their bytes to text, the text to phrases with
 *  times, and back. Pure, and forgiving when reading: files come from many programs, and one broken
 *  entry must not lose the rest. */

export type SubtitleFormat = "srt" | "vtt";

export interface Cue {
  startMs: number;
  endMs: number;
  /** Plain text; its lines are separated by "\n". */
  text: string;
  /** Word times, when the file has them. */
  words?: { text: string; startMs: number; endMs: number }[];
}

export class SubtitleFileError extends Error {
  reason: "empty" | "not-subtitles" | "too-big";
  constructor(reason: SubtitleFileError["reason"], message: string) {
    super(message);
    this.name = "SubtitleFileError";
    this.reason = reason;
  }
}

/** A day of subtitles is under 5 MB: more than this is another kind of file. */
export const MAX_SUBTITLE_BYTES = 20 * 1024 * 1024;

/** What an old file without a mark of its encoding can be in, the likeliest first. */
export const LEGACY_ENCODINGS = ["windows-1252", "windows-1250", "windows-1251", "windows-1253", "windows-1254", "windows-1255", "windows-1256", "shift_jis", "gb18030", "big5", "euc-kr"] as const;

export interface DecodedText {
  text: string;
  encoding: string;
  /** False when the encoding is a guess, for the user to check the letters. */
  sure: boolean;
}

/** The text of a file in the encoding it says or looks like, or in the one given. */
export function decodeSubtitle(bytes: Uint8Array, encoding?: string): DecodedText {
  if (bytes.length > MAX_SUBTITLE_BYTES) throw new SubtitleFileError("too-big", "The file is too big to be subtitles.");
  const as = (label: string, fatal = false) => new TextDecoder(label, { fatal }).decode(bytes);
  if (encoding) return { text: as(encoding), encoding, sure: true };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: as("utf-16le"), encoding: "utf-16le", sure: true };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: as("utf-16be"), encoding: "utf-16be", sure: true };
  // UTF-16 without its mark: the times are plain digits, so every other byte is a zero.
  const head = bytes.subarray(0, 2000);
  const zeros = [0, 0];
  head.forEach((b, i) => {
    if (b === 0) zeros[i % 2]++;
  });
  if (zeros[0] + zeros[1] > head.length * 0.2) {
    const label = zeros[1] > zeros[0] ? "utf-16le" : "utf-16be";
    return { text: as(label), encoding: label, sure: true };
  }
  try {
    return { text: as("utf-8", true), encoding: "utf-8", sure: true };
  } catch {
    // Not UTF-8: one of the old single-language encodings, which can't be told apart for sure.
  }
  // A UTF-8 file with a few broken bytes is still UTF-8: reading it as another would spoil every accent.
  const loose = as("utf-8");
  const broken = (loose.match(/\ufffd/g) ?? []).length;
  if ((loose.match(/[\u0080-\ufffc]/g) ?? []).length > broken * 4) return { text: loose, encoding: "utf-8", sure: false };
  const guess = guessLegacy(bytes);
  return { text: as(guess), encoding: guess, sure: false };
}

/** Western European files are by far the most; one where most letters are over 127 is in another alphabet. */
function guessLegacy(bytes: Uint8Array): string {
  let high = 0;
  let ascii = 0;
  for (const b of bytes) {
    if (b >= 0x80) high++;
    else if ((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a)) ascii++;
  }
  if (high <= ascii) return "windows-1252";
  for (const label of ["shift_jis", "euc-kr", "gb18030", "big5"]) {
    try {
      const text = new TextDecoder(label, { fatal: true }).decode(bytes);
      if (label === "shift_jis" ? /[\u3040-\u30ff]{2}/.test(text) : label === "euc-kr" ? /[\uac00-\ud7a3]{2}/.test(text) : /[\u4e00-\u9fff]{2}/.test(text)) return label;
    } catch {
      // Bytes that encoding doesn't have.
    }
  }
  return "windows-1251";
}

const TIME = String.raw`(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?`;
const TIMING = new RegExp(String.raw`^\s*${TIME}\s*-{1,2}>\s*${TIME}(?:\s.*)?$`);
const BROKEN_TIMING = /^\s*\d{1,3}:\S*\s*-{1,2}>|-{1,2}>\s*\d{1,3}:\d/;
const INLINE_TIME = /<((?:\d{1,3}:)?\d{1,2}:\d{1,2}[.,]\d{1,3})>/;

function toMs(h: string | undefined, m: string, s: string, frac: string | undefined): number {
  return (Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s)) * 1000 + Number((frac ?? "0").padEnd(3, "0"));
}

function inlineMs(text: string): number {
  const [, h, m, s, f] = new RegExp(`^${TIME}$`).exec(text)!;
  return toMs(h, m, s, f);
}

export interface ParsedSubtitles {
  format: SubtitleFormat;
  cues: Cue[];
  /** Entries left out: without text, or without a time that can be read. */
  skipped: number;
}

/** The phrases of a file's text, in order and without overlaps. */
export function parseSubtitles(source: string): ParsedSubtitles {
  const lines = source.replace(/^\ufeff/, "").replace(/\0/g, "").split(/\r\n|\r|\n/);
  if (!lines.some((l) => l.trim())) throw new SubtitleFileError("empty", "The file is empty.");
  const format: SubtitleFormat = /^WEBVTT(\s|$)/.test(lines[0]) ? "vtt" : "srt";
  // A time that can't be read still ends the entry before it, or its text would go there.
  const timings = lines.flatMap((l, i) => (l.includes("->") && (TIMING.test(l) || BROKEN_TIMING.test(l)) ? [i] : []));
  if (!timings.some((i) => TIMING.test(lines[i]))) throw new SubtitleFileError("not-subtitles", "The file has no subtitle times (like 00:00:01,000 --> 00:00:04,000).");
  const isNumber = (i: number) => i >= 0 && /^\s*\d+\s*$/.test(lines[i]);
  // An entry's text goes up to the next one's number, and a text can be a number too ("2012"): the
  // file numbers its entries or it doesn't, and the first one says which.
  const numbered = isNumber(timings[0] - 1);
  const cues: Cue[] = [];
  let skipped = 0;
  timings.forEach((at, k) => {
    let end = timings[k + 1] ?? lines.length;
    if (k + 1 < timings.length) {
      if (numbered ? isNumber(end - 1) : end - 2 > at && lines[end - 1].trim() && !lines[end - 2].trim()) end--;
    }
    let body = lines.slice(at + 1, end);
    // A VTT entry ends at its blank line, and notes and styles may follow; an SRT one may have blank lines inside.
    if (format === "vtt") {
      const blank = body.findIndex((l) => !l.trim());
      if (blank >= 0) body = body.slice(0, blank);
    }
    const timing = TIMING.exec(lines[at]);
    if (!timing) {
      skipped++;
      return;
    }
    const [, h1, m1, s1, f1, h2, m2, s2, f2] = timing;
    const startMs = toMs(h1, m1, s1, f1);
    const endMs = toMs(h2, m2, s2, f2);
    const raw = body.map((l) => l.trim()).filter(Boolean).join("\n");
    const text = plainText(raw);
    if (!text) {
      skipped++;
      return;
    }
    const words = INLINE_TIME.test(raw) ? inlineWords(raw, startMs, endMs) : undefined;
    cues.push({ startMs, endMs, text, ...(words ? { words } : {}) });
  });
  if (cues.length === 0) throw new SubtitleFileError("empty", "The file has times but no text.");
  return { format, cues: untangle(withoutRolling(cues.sort((a, b) => a.startMs - b.startMs))), skipped };
}

const TAG = /<\/?(?:i|b|u|s|em|strong|font|c|v|ruby|rt|lang|span|br)(?:[\s.][^<>]*)?\/?>/gi;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", nbsp: " ", quot: '"', apos: "'", lrm: "", rlm: "" };

/** A text without its formatting: tags, SubStation codes ({\an8}), music notes' spacing and entities. */
function plainText(raw: string): string {
  return raw
    .replace(/<br\s*\/?>|\\N/gi, "\n")
    .replace(/<rt>.*?<\/rt>/gi, "")
    .replace(TAG, "")
    .replace(new RegExp(INLINE_TIME.source, "g"), "")
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? all;
      const code = dec ? Number(dec) : parseInt(hex!, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .split("\n")
    .map((l) => l.replace(/[\s\u00a0]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/** The words of a VTT entry with a time before each one ("Hello<00:00:01.200> there"). */
function inlineWords(raw: string, startMs: number, endMs: number): Cue["words"] {
  const parts = raw.split(new RegExp(INLINE_TIME.source));
  const out: NonNullable<Cue["words"]> = [];
  // split() gives text, time, text, time, text…
  for (let i = 0; i < parts.length; i += 2) {
    const text = plainText(parts[i]);
    if (!text) continue;
    const from = i === 0 ? startMs : inlineMs(parts[i - 1]);
    const to = i + 1 < parts.length ? inlineMs(parts[i + 1]) : endMs;
    const words = text.split(/\s+/);
    const each = Math.max(1, to - from) / words.length;
    words.forEach((w, k) => out.push({ text: w, startMs: Math.round(from + k * each), endMs: Math.round(from + (k + 1) * each) }));
  }
  return out.length ? out : undefined;
}

/** Automatic captions scroll: each entry repeats the line before, so the same words would come twice. */
function withoutRolling(cues: Cue[]): Cue[] {
  const repeats = cues.filter((c, i) => i > 0 && c.text !== cues[i - 1].text && c.text.split("\n")[0] === cues[i - 1].text.split("\n").at(-1)).length;
  if (cues.length < 4 || repeats < cues.length * 0.3) return cues;
  const out: Cue[] = [];
  let last = "";
  for (const c of cues) {
    const lines = c.text.split("\n");
    const fresh = lines[0] === last ? lines.slice(1) : lines;
    last = lines[lines.length - 1];
    if (fresh.length === 0) {
      const prev = out[out.length - 1];
      if (prev) prev.endMs = Math.max(prev.endMs, c.endMs);
      continue;
    }
    const count = fresh.join(" ").split(/\s+/).length;
    out.push({ ...c, text: fresh.join("\n"), ...(c.words ? { words: c.words.slice(-count) } : {}) });
  }
  return out;
}

/** One phrase at a time: two that start together become two lines, and one that runs into the next ends
 *  where that one starts. A missing or backwards end gets two seconds at most. */
function untangle(cues: Cue[]): Cue[] {
  const out: Cue[] = [];
  for (const cue of cues) {
    const c = { ...cue, endMs: cue.endMs > cue.startMs ? cue.endMs : cue.startMs + 2000 };
    const prev = out[out.length - 1];
    if (prev && c.startMs - prev.startMs < 40) {
      if (prev.text !== c.text) prev.text += `\n${c.text}`;
      prev.endMs = Math.max(prev.endMs, c.endMs);
      delete prev.words;
      continue;
    }
    if (prev && prev.endMs > c.startMs) prev.endMs = c.startMs;
    out.push(c);
  }
  return out;
}

/** Letters per line a viewer reads at a glance; half for scripts whose letters are twice as wide. */
export const lineLimit = (text: string): number => (isUnspaced(text) ? 20 : 42);

/** A phrase in two lines at most, broken where it reads best: lines of a similar length, after a comma
 *  if there is one near the middle. A phrase with its own lines keeps them. */
export function wrapCue(text: string): string {
  const clean = text.trim();
  if (clean.includes("\n") || [...clean].length <= lineLimit(clean)) return clean;
  const at = bestBreak(clean);
  return at === null ? clean : `${clean.slice(0, at).trimEnd()}\n${clean.slice(at).trimStart()}`;
}

/** Where to break a text in two, as an index, or null when it's a single word. */
export function bestBreak(text: string): number | null {
  let best: number | null = null;
  let bestCost = Infinity;
  let i = 0;
  for (const word of splitWords(text)) {
    const at = i;
    i += word.length;
    if (at === 0) continue;
    const cost = Math.abs(at / text.length - 0.5) - (endsSentence(text.slice(0, at)) || endsClause(text.slice(0, at)) ? 0.14 : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = at;
    }
  }
  return best;
}

function stamp(ms: number, comma: boolean): string {
  const t = Math.max(0, Math.round(ms));
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(t / 3_600_000))}:${two(Math.floor(t / 60_000) % 60)}:${two(Math.floor(t / 1000) % 60)}${comma ? "," : "."}${String(t % 1000).padStart(3, "0")}`;
}

/** The file's text. SRT goes with Windows line ends, which every player reads; both are meant to be
 *  saved as UTF-8. */
export function writeSubtitles(cues: readonly Cue[], format: SubtitleFormat): string {
  const list = cues.filter((c) => c.text.trim() && c.endMs > c.startMs);
  const body = (c: Cue) => {
    // A blank line would end the entry, and an arrow would read as a time.
    const text = c.text.split("\n").map((l) => l.trim()).filter(Boolean).join("\n").replace(/-->/g, "→");
    return format === "vtt" ? text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") : text;
  };
  if (format === "vtt") return `WEBVTT\n\n${list.map((c) => `${stamp(c.startMs, false)} --> ${stamp(c.endMs, false)}\n${body(c)}\n`).join("\n")}`;
  return list.map((c, i) => `${i + 1}\n${stamp(c.startMs, true)} --> ${stamp(c.endMs, true)}\n${body(c)}\n`).join("\n").replace(/\n/g, "\r\n");
}
