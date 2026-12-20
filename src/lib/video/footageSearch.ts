import { captionsText } from "./captionLanguages";
import { clipTime } from "./clipTime";
import type { AssetTranscript } from "./assetTranscript";
import type { WordTiming } from "./captions";
import { sentencesOf } from "./shorts";
import { clipFromAsset } from "./timelineOps";
import { clipEnd, type Asset, type CaptionsClip, type Clip, type Composition } from "./timelineSchema";

/** Finding a moment of the footage by what is said in it. Pure: the transcripts and the captions come in, and
 *  nothing is transcribed here. The editor's Media tab and the agent's `search_footage` share it. */

// Folding: a search finds "cañón" typed as "canon", in any case.

const ACCENTS = /[\u0300-\u036f]/g;

interface Folded {
  text: string;
  /** For each letter of `text`, where it was in the original. */
  from: number[];
}

/** Lower case and without accents, knowing where each letter came from. */
export function fold(text: string): Folded {
  let out = "";
  const from: number[] = [];
  let at = 0;
  for (const c of text) {
    const plain = c.toLowerCase().normalize("NFD").replace(ACCENTS, "");
    const letters = /\s/.test(c) ? " " : plain;
    out += letters;
    for (let i = 0; i < letters.length; i++) from.push(at);
    at += c.length;
  }
  return { text: out, from };
}

const plain = (text: string) => fold(text).text;
/** Written without spaces between words: a word can start anywhere. */
const NO_SPACES = /[\u0e00-\u0e7f\u3040-\u30ff\u3400-\u9fff]/;
const LETTER = /[\p{L}\p{N}]/u;

/** Where a term starts a word, from `at` on: "mar" is in "marzo" and not in "llamar". */
function termAt(text: string, term: string, at = 0): number {
  for (let i = text.indexOf(term, at); i >= 0; i = text.indexOf(term, i + 1)) {
    if (i === 0 || NO_SPACES.test(term[0]) || !LETTER.test(text[i - 1]) || !LETTER.test(term[0])) return i;
  }
  return -1;
}

// What is said

/** A sentence said in a file, or in captions nobody's transcript covers. */
export interface SaidLine {
  /** The file, whose times these are. */
  assetId?: string;
  /** The captions clip, whose times these are. */
  captionsId?: string;
  words: readonly WordTiming[];
  text: string;
  folded: Folded;
}

const lineOf = (words: readonly WordTiming[], where: Pick<SaidLine, "assetId" | "captionsId">): SaidLine => {
  const text = captionsText(words);
  return { ...where, words, text, folded: fold(text) };
};

const linesOf = (words: readonly WordTiming[], where: Pick<SaidLine, "assetId" | "captionsId">): SaidLine[] =>
  sentencesOf(words).map((s) => lineOf(words.slice(s.words[0], s.words[1] + 1), where));

export const transcriptLines = (assetId: string, t: Pick<AssetTranscript, "words">): SaidLine[] => linesOf(t.words, { assetId });

/** What the captions of a composition say, in both of their languages. */
export function captionLines(comp: Composition): SaidLine[] {
  return comp.tracks.flatMap((t) =>
    t.clips
      .filter((c): c is CaptionsClip => c.type === "captions")
      .flatMap((c) => {
        const length = (c.durationInFrames * 1000) / comp.fps;
        const shown = (words: readonly WordTiming[]) => words.filter((w) => w.text.trim() && w.startMs < length);
        return [c.captions, ...(c.second ? [c.second.captions] : [])].flatMap((words) => linesOf(shown(words), { captionsId: c.id }));
      }),
  );
}

/** A piece of the text shown, marked when it's what was searched. */
export interface TextPart {
  text: string;
  hit: boolean;
}

/** Where a moment is in the composition. */
export interface Place {
  clipId: string;
  frame: number;
}

export interface SaidHit {
  key: string;
  assetId?: string;
  captionsId?: string;
  parts: TextPart[];
  /** Where the first word searched is said, in the file's time (or the captions'). */
  atMs: number;
  /** What is shown, in the same time: it starts some seconds before. */
  startMs: number;
  endMs: number;
  /** Null when that moment isn't in the composition. */
  place: Place | null;
}

