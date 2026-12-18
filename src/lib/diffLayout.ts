import { diffWordsWithSpace } from "diff";
import type { Token } from "@/lib/highlight";
import type { DiffLine } from "@/lib/toolDetail";

/** Half-open character ranges `[start, end)` within a line. */
export type Ranges = [number, number][];

/** How much comparing is still allowed. One unit is about one step of the word diff: the work is
 *  counted, not timed, so a diff always gets the same marks. */
export type WorkBudget = { left: number };

/** Word marks are computed while drawing, and their cost grows with the square of what changed.
 *  This is what one pair of lines may use: more than 400 changed words, in a line of any length
 *  a person writes. */
export const MAX_LINE_WORK = 200_000;
/** What all the lines of a file may use together. */
export const MAX_FILE_WORK = 2_000_000;

/** Pairs of lines longer than this, together, are compared without their common ends. */
const TRIM_FROM = 3_000;
/** Reading characters is much cheaper than a step: how many of them count as one, when splitting
 *  a line into words and when walking over the words two lines share. */
const CHARS_PER_UNIT = { split: 8, walk: 32 };

/** The most `edits` whose `editWork` fits in `work`. `shorter` is the length of the shorter text:
 *  each edit tries at most one path per edit so far, and never more than fit in that text. */
function editsWithin(work: number, shorter: number): number {
  const paths = 2 * shorter + 2;
  return Math.floor(Math.min(Math.max(Math.sqrt(work), work / paths), (work * CHARS_PER_UNIT.walk) / Math.max(1, shorter)));
}

function editWork(edits: number, shorter: number): number {
  return edits * Math.min(edits, 2 * shorter + 2) + (edits * shorter) / CHARS_PER_UNIT.walk;
}

/** Whether a cut at `at` would split a word, a run of spaces or a surrogate pair. */
function cutsWord(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return false;
  return /^(?:[\p{L}\p{M}\p{N}_]{2}|\s{2}|[\u{10000}-\u{10FFFF}])$/u.test(text.slice(at - 1, at + 1));
}

