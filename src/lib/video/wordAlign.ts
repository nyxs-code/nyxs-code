/** Where each word of a transcript is said: the text is laid over the stretches between the audio's
 *  pauses, choosing the split whose lengths and punctuation fit them best, near the times the
 *  transcription gives each phrase. Against 18 min of narration with known word times, transcribed by the
 *  service (December 2026), half the words land within 68 ms and 99 in 100 within 480; without the
 *  phrases' times the last ones were 1.1 s off, and spreading the words over the voiced parts gave 400 ms
 *  and 2.5 s. Pure: no audio or model loads here. */

export type Range = [number, number];

export interface TimedWord {
  text: string;
  startMs: number;
  endMs: number;
}

const FRAME_MS = 20;
/** Shorter than this, a quiet moment may be the stop of a "t" or a "p" inside a word. */
export const MIN_PAUSE_MS = 80;
/** The level of a pause is judged against the sound around it, this far on each side. */
const AROUND_MS = 5000;
const STEP_FRAMES = 10;

/** The quiet stretches of `samples`, in ms from its start. */
export function pausesOf(samples: Float32Array, sampleRate: number, minMs = MIN_PAUSE_MS): Range[] {
  const size = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  const frames = Math.floor(samples.length / size);
  const rms = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * size; i < (f + 1) * size; i++) sum += samples[i] * samples[i];
    rms[f] = Math.sqrt(sum / size);
  }
  // One threshold every fifth of a second: sorting the surroundings of every frame took most of the time.
  const around = Math.round(AROUND_MS / FRAME_MS);
  const limits: number[] = [];
  for (let f = 0; f < frames; f += STEP_FRAMES) {
    const near = rms.slice(Math.max(0, f - around), f + around).sort();
    const low = near[Math.floor(near.length * 0.1)];
    const high = near[Math.floor(near.length * 0.9)];
    limits.push(Math.max(0.004, low + (high - low) * 0.12));
  }
  const out: Range[] = [];
  let start = -1;
  for (let f = 0; f <= frames; f++) {
    const quiet = f < frames && rms[f] <= limits[Math.floor(f / STEP_FRAMES)];
    if (quiet && start < 0) start = f;
    if (quiet || start < 0) continue;
    if ((f - start) * FRAME_MS >= minMs) out.push([start * FRAME_MS, f * FRAME_MS]);
    start = -1;
  }
  return out;
}

/** The parts of `pauses` between two times, counted from the first one. */
export function pausesWithin(pauses: readonly Range[], fromMs: number, toMs: number): Range[] {
  return pauses.flatMap(([a, b]): Range[] => (b > fromMs && a < toMs ? [[Math.max(a, fromMs) - fromMs, Math.min(b, toMs) - fromMs]] : []));
}

const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}ー]/u;
/** Scripts written without spaces between words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}ー]/u;

/** Whether `text` is mostly written without spaces between its words. */
export function isUnspaced(text: string): boolean {
  let unspaced = 0;
  let letters = 0;
  for (const c of text) {
    if (!/\p{L}/u.test(c)) continue;
    letters++;
    if (UNSPACED.test(c)) unspaced++;
  }
  return unspaced > 0 && unspaced * 2 >= letters;
}

/** The words of a text with the white space that goes before each one kept (" the", "\nand"): a
 *  language without spaces gets its words from the dictionary, its punctuation with the word before. */
export function splitWords(text: string): string[] {
  const out: string[] = [];
  for (const [, gap, chunk] of text.trim().matchAll(/(\s*)(\S+)/g)) {
    const space = out.length === 0 ? "" : gap.includes("\n") ? "\n" : gap ? " " : "";
    const parts = isUnspaced(chunk) ? dictionaryWords(chunk) : [chunk];
    parts.forEach((p, i) => out.push(i === 0 ? space + p : p));
  }
  return out;
}

let segmenter: Intl.Segmenter | null | undefined;

