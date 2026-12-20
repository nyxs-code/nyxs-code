import { needsSpace } from "./captionLook";
import { bestBreak, lineLimit, wrapCue, type Cue } from "./subtitleFile";
import { clipEnd, newId, type Caption, type CaptionsClip, type Composition, type SecondCaptions, type TextStyle, type Transform } from "./timelineSchema";
import { alignWords, endsSentence, isUnspaced, pausesWithin, splitWords, spreadWords, type Range } from "./wordAlign";

/** Captions as phrases: what a subtitle file holds, what is translated and what the second language
 *  shows. The clip keeps words (the styles light them one by one); these functions go between both. */

export interface Phrase {
  startMs: number;
  endMs: number;
  text: string;
  /** It came whole from a file, with its own times. */
  whole: boolean;
}

const LONGEST_MS = 7000;
/** A silence this long separates two phrases. */
const PAUSE_MS = 700;

/** The text of some words, with the space each one brings (a "\n" too). */
export function captionsText(words: readonly { text: string }[]): string {
  let out = "";
  for (const { text } of words) {
    const word = text.trim();
    if (!word) continue;
    out += !out ? word : text.includes("\n") && /^\s/.test(text) ? `\n${word}` : /^\s/.test(text) || needsSpace(out, word) ? ` ${word}` : word;
  }
  return out;
}

/** The captions as phrases of one or two lines: the ones of the file they came from, or sentences, cut
 *  at a comma or a pause when they are long. */
export function phrasesOf(captions: readonly Caption[]): Phrase[] {
  const words = [...captions].filter((c) => c.text.trim()).sort((a, b) => a.startMs - b.startMs);
  if (words.length === 0) return [];
  const fromFile = words.some((w) => w.phraseEnd);
  const groups: Caption[][] = [];
  let group: Caption[] = [];
  words.forEach((w, i) => {
    group.push(w);
    const next = words[i + 1];
    const ends = fromFile ? w.phraseEnd : endsSentence(w.text.trim()) || (next && next.startMs - w.endMs >= PAUSE_MS);
    if (next && !ends) return;
    groups.push(group);
    group = [];
  });
  const list = fromFile ? groups : joinShort(groups).flatMap(splitLong);
  return list.map((g) => ({ startMs: g[0].startMs, endMs: g[g.length - 1].endMs, text: captionsText(g), whole: fromFile }));
}

const lengthOf = (g: readonly Caption[]) => [...captionsText(g)].length;
const maxLength = (g: readonly Caption[]) => lineLimit(captionsText(g)) * 2;

/** "Yes." alone would flash by: it goes with the next phrase when they are said together. */
function joinShort(groups: Caption[][]): Caption[][] {
  const out: Caption[][] = [];
  for (const g of groups) {
    const prev = out[out.length - 1];
    const both = prev && [...prev, ...g];
    const brief = prev && (prev[prev.length - 1].endMs - prev[0].startMs < 1000 || g[g.length - 1].endMs - g[0].startMs < 700);
    if (both && brief && g[0].startMs - prev[prev.length - 1].endMs < 300 && lengthOf(both) <= maxLength(both) && both[both.length - 1].endMs - both[0].startMs <= LONGEST_MS) out[out.length - 1] = both;
    else out.push(g);
  }
  return out;
}

