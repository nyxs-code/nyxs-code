import { lineLimit } from "./subtitleFile";
import type { Caption } from "./timelineSchema";
import { endsClause, endsSentence } from "./wordAlign";

/** Where captions read line by line change screen. By time alone a screen ended anywhere ("of those of us who
 *  studied the / Music Production degree"): the cut is chosen by what is said. */

/** What a screen lasts, about, and at most. */
const USUAL_MS = 2600;
const LONGEST_MS = 4500;
/** A shorter one is gone before it's read. */
const SHORTEST_MS = 900;
/** A silence this long is where one changes screen. */
const PAUSE_MS = 250;

/** What it costs to change screen after a word: nothing at the end of a sentence, and the most after a short
 *  word, which belongs with the next one ("the", "de", "und"). `ends`: the transcription ended a phrase there. */
function breakCost(word: Caption, next: Caption, ends: boolean): number {
  const text = word.text.trim();
  if (endsSentence(text)) return 0;
  const pause = next.startMs - word.endMs;
  if (endsClause(text)) return pause >= PAUSE_MS ? 0.1 : 0.4;
  if (pause >= PAUSE_MS) return 0.5;
  // The transcription also ends phrases halfway: it helps to choose, and doesn't decide.
  return ([...text].length <= 3 ? 2.6 : 1.5) - (ends ? 0.6 : 0);
}

/** The captions with `pageEnd` on the last word of each screen. `ends` are the positions where the
 *  transcription ended a phrase. */
export function withPageEnds(captions: readonly Caption[], ends: ReadonlySet<number> = new Set()): Caption[] {
  const n = captions.length;
  if (n === 0) return [];
  const most = lineLimit(captions.map((c) => c.text).join("")) + 4;
  const letters = [0];
  for (const c of captions) letters.push(letters[letters.length - 1] + [...c.text].length);
  const cost = new Float64Array(n + 1).fill(Infinity);
  const from = new Int32Array(n + 1);
  cost[0] = 0;
  for (let end = 1; end <= n; end++) {
    const last = captions[end - 1];
    const cut = end === n ? 0 : breakCost(last, captions[end], ends.has(end - 1));
    let shared = 0;
    for (let start = end - 1; start >= 0; start--) {
      const ms = last.endMs - captions[start].startMs;
      const long = ms > LONGEST_MS || letters[end] - letters[start] > most;
      // A single word can be longer than everything: it goes alone.
      if (long && start < end - 1) break;
      // Two sentences on a screen, only when one of them would be too short for its own.
      if (start < end - 1 && endsSentence(captions[start].text.trim())) shared += 0.5;
      const brief = ms < SHORTEST_MS ? (1 - ms / SHORTEST_MS) * 2 : 0;
      const c = cost[start] + cut + brief + shared + 0.6 * Math.abs(ms - USUAL_MS) / USUAL_MS;
      if (c < cost[end]) {
        cost[end] = c;
        from[end] = start;
      }
    }
  }
  const last = new Set<number>();
  for (let end = n; end > 0; end = from[end]) last.add(end - 1);
  return captions.map((c, i) => (last.has(i) ? { ...c, pageEnd: true } : c));
}
