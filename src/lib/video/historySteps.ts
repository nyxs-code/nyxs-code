/**
 * The undo and redo steps of a document, and their copy on disk, so they are still there after the app
 * closes. In memory a step is the whole document it goes back to (it shares what didn't change with the
 * others). On disk it's only what changed, and a step read back becomes a document when it's used.
 *
 * Each save tells the journal (src-tauri/src/video/history/steps.rs) how its stacks differ from what it
 * has. They are compared, not recorded one by one, so a step that went on changing (typing, a drag),
 * one that was undone or a save that failed need nothing special.
 */
import { applyPatch, diff, type Patch } from "./timelinePatch";
import type { Timeline } from "./timelineSchema";

/** As many as are kept in each direction. */
export const MOST_STEPS = 200;

/** The versions a restoration went between: the code of the scenes goes with its step. */
export interface StepFiles {
  before: string;
  after: string;
}

interface Step {
  /** Null for one read from disk that hasn't been used yet. */
  doc: Timeline | null;
  /** From the document next to it, on the side of the current one; set when it was on disk. */
  patch: Patch | null;
  files?: StepFiles;
}

/** A step as the journal keeps it. */
export interface StoredStep {
  p: Patch;
  f?: [before: string, after: string];
}

export interface StoredHistory {
  /** The document these steps lead to, by name; null when there is no history yet. */
  head: string | null;
  past: StoredStep[];
  future: StoredStep[];
  /** That document, when the file holds another: it was changed outside. */
  outside: string | null;
}

/** What a save changes in the journal: the steps that go from the top of each stack, and the new ones. */
export interface StepsDelta {
  from: string | null;
  reset: boolean;
  pop: number;
  push: StoredStep[];
  rpop: number;
  rpush: StoredStep[];
}

/** The journal's answer. `stale`: somebody else wrote in it, and nothing was added. */
export interface StepsWritten {
  head: string;
  stale: boolean;
}

/** The stacks at some moment, and the document between them. */
export interface StepsNow {
  past: Step[];
  future: Step[];
  doc: Timeline | null;
}

const stored = (s: Step): StoredStep => ({ p: s.patch ?? { o: {} }, ...(s.files ? { f: [s.files.before, s.files.after] } : {}) });
const unread = (s: StoredStep): Step => ({ doc: null, patch: s.p, ...(s.f ? { files: { before: s.f[0], after: s.f[1] } } : {}) });

export class StepHistory {
  private past: Step[] = [];
  private future: Step[] = [];
  /** What the journal has. */
  private kept: StepsNow & { head: string | null } = { past: [], future: [], doc: null, head: null };
  /** The journal has to be told everything again. */
  private reset = false;

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** An edit: `before` is the document it was made on. */
  push(before: Timeline, files?: StepFiles): void {
    this.past.push({ doc: before, patch: null, ...(files ? { files } : {}) });
    this.future = [];
    this.trim();
  }

  /** The last step goes on: there is nothing to redo after it. */
  extend(): void {
    this.future = [];
  }

  undo(current: Timeline): { doc: Timeline; files?: StepFiles } | null {
    return this.move(this.past, this.future, current);
  }

  redo(current: Timeline): { doc: Timeline; files?: StepFiles } | null {
    return this.move(this.future, this.past, current);
  }

  private move(from: Step[], to: Step[], current: Timeline): { doc: Timeline; files?: StepFiles } | null {
    const step = from.at(-1);
    if (!step) return null;
    try {
      step.doc ??= applyPatch(current, step.patch!) as Timeline;
    } catch {
      // A journal that doesn't match the document: the steps under this one are no better.
      from.length = 0;
      return null;
    }
    from.pop();
    to.push({ doc: current, patch: null, ...(step.files ? { files: step.files } : {}) });
    return { doc: step.doc, files: step.files };
  }

  /** Puts the steps kept on disk under the ones made since `doc` was opened. */
  load(from: StoredHistory, doc: Timeline, parse: (text: string) => Timeline | null): void {
    if (!from.head) return;
    const outside = from.outside ? parse(from.outside) : null;
    if (from.outside && !outside) {
      this.reset = true;
      return;
    }
    const past = from.past.map(unread);
    const future = from.future.map(unread);
    this.kept = { past, future, doc: outside ?? doc, head: from.head };
    const made = this.past;
    if (outside && diff(doc, outside)) {
      // What changed outside is a step too, on top of the ones that led to what there was.
      this.past = [...past, { doc: outside, patch: null }, ...made];
    } else {
      this.past = [...past, ...made];
      if (made.length === 0 && this.future.length === 0) this.future = [...future];
    }
    this.trim();
  }

  /** Puts the steps of `other`, which led to the document this one started from, under its own. */
  addUnder(other: StepHistory): void {
    this.past = [...other.past, ...this.past];
    this.trim();
  }

  /** The journal isn't of this document (it had to be repaired, say): the next save starts another. */
  startOver(): void {
    this.reset = true;
  }

  private trim(): void {
    const extra = this.past.length - MOST_STEPS;
    if (extra <= 0) return;
    const gone = this.past.splice(0, extra);
    // They are still at the bottom of the journal, which counts from the top and trims itself.
    let same = 0;
    while (same < gone.length && this.kept.past[same] === gone[same]) same++;
    if (same) this.kept = { ...this.kept, past: this.kept.past.slice(same) };
  }

  /** The stacks as they are now. `dragFrom`: the document a drag in progress started from, whose step
   *  is only made when it ends. */
  now(doc: Timeline, dragFrom?: Timeline): StepsNow {
    const open = dragFrom && dragFrom !== doc ? [{ doc: dragFrom, patch: null }] : [];
    return { past: [...this.past, ...open], future: [...this.future], doc };
  }

  /** How `now` differs from what the journal has, or null when it doesn't. */
  delta(now: StepsNow): StepsDelta | null {
    const { kept, reset } = this;
    const a = changesOf(kept.past, now.past, kept.doc, now.doc, reset);
    const b = changesOf(kept.future, now.future, kept.doc, now.doc, reset);
    const empty = !a.pop && !a.push.length && !b.pop && !b.push.length;
    if (empty && (now.doc === kept.doc || (!kept.head && !now.past.length && !now.future.length))) return null;
    return { from: kept.head, reset, pop: a.pop, push: a.push, rpop: b.pop, rpush: b.push };
  }

  /** The delta of `now` was written down. One that couldn't be needs no word: the next covers it. */
  wrote(now: StepsNow, result: StepsWritten): void {
    this.reset = result.stale;
    if (!result.stale) this.kept = { ...now, head: result.head };
  }
}

/** What to take from the top of `had` (steps that led to `was`) and to put on it, to have `has` (that
 *  lead to `is`). */
function changesOf(had: Step[], has: Step[], was: Timeline | null, is: Timeline | null, all: boolean): { pop: number; push: StoredStep[] } {
  let same = 0;
  if (!all) {
    while (same < had.length && same < has.length && had[same] === has[same]) same++;
    // The top one is told from the document next to it: when that isn't the one it was, neither is it.
    if (same > 0 && same === has.length) {
      const neighbour = same < had.length ? had[same].doc : was;
      if (neighbour !== is && has[same - 1].doc) same--;
    }
  }
  for (let i = has.length - 1; i >= same; i--) {
    const step = has[i];
    const next = i === has.length - 1 ? is : has[i + 1].doc;
    // One not used since it was read keeps its patch: it has the same neighbour.
    if (step.doc && next) step.patch = diff(next, step.doc);
  }
  return { pop: had.length - same, push: has.slice(same).map(stored) };
}