function splitLong(g: Caption[]): Caption[][] {
  const span = g[g.length - 1].endMs - g[0].startMs;
  if (g.length < 2 || (lengthOf(g) <= maxLength(g) && span <= LONGEST_MS)) return [g];
  const total = lengthOf(g);
  let best = 1;
  let bestCost = Infinity;
  let length = 0;
  for (let i = 1; i < g.length; i++) {
    length += [...g[i - 1].text].length;
    const pause = g[i].startMs - g[i - 1].endMs;
    const cost = Math.abs(length / total - 0.5) - (/[,;:、，；：—–]["”’)]*$/.test(g[i - 1].text.trim()) ? 0.22 : 0) - Math.min(0.2, pause / 2000);
    if (cost < bestCost) {
      bestCost = cost;
      best = i;
    }
  }
  return [...splitLong(g.slice(0, best)), ...splitLong(g.slice(best))];
}

/** A phrase's words with their times: the file's if it has them, or laid over the phrase by the audio's
 *  pauses (in ms of the same clock as the phrase), or by their length without audio. */
function wordsOfPhrase(cue: Cue, pauses: readonly Range[] | undefined): Caption[] {
  const words = splitWords(cue.text);
  let timed = cue.words && cue.words.length === words.length ? cue.words.map((w, i) => ({ ...w, text: words[i] })) : null;
  if (!timed) {
    const length = cue.endMs - cue.startMs;
    const quiet = pauses ? pausesWithin(pauses, cue.startMs, cue.endMs) : [];
    const placed = (quiet.length ? alignWords(words, length, quiet) : null) ?? spreadWords(words, length, voicedBetween(quiet, length));
    timed = placed.map((w) => ({ text: w.text, startMs: w.startMs + cue.startMs, endMs: w.endMs + cue.startMs }));
  }
  return timed.map((w, i) => ({
    text: i === 0 ? ` ${w.text.trim()}` : w.text,
    startMs: Math.round(w.startMs),
    endMs: Math.round(Math.max(w.startMs, w.endMs)),
    // The phrase goes when its time is up, not when its last word is said.
    ...(i === timed.length - 1 ? { endMs: cue.endMs, phraseEnd: true } : {}),
  }));
}

/** What is left between pauses; nothing when the pauses take nearly everything (music, a wrong file). */
function voicedBetween(pauses: readonly Range[], length: number): Range[] {
  const out: Range[] = [];
  let at = 0;
  for (const [s, e] of pauses) {
    if (s > at) out.push([at, s]);
    at = Math.max(at, e);
  }
  if (at < length) out.push([at, length]);
  return out.reduce((n, [s, e]) => n + e - s, 0) < length * 0.3 ? [] : out;
}

/** A file's phrases as the words of a captions clip. */
export function captionsFromCues(cues: readonly Cue[], pauses?: readonly Range[]): Caption[] {
  return cues.flatMap((c) => wordsOfPhrase(c, pauses)).map((c, i) => (i === 0 ? { ...c, text: c.text.trimStart() } : c));
}

/** A captions clip for a file made for the whole video: its times are the composition's. It ends with
 *  the video, and phrases past that stay in it, out of sight, for a longer video. */
export function clipFromCues(cues: readonly Cue[], comp: Pick<Composition, "fps" | "durationInFrames">, look: { name: string; style: TextStyle; transform: Transform; mode: CaptionsClip["mode"] } & Partial<CaptionsClip>, pauses?: readonly Range[]): CaptionsClip {
  const { name, style, transform, mode, ...rest } = look;
  return { ...rest, id: newId("captions"), type: "captions", name, from: 0, durationInFrames: comp.durationInFrames, transform, style, mode, captions: captionsFromCues(cues, pauses) };
}

/** Phrases as the second language of a clip that starts at `clipFromMs`. */
export function secondFromCues(cues: readonly Cue[], language: string, clipFromMs = 0): SecondCaptions {
  const captions = cues.flatMap((c): Caption[] => {
    if (c.endMs <= clipFromMs) return [];
    return [{ text: oneLine(c.text), startMs: Math.max(0, c.startMs - clipFromMs), endMs: c.endMs - clipFromMs, phraseEnd: true }];
  });
  return { language, captions };
}

/** A phrase's lines in one, but for a dialogue's. */
const oneLine = (text: string) => text.trim().replace(/\s*\n\s*(?![-–—\s])/g, () => (isUnspaced(text) ? "" : " "));

/** The translations of `phrases` (one for one) as a second language. One that takes more than two lines
 *  is shown in parts, each for its share of the time. */
export function secondFromTranslations(phrases: readonly Phrase[], texts: readonly string[], language: string, keep: Partial<Pick<SecondCaptions, "size" | "position">> = {}): SecondCaptions {
  const captions = phrases.flatMap((p, i) => {
    const parts = inParts(oneLine(texts[i] ?? ""), (p.endMs - p.startMs) / 1000);
    const total = parts.reduce((n, t) => n + [...t].length, 0);
    let done = 0;
    return parts.map((text): Caption => {
      const startMs = Math.round(p.startMs + ((p.endMs - p.startMs) * done) / total);
      done += [...text].length;
      return { text, startMs, endMs: Math.round(p.startMs + ((p.endMs - p.startMs) * done) / total), ...(p.whole ? { phraseEnd: true } : {}) };
    });
  });
  return { ...keep, language, captions };
}

function inParts(text: string, seconds: number): string[] {
  if (!text) return [];
  // A part on screen for under a second can't be read: better three lines.
  const at = [...text].length > lineLimit(text) * 2 && seconds >= 2 ? bestBreak(text) : null;
  if (at === null) return [text];
  return [...inParts(text.slice(0, at).trim(), seconds / 2), ...inParts(text.slice(at).trim(), seconds / 2)];
}

/** The second language as the main one, with its words timed inside each phrase, and the other way
 *  round. The first one without a known language can't be named, so it takes `fallback`. */
export function swapLanguages(clip: CaptionsClip, fallback = "und"): CaptionsClip {
  if (!clip.second) return clip;
  const { language, captions, ...look } = clip.second;
  const phrases = phrasesOf(clip.captions);
  return {
    ...clip,
    language,
    captions: captionsFromCues([...captions].sort((a, b) => a.startMs - b.startMs).map(({ text, startMs, endMs }) => ({ text, startMs, endMs }))),
    second: { ...look, language: clip.language ?? fallback, captions: phrases.map((p) => ({ text: oneLine(p.text), startMs: p.startMs, endMs: p.endMs, phraseEnd: true })) },
  };
}

export type SubtitleLanguages = "first" | "second" | "both";

export interface CueOptions {
  which?: SubtitleLanguages;
  /** The captions' track; the first one that has captions without it. */
  trackId?: string;
  /** Only this part of the composition, in frames, whose start becomes 0. */
  range?: [number, number];
}

/** The composition's captions as a file's entries, at the times of the finished video: cuts, moves and
 *  speed are already in where the clips are. */
export function compositionCues(comp: Composition, { which = "first", trackId, range }: CueOptions = {}): Cue[] {
  const track = comp.tracks.find((t) => (trackId ? t.id === trackId : t.clips.some((c) => c.type === "captions")));
  if (!track) return [];
  const ms = (frames: number) => (frames * 1000) / comp.fps;
  const [from, to] = range ? [ms(range[0]), ms(range[1])] : [0, ms(comp.durationInFrames)];
  const cues: (Cue & { whole: boolean })[] = [];
  const clips = track.clips.filter((c): c is CaptionsClip => c.type === "captions").sort((a, b) => a.from - b.from);
  for (const clip of clips) {
    const base = ms(clip.from);
    const end = Math.min(ms(clipEnd(clip)), to);
    for (const p of linesOf(clip, which)) {
      const startMs = Math.max(base + p.startMs, from);
      const endMs = Math.min(base + p.endMs, end);
      if (endMs - startMs < 1) continue;
      const prev = cues[cues.length - 1];
      // A cut in the middle of a translated phrase leaves it whole on both sides: it's one entry.
      if (prev && prev.text === p.text && startMs - prev.endMs < 50) prev.endMs = endMs;
      else cues.push({ startMs, endMs, text: p.text, whole: p.whole });
    }
  }
  // On screen words stay a little after they are said; a file's own phrases already have their time.
  return cues.map(({ whole, ...c }, i) => {
    const room = Math.min(cues[i + 1]?.startMs ?? to, to);
    const endMs = whole ? c.endMs : Math.max(c.endMs, Math.min(room, c.endMs + 400));
    return { startMs: Math.round(c.startMs - from), endMs: Math.round(endMs - from), text: wrapText(c.text) };
  });
}

/** Two languages are two blocks of lines: each wraps on its own. */
const SEPARATOR = "\u0000";
const wrapText = (text: string) => text.split(SEPARATOR).map(wrapCue).join("\n");

function linesOf(clip: CaptionsClip, which: SubtitleLanguages): Phrase[] {
  const second: Phrase[] = (clip.second?.captions ?? []).map((c) => ({ startMs: c.startMs, endMs: c.endMs, text: c.text.trim(), whole: !!c.phraseEnd }));
  if (which === "second") return second;
  const first = phrasesOf(clip.captions);
  if (which === "first" || second.length === 0) return first;
  const used = new Set<Phrase>();
  const out = first.map((p): Phrase => {
    // The parts of a phrase's translation are said inside it; another file's may be a little off.
    const said = second.filter((s) => !used.has(s) && Math.min(s.endMs, p.endMs) - Math.max(s.startMs, p.startMs) > (s.endMs - s.startMs) / 2);
    said.forEach((s) => used.add(s));
    if (said.length === 0) return p;
    const other = captionsText(said.map((s) => ({ text: s.text })));
    return { ...p, text: clip.second?.position === "above" ? `${other}${SEPARATOR}${p.text}` : `${p.text}${SEPARATOR}${other}` };
  });
  return [...out, ...second.filter((s) => !used.has(s))].sort((a, b) => a.startMs - b.startMs);
}