function dictionaryWords(chunk: string): string[] {
  if (segmenter === undefined) segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;
  if (!segmenter) return [...chunk];
  const out: string[] = [];
  let opening = "";
  for (const { segment, isWordLike } of segmenter.segment(chunk)) {
    const before = out[out.length - 1];
    // "A/B" or "3.5" inside such a text stays in one piece.
    if (isWordLike && before && !opening && !UNSPACED.test(before.slice(-1)) && !UNSPACED.test(segment[0]) && !/[\u3000-\u303f\uff00-\uffef]$/.test(before)) out[out.length - 1] += segment;
    else if (isWordLike) {
      out.push(opening + segment);
      opening = "";
    } else if (out.length === 0 || /^[\p{Ps}\p{Pi}]+$/u.test(segment)) opening += segment;
    else out[out.length - 1] += segment;
  }
  if (opening) {
    if (out.length) out[out.length - 1] += opening;
    else out.push(opening);
  }
  return out;
}

/** About how long a word takes to say, in a unit of its own. */
export function wordWeight(word: string): number {
  const plain = word.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const letters = [...plain].filter((c) => /[\p{L}\p{N}]/u.test(c));
  if (letters.length === 0) return 0.2;
  let syllables = (plain.match(/[aeiouyаеёиоуыэюяαεηιουω]+/g) ?? []).length;
  if (syllables === 0 || isUnspaced(word)) {
    syllables = 0;
    for (const c of word.normalize("NFC")) {
      if (HAN.test(c) || /\p{Script=Hangul}/u.test(c)) syllables += 1;
      else if (KANA.test(c)) syllables += 0.6;
      else if (/\p{L}/u.test(c)) syllables += 0.4;
    }
    return 0.15 + Math.max(0.5, syllables) * 0.8 + countDigits(plain) * 0.75;
  }
  return 0.15 + 0.5 * (Math.max(1, syllables) + countDigits(plain) * 1.5) + 0.14 * letters.length;
}

const countDigits = (s: string) => (s.match(/\p{N}/gu) ?? []).length;

const CLOSE = `["'”’»)\\]」』）]*$`;
const SENTENCE_END = new RegExp(`[.?!…。？！؟।]${CLOSE}`, "u");
const CLAUSE_END = new RegExp(`[,;:—–、，；：،]${CLOSE}`, "u");

export const endsSentence = (word: string): boolean => SENTENCE_END.test(word);
export const endsClause = (word: string): boolean => CLAUSE_END.test(word);

/** The words laid over the stretches with voice, each with time by its length: what is left when the text
 *  doesn't fit the pauses. Without stretches, over the whole span. */