/** Where a moment of a file plays in the composition; a video clip before a sound. */
export function placeOf(comp: Composition, assetId: string, ms: number): Place | null {
  let heard: Place | null = null;
  for (const track of comp.tracks) {
    for (const clip of track.clips) {
      if ((clip.type !== "video" && clip.type !== "audio") || clip.assetId !== assetId) continue;
      const time = clipTime(clip, comp.fps);
      const inside = ms - (clip.trimStart * 1000) / comp.fps;
      if (inside < -50 || inside >= time.sourceMs) continue;
      const frame = Math.min(clipEnd(clip) - 1, clip.from + Math.round((Math.max(0, time.toClipMs(Math.max(0, inside))) * comp.fps) / 1000));
      if (clip.type === "video") return { clipId: clip.id, frame };
      heard ??= { clipId: clip.id, frame };
    }
  }
  return heard;
}

/** Letters shown before and after what was found. */
const BEFORE = 42;
const SHOWN = 120;

/** The part of a line around what was found, in whole words. */
function excerpt(line: SaidLine, from: number, to: number, terms: readonly string[]): Pick<SaidHit, "parts" | "atMs" | "startMs" | "endMs"> {
  const { words, text } = line;
  // Where each word is in the sentence.
  const spans: [number, number][] = [];
  let at = 0;
  for (const w of words) {
    const said = w.text.trim();
    const start = Math.max(at, text.indexOf(said, at));
    at = start + said.length;
    spans.push([start, at]);
  }
  let first = Math.max(0, spans.findIndex(([, end]) => end > from));
  let last = spans.filter(([start]) => start < to).length - 1;
  if (last < first) last = first;
  const atMs = words[first].startMs;
  const center = spans[first][0];
  while (first > 0 && center - spans[first - 1][0] <= BEFORE) first--;
  // A couple of words left out at the start would be a worse reading than having them.
  if (first > 0 && spans[first][0] <= 12) first = 0;
  while (last < words.length - 1 && spans[last + 1][1] - spans[first][0] <= SHOWN) last++;
  const [a, b] = [spans[first][0], Math.max(spans[last][1], last === words.length - 1 ? text.length : 0)];
  const shown = fold(text.slice(a, b));
  const marks: [number, number][] = [];
  for (const term of terms) {
    for (let i = termAt(shown.text, term); i >= 0; i = termAt(shown.text, term, i + term.length)) {
      marks.push([shown.from[i], shown.from[i + term.length] ?? b - a]);
    }
  }
  marks.sort((x, y) => x[0] - y[0]);
  const parts: TextPart[] = [];
  const add = (t: string, hit: boolean) => {
    if (t) parts.push({ text: t, hit });
  };
  let done = 0;
  const piece = text.slice(a, b);
  for (const [s, e] of marks) {
    if (s < done) continue;
    add(piece.slice(done, s), false);
    add(piece.slice(s, e), true);
    done = e;
  }
  add(piece.slice(done), false);
  if (first > 0) parts.unshift({ text: "…", hit: false });
  if (last < words.length - 1) parts.push({ text: "…", hit: false });
  return { parts, atMs, startMs: words[first].startMs, endMs: words[last].endMs };
}

interface Match {
  line: SaidLine;
  from: number;
  to: number;
  /** The words together, as they were typed. */
  exact: boolean;
}

function matchOf(line: SaidLine, whole: string, terms: readonly string[]): Match | null {
  const { text, from } = line.folded;
  const end = (i: number) => from[i] ?? line.text.length;
  const at = termAt(text, whole);
  if (at >= 0) return { line, from: from[at], to: end(at + whole.length), exact: true };
  if (terms.length < 2) return null;
  const places = terms.map((t) => termAt(text, t));
  if (places.some((p) => p < 0)) return null;
  const start = Math.min(...places);
  return { line, from: from[start], to: end(start + terms[places.indexOf(start)].length), exact: false };
}

/** Closer than this, the captions and the transcript say the same thing. */
const SAME_SECONDS = 1.5;