/** How many characters two lines share at their start and at their end, in whole words. */
function commonEnds(a: string, b: string): { start: number; end: number } {
  const shorter = Math.min(a.length, b.length);
  let start = 0;
  while (start < shorter && a[start] === b[start]) start++;
  while (start > 0 && (cutsWord(a, start) || cutsWord(b, start))) start--;
  let end = 0;
  while (end < shorter - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  while (end > 0 && (cutsWord(a, a.length - end) || cutsWord(b, b.length - end))) end--;
  return { start, end };
}

/** Character ranges that changed between a removed line and the added line paired with it, or
 *  null when finding them takes more work than a line, or what is left of `budget`, allows. */
export function wordRanges(
  oldText: string,
  newText: string,
  budget: WorkBudget = { left: MAX_LINE_WORK },
): { del: Ranges; add: Ranges } | null {
  if (oldText === newText) return { del: [], add: [] };

  // Only long lines are trimmed: among equally short diffs, trimming can pick another one, and
  // normal lines keep the marks of the plain comparison.
  let start = 0;
  if (oldText.length + newText.length > TRIM_FROM) {
    const ends = commonEnds(oldText, newText);
    start = ends.start;
    oldText = oldText.slice(start, oldText.length - ends.end);
    newText = newText.slice(start, newText.length - ends.end);
    // Something only added or only removed needs no comparison, however long it is.
    if (!oldText) return { del: [], add: [[start, start + newText.length]] };
    if (!newText) return { del: [[start, start + oldText.length]], add: [] };
  }

  budget.left -= (oldText.length + newText.length) / CHARS_PER_UNIT.split;
  if (budget.left <= 0) return null;
  const shorter = Math.min(oldText.length, newText.length);
  const maxEditLength = editsWithin(Math.min(MAX_LINE_WORK, budget.left), shorter);
  const parts = diffWordsWithSpace(oldText, newText, { maxEditLength });
  if (!parts) {
    budget.left -= editWork(maxEditLength, shorter);
    return null;
  }
  const del: Ranges = [];
  const add: Ranges = [];
  let edits = 0;
  let o = start;
  let n = start;
  for (const part of parts) {
    const len = part.value.length;
    if (part.removed) { del.push([o, o + len]); o += len; edits += part.count; }
    else if (part.added) { add.push([n, n + len]); n += len; edits += part.count; }
    else { o += len; n += len; }
  }
  budget.left -= editWork(edits, shorter);
  return { del, add };
}

/** Pairs each run of removed lines with the run of added lines right after it, line by line:
 *  `[delIndex, addIndex]` into `diff`. The extra lines of the longer run stay unpaired. */
export function pairLines(diff: { type: string }[]): [number, number][] {
  const pairs: [number, number][] = [];
  let i = 0;
  while (i < diff.length) {
    if (diff[i].type !== "del") { i++; continue; }
    let j = i;
    while (j < diff.length && diff[j].type === "del") j++;
    let k = j;
    while (k < diff.length && diff[k].type === "add") k++;
    for (let p = 0; p < Math.min(j - i, k - j); p++) pairs.push([i + p, j + p]);
    i = k;
  }
  return pairs;
}

/** The pairs of `pairLines`, shortest first: the order to spend a file's budget in, so a few huge
 *  lines never leave the normal ones after them without marks. */
export function pairsByLength(diff: { type: string; text: string }[]): [number, number][] {
  const length = ([d, a]: [number, number]) => diff[d].text.length + diff[a].text.length;
  return pairLines(diff).sort((x, y) => length(x) - length(y));
}

const nonSpace = (s: string) => s.replace(/\s+/g, "").length;

/** Below this share of unchanged characters (over both lines) a pair reads as a rewrite: marking
 *  it would cover most of both lines, which says less than the line colors alone. */
export const MIN_SHARED = 0.4;

/** The words that changed in a modified line, or null when there is nothing worth marking: the
 *  lines are equal, too different or too long to compare within `budget`. Whitespace doesn't count
 *  towards how alike they are. */
export function wordMarks(oldText: string, newText: string, budget?: WorkBudget): { del: Ranges; add: Ranges } | null {
  const total = nonSpace(oldText) + nonSpace(newText);
  if (!total) return null;
  const ranges = wordRanges(oldText, newText, budget);
  if (!ranges) return null;
  const { del, add } = ranges;
  if (!del.length && !add.length) return null;
  const shared = del.reduce((n, [a, b]) => n - nonSpace(oldText.slice(a, b)), nonSpace(oldText));
  if ((2 * shared) / total < MIN_SHARED) return null;
  return { del, add };
}

/** The word marks of every modified line in a diff, by the line's index. */
export function diffWordMarks(diff: DiffLine[]): Map<number, Ranges> {
  const marks = new Map<number, Ranges>();
  const budget: WorkBudget = { left: MAX_FILE_WORK };
  for (const [d, a] of pairsByLength(diff)) {
    const m = wordMarks(diff[d].text, diff[a].text, budget);
    if (!m) continue;
    marks.set(d, m.del);
    marks.set(a, m.add);
  }
  return marks;
}

/** Cuts highlighted tokens where marks start and end, so a mark can sit on part of a token. */
export function splitTokens(tokens: Token[], marks: Ranges): (Token & { marked: boolean })[] {
  const out: (Token & { marked: boolean })[] = [];
  let pos = 0;
  for (const t of tokens) {
    const start = pos;
    const end = pos + t.text.length;
    pos = end;
    const cuts = new Set([start, end]);
    for (const [a, b] of marks) {
      if (a > start && a < end) cuts.add(a);
      if (b > start && b < end) cuts.add(b);
    }
    const points = [...cuts].sort((x, y) => x - y);
    for (let p = 0; p < points.length - 1; p++) {
      const a = points[p];
      const b = points[p + 1];
      out.push({ text: t.text.slice(a - start, b - start), cls: t.cls, marked: marks.some(([m0, m1]) => a >= m0 && b <= m1) });
    }
  }
  return out;
}

/** Unchanged lines kept on each side of a change when the rest of the run folds. */
export const FOLD_CONTEXT = 3;
/** Fewer hidden lines than this aren't worth a row that has to be opened. */
export const MIN_FOLDED = 4;

/** A stretch of `diff` from `start` to `end` (exclusive), shown or folded into one row. */
export type DiffSegment = { kind: "lines" | "fold"; start: number; end: number };

/** Splits a diff into shown stretches and folded runs of unchanged lines. A run keeps
 *  `FOLD_CONTEXT` lines next to each change; at the edges of the diff or a hunk there is no
 *  change to keep context for. A diff without changes doesn't fold. */
export function foldDiff(diff: DiffLine[], context = FOLD_CONTEXT, minFolded = MIN_FOLDED): DiffSegment[] {
  const isChange = (l: DiffLine | undefined) => l?.type === "add" || l?.type === "del";
  const folds: [number, number][] = [];
  if (diff.some(isChange)) {
    let i = 0;
    while (i < diff.length) {
      if (diff[i].type !== "context") { i++; continue; }
      let j = i;
      while (j < diff.length && diff[j].type === "context") j++;
      const from = isChange(diff[i - 1]) ? i + context : i;
      const to = isChange(diff[j]) ? j - context : j;
      if (to - from >= minFolded) folds.push([from, to]);
      i = j;
    }
  }
  const out: DiffSegment[] = [];
  let at = 0;
  for (const [from, to] of folds) {
    if (from > at) out.push({ kind: "lines", start: at, end: from });
    out.push({ kind: "fold", start: from, end: to });
    at = to;
  }
  if (at < diff.length) out.push({ kind: "lines", start: at, end: diff.length });
  return out;
}