export function spreadWords(words: readonly string[], durationMs: number, voiced: readonly Range[] = []): TimedWord[] {
  if (words.length === 0 || !(durationMs > 0)) return [];
  const spans = voiced.filter(([s, e]) => e > s).map(([s, e]): Range => [Math.max(0, s), Math.min(durationMs, e)]);
  const ranges: Range[] = spans.length > 0 ? spans : [[0, durationMs]];
  const speech = ranges.reduce((n, [s, e]) => n + (e - s), 0);
  const weights = words.map((w) => w.trim().length + 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const at = (position: number): number => {
    let left = position;
    for (const [s, e] of ranges) {
      if (left <= e - s) return Math.round(s + left);
      left -= e - s;
    }
    return Math.round(ranges[ranges.length - 1][1]);
  };
  let done = 0;
  return words.map((text, i) => {
    const startMs = at((done / total) * speech);
    done += weights[i];
    return { text, startMs, endMs: at((done / total) * speech) };
  });
}

/** How many pauses in a row may fall inside one stretch of words. */
const MAX_SKIPPED = 5;

/** Past these, the text and the pauses don't tell the same story (no punctuation, or words the speech
 *  doesn't have) and the fit is no better than a guess. With the right text at most 21 % of the pauses
 *  fell where nothing is marked and the cost stayed under 1.4; without punctuation, all of them and 2. */
const MAX_UNMARKED = 0.22;
const MAX_COST = 1.5;

/** A phrase as the transcription heard it: its words, from the position `first`, and about when. */
export interface HeardPhrase {
  first: number;
  startMs: number;
  endMs: number;
}

/** How far a pause may be from where a phrase is said to end before it costs, how much each ms costs, and
 *  the most it can: a phrase with absurd times must not decide on its own. */
const HEARD_SLACK_MS = 200;
const HEARD_COST = 0.01;
const HEARD_MOST = 6;
/** Going by the phrases makes the fit with the pauses at most this much worse when their times are right
 *  (1.13 at the worst); with every time wrong it was from 1.6 to 4 times worse. */
const HEARD_WORSE = 1.2;

/** The words' times, or null when the text doesn't fit the pauses: the caller then places the words its
 *  own way. `pauses` are in ms from the start of the audio the words are said in. With `phrases`, each
 *  stays about where it was heard, unless their times don't agree with the sound. */
export function alignWords(words: readonly string[], durationMs: number, pauses: readonly Range[], phrases: readonly HeardPhrase[] = []): TimedWord[] | null {
  const n = words.length;
  if (n === 0 || !(durationMs > 0)) return null;
  const inner = pausesWithin(pauses, 0, durationMs);
  const lead = inner.length && inner[0][0] <= FRAME_MS * 2 ? inner.shift()![1] : 0;
  const tail = inner.length && inner[inner.length - 1][1] >= durationMs - FRAME_MS * 2 ? inner.pop()![0] : durationMs;
  if (tail - lead < n * 20) return null;
  const m = inner.length;
  const length = inner.map(([a, b]) => b - a);
  const weights = [0];
  for (const w of words) weights.push(weights[weights.length - 1] + wordWeight(w));
  const perWeight = (tail - lead - length.reduce((a, b) => a + b, 0)) / weights[n];
  if (!(perWeight > 0)) return null;
  const startOf = (j: number) => (j === 0 ? lead : inner[j - 1][1]);
  const endOf = (j: number) => (j > m ? tail : inner[j - 1][0]);

  const fit = (heard: readonly HeardPhrase[] | null): Fit => {
    const astray = heard && astrayBy(heard, inner, n);
    // 2 after a sentence, 1 after a comma, 0 inside a clause.
    const mark: number[] = words.map((w) => (endsSentence(w) ? 2 : endsClause(w) ? 1 : 0));
    // Without punctuation, the end of a phrase is as good as a comma.
    for (const { first } of heard ?? []) if (first > 0 && first < n) mark[first - 1] = Math.max(mark[first - 1], 1);
    // What it costs that the marks before word i are read without a pause.
    const unpaused = [0, 0];
    for (let i = 1; i <= n; i++) unpaused[i + 1] = unpaused[i] + [0, 0.35, 1.6][mark[i - 1]];
    // cost[j][i]: the best way to have said i words by pause j (0 is the start, m + 1 the end).
    const cost = Array.from({ length: m + 2 }, () => new Float64Array(n + 1).fill(Infinity));
    const back = Array.from({ length: m + 2 }, () => new Int32Array(n + 1));
    cost[0][0] = 0;
    for (let j = 1; j <= m + 1; j++) {
      let skipped = 0;
      let silence = 0;
      for (let p = j - 1; p >= 0 && j - p <= MAX_SKIPPED; p--) {
        if (p < j - 1) {
          skipped += 0.6 + length[p] / 90;
          silence += length[p];
        }
        const room = endOf(j) - startOf(p) - silence;
        if (room <= 0) continue;
        for (let i0 = 0; i0 < n; i0++) {
          if (cost[p][i0] === Infinity) continue;
          for (let i = j > m ? n : i0 + 1; i <= n; i++) {
            const expected = (weights[i] - weights[i0]) * perWeight;
            if (j <= m && expected > room * 2.6 + 400) break;
            const off = (room - expected) / (Math.sqrt(expected * 90) + 40);
            let c = cost[p][i0] + 0.5 * off * off + skipped + unpaused[i] - unpaused[i0 + 1];
            if (j <= m) c += mark[i - 1] === 2 ? 0 : mark[i - 1] === 1 ? 0.5 + Math.max(0, length[j - 1] - 350) / 300 : 1.2 + Math.min(4, length[j - 1] / 130);
            if (astray && j <= m) c += astray[j][i];
            if (c < cost[j][i]) {
              cost[j][i] = c;
              back[j][i] = p * (n + 1) + i0;
            }
          }
        }
      }
    }
    let strayed = 0;
    for (let j = m + 1, i = n; astray && j > 0; ) {
      if (j <= m) strayed += astray[j][i];
      const from = back[j][i];
      i = from % (n + 1);
      j = Math.floor(from / (n + 1));
    }
    return { back, mark, cost: cost[m + 1][n] - strayed };
  };

  const alone = fit(null);
  const guided = phrases.length > 1 && m > 0 ? fit(phrases) : alone;
  const { back, mark, cost } = guided.cost <= alone.cost * HEARD_WORSE ? guided : alone;
  if (cost > MAX_COST * (m + 1)) return null;

  const out: TimedWord[] = new Array(n);
  let used = 0;
  let unmarked = 0;
  for (let j = m + 1, i = n; j > 0; ) {
    const p = Math.floor(back[j][i] / (n + 1));
    const i0 = back[j][i] % (n + 1);
    const inside = inner.slice(p, j - 1);
    const room = endOf(j) - startOf(p) - inside.reduce((a, [s, e]) => a + e - s, 0);
    // A time along the speech of this stretch, with the pauses inside it put back.
    const at = (share: number, isEnd: boolean) => {
      let t = startOf(p) + share * room;
      for (const [s, e] of inside) if (isEnd ? t > s : t >= s) t += e - s;
      return Math.round(t);
    };
    const span = weights[i] - weights[i0];
    for (let w = i0; w < i; w++) out[w] = { text: words[w], startMs: at((weights[w] - weights[i0]) / span, false), endMs: at((weights[w + 1] - weights[i0]) / span, true) };
    if (j <= m) {
      used++;
      if (mark[i - 1] === 0) unmarked++;
    }
    j = p;
    i = i0;
  }
  return unmarked > used * MAX_UNMARKED ? null : out;
}

interface Fit {
  /** For each pause and number of words, where the best way came from. */
  back: Int32Array[];
  /** What each word ends: 2 a sentence, 1 a clause or a phrase, 0 nothing. */
  mark: number[];
  /** How badly the words fit the pauses. */
  cost: number;
}

/** What it costs that each pause comes after each number of words, by how far it is from where the phrases
 *  were heard: between two of them, or inside the one those words are in. */
function astrayBy(phrases: readonly HeardPhrase[], pauses: readonly Range[], words: number): Float64Array[] {
  const phraseOf = new Int32Array(words);
  for (let i = 0, k = 0; i < words; i++) {
    while (k + 1 < phrases.length && phrases[k + 1].first <= i) k++;
    phraseOf[i] = k;
  }
  const out = Array.from({ length: pauses.length + 2 }, () => new Float64Array(words + 1));
  pauses.forEach(([from, to], p) => {
    for (let i = 1; i < words; i++) {
      const before = phrases[phraseOf[i - 1]];
      const after = phrases[phraseOf[i]];
      // The end of one and the start of the next can be told in either order.
      const off = before === after ? Math.max(after.startMs - from, to - after.endMs) : Math.max(from - Math.max(before.endMs, after.startMs), Math.min(before.endMs, after.startMs) - to);
      out[p + 1][i] = Math.min(HEARD_MOST, Math.max(0, off - HEARD_SLACK_MS) * HEARD_COST);
    }
  });
  return out;
}

/** A phrase this many times slower than the rest, and this much longer than it should be, has music or noise
 *  in its time. */
const TOO_SLOW = 2;
const TOO_LONG_MS = 1500;
/** Phrases needed to know how fast someone speaks. */
const ENOUGH_PHRASES = 4;
/** Closer than this, one phrase goes on from the other. */
const NEXT_TO_MS = 400;

/** The service stretches a phrase over the music or the noise beside it, which have no pauses to tell them from
 *  the voice. Phrases much slower than the rest are brought to the pace of whoever speaks, at the end that
 *  follows on from another phrase, or at their own end when they are the first after a while (a title
 *  sequence). Answers the phrases, and the pauses with what was taken from them. */
export function tightPhrases(words: readonly string[], phrases: readonly HeardPhrase[], durationMs: number, pauses: readonly Range[]): { phrases: HeardPhrase[]; pauses: Range[] } {
  const same = { phrases: [...phrases], pauses: [...pauses] };
  if (phrases.length < ENOUGH_PHRASES) return same;
  const said = phrases.map((p, k) => {
    const from = Math.max(0, p.startMs);
    const to = Math.min(durationMs, p.endMs);
    const quiet = to > from ? pausesWithin(pauses, from, to) : [];
    const weight = words.slice(p.first, phrases[k + 1]?.first ?? words.length).reduce((n, w) => n + wordWeight(w), 0);
    return { from, to, quiet, weight, voiced: to - from - quiet.reduce((n, [a, b]) => n + b - a, 0) };
  });
  const paces = said.filter((s) => s.voiced > 0 && s.weight > 0).map((s) => s.voiced / s.weight).sort((a, b) => a - b);
  const pace = paces[Math.floor(paces.length / 2)];
  if (!pace) return same;
  const taken: Range[] = [];
  const out = phrases.map((p, k) => {
    const { from, to, quiet, weight, voiced } = said[k];
    const need = weight * pace;
    if (voiced <= need * TOO_SLOW || voiced - need <= TOO_LONG_MS) return p;
    // One that runs into another has its times wrong, and `alignWords` knows what to do with those.
    if (from < (said[k - 1]?.to ?? 0) || to > (said[k + 1]?.from ?? durationMs)) return p;
    // The pauses inside are of who speaks: they stay within what is kept.
    const follows = k > 0 && from - said[k - 1].to <= NEXT_TO_MS;
    let left = need;
    let edge = follows ? from : to;
    for (let t = edge; left > 0 && t > from - 1 && t < to + 1; t += follows ? 20 : -20) {
      edge = t;
      const at = t - from;
      if (!quiet.some(([a, b]) => at >= a && at < b)) left -= 20;
    }
    taken.push(follows ? [edge, to] : [from, edge]);
    return follows ? { ...p, startMs: from, endMs: edge } : { ...p, startMs: edge, endMs: to };
  });
  if (!taken.length) return same;
  const merged: Range[] = [];
  for (const [a, b] of [...pauses, ...taken].sort((x, y) => x[0] - y[0])) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return { phrases: out, pauses: merged };
}

/** No one says a word this fast: a phrase with less time has a wrong one. */
const FASTEST_WORD_MS = 60;

/** Each phrase's words by the pauses inside it, or over its own voice, for a text that doesn't fit them as a
 *  whole. The silence at its ends is
 *  left out: the service tends to stretch a phrase's end over it. Null when the phrases' times can't be. */
export function spreadPhrases(words: readonly string[], phrases: readonly HeardPhrase[], durationMs: number, pauses: readonly Range[]): TimedWord[] | null {
  if (phrases.length < 2) return null;
  const out: TimedWord[] = [];
  for (const [k, p] of phrases.entries()) {
    const said = words.slice(p.first, phrases[k + 1]?.first ?? words.length);
    const from = Math.max(0, p.startMs, out[out.length - 1]?.endMs ?? 0);
    const to = Math.min(durationMs, p.endMs, phrases[k + 1]?.startMs ?? durationMs);
    if (to - from < said.length * FASTEST_WORD_MS) return null;
    const quiet = pausesWithin(pauses, from, to);
    const fitted = alignWords(said, to - from, quiet);
    const voiced: Range[] = [];
    let at = 0;
    for (const [a, b] of quiet) {
      if (a > at) voiced.push([at, a]);
      at = b;
    }
    if (at < to - from) voiced.push([at, to - from]);
    out.push(...(fitted ?? spreadWords(said, to - from, voiced)).map((w) => ({ ...w, startMs: w.startMs + from, endMs: w.endMs + from })));
  }
  return out;
}