/** The moments where it's said: the words together first, then all of them in a sentence, each in the order
 *  of the files. `lines` are the transcripts' and then the captions': what both have is told once. */
export function searchSaid(lines: readonly SaidLine[], query: string, comp: Composition | null, most: number): { hits: SaidHit[]; total: number } {
  const whole = plain(query).replace(/\s+/g, " ").trim();
  if (!whole) return { hits: [], total: 0 };
  const terms = [...new Set(whole.split(" "))];
  const found = lines.flatMap((l) => matchOf(l, whole, terms) ?? []);
  const clips = new Map(comp?.tracks.flatMap((t) => t.clips).map((c) => [c.id, c]) ?? []);
  const hits: SaidHit[] = [];
  const heardAt: number[] = [];
  let total = 0;
  const wanted = found.sort((a, b) => Number(b.exact) - Number(a.exact) || Number(!!b.line.assetId) - Number(!!a.line.assetId));
  for (const m of wanted) {
    const { assetId, captionsId } = m.line;
    // Past what is shown only the count matters, and captions there say what a transcript said already.
    if (hits.length >= most && assetId) {
      total++;
      continue;
    }
    const shown = excerpt(m.line, m.from, m.to, [whole, ...terms]);
    const captions = captionsId ? clips.get(captionsId) : undefined;
    const place = assetId ? comp && placeOf(comp, assetId, shown.atMs) : captions && comp ? { clipId: captions.id, frame: captions.from + Math.round((shown.atMs * comp.fps) / 1000) } : null;
    if (place && comp) {
      if (captionsId && heardAt.some((f) => Math.abs(f - place.frame) < SAME_SECONDS * comp.fps)) continue;
      if (assetId) heardAt.push(place.frame);
    }
    total++;
    if (hits.length < most) hits.push({ key: `${assetId ?? captionsId}-${Math.round(shown.atMs)}-${hits.length}`, assetId, captionsId, ...shown, place });
  }
  return { hits, total };
}

/** The files whose name has the search in it. */
export function searchNames(assets: readonly Asset[], query: string): { asset: Asset; parts: TextPart[] }[] {
  const q = plain(query).trim();
  if (!q) return [];
  return assets.flatMap((asset) => {
    const { text, from } = fold(asset.name);
    const at = text.indexOf(q);
    if (at < 0) return [];
    const [a, b] = [from[at], from[at + q.length] ?? asset.name.length];
    const parts = [
      { text: asset.name.slice(0, a), hit: false },
      { text: asset.name.slice(a, b), hit: true },
      { text: asset.name.slice(b), hit: false },
    ];
    return [{ asset, parts: parts.filter((p) => p.text) }];
  });
}

// A piece of a file on the timeline

/** A stretch of a file, in its own time. */
export interface Stretch {
  fromMs: number;
  toMs: number;
}

/** The air left around what is said, so no word is cut. */
const LEAD_MS = 150;
const TAIL_MS = 300;
/** The most that is heard before the word that was searched. */
const BEFORE_MS = 1000;

/** The stretch of a moment found, with a little air: from the word searched, or from the start of what is
 *  shown when it's right there, to the end of it. */
export function stretchOf(hit: Pick<SaidHit, "atMs" | "startMs" | "endMs">): Stretch {
  const from = hit.atMs - hit.startMs <= BEFORE_MS - LEAD_MS ? hit.startMs : hit.atMs;
  return { fromMs: Math.max(0, from - LEAD_MS), toMs: hit.endMs + TAIL_MS };
}

/** A clip with only that stretch of the file. */
export function clipOfStretch(asset: Asset, comp: Composition, stretch: Stretch, frame: number): Clip | null {
  const clip = clipFromAsset(asset, comp, frame);
  if (!clip || (clip.type !== "video" && clip.type !== "audio")) return clip;
  const start = Math.min(clip.durationInFrames - 1, Math.max(0, Math.floor((stretch.fromMs * comp.fps) / 1000)));
  const end = Math.min(clip.durationInFrames, Math.max(start + 1, Math.ceil((stretch.toMs * comp.fps) / 1000)));
  return { ...clip, trimStart: start, durationInFrames: end - start };
}
