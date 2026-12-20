import { describe, expect, it } from "vitest";
import { applyPatch, diff } from "../timelinePatch";
import { MOST_STEPS, StepHistory, type StepsDelta, type StoredHistory, type StoredStep } from "../historySteps";
import type { Timeline } from "../timelineSchema";

const clip = (id: string, extra: object = {}) => ({ id, type: "text", from: 0, text: id, ...extra });
const doc = (clips: object[], extra: object = {}) => ({ version: 1, compositions: [{ id: "Main", tracks: [{ id: "t1", clips }] }], assets: [], ...extra }) as unknown as Timeline;
const json = (v: unknown) => JSON.parse(JSON.stringify(v));

/** The journal of `steps.rs`, in memory: everything crosses as JSON. */
class Journal {
  past: StoredStep[] = [];
  future: StoredStep[] = [];
  head: string | null = null;
  disk = "";
  lines = 0;

  write(h: StepHistory, current: Timeline, dragFrom?: Timeline): StepsDelta | null {
    const now = h.now(current, dragFrom);
    const raw = h.delta(now);
    this.disk = JSON.stringify(current);
    if (!raw) return null;
    const d = json(raw) as StepsDelta;
    const head = `h${this.disk}`;
    if (!d.reset && d.from !== this.head) {
      h.wrote(now, { head, stale: true });
      return d;
    }
    if (d.reset) this.past = this.future = [];
    this.past = [...this.past.slice(0, Math.max(0, this.past.length - d.pop)), ...d.push];
    this.future = [...this.future.slice(0, Math.max(0, this.future.length - d.rpop)), ...d.rpush];
    this.head = head;
    this.lines++;
    h.wrote(now, { head, stale: false });
    return d;
  }

  stored(outside: string | null = null): StoredHistory {
    return json({ head: this.head, past: this.past.slice(-MOST_STEPS), future: this.future, outside });
  }

  open(): { h: StepHistory; current: Timeline } {
    const h = new StepHistory();
    const current = JSON.parse(this.disk) as Timeline;
    h.load(this.stored(), current, (t) => JSON.parse(t) as Timeline);
    return { h, current };
  }
}

const back = (h: StepHistory, current: Timeline) => {
  const seen = [current];
  for (let r = h.undo(current); r; r = h.undo(seen[seen.length - 1])) seen.push(r.doc);
  return seen;
};

describe("patches", () => {
  const a = doc([clip("a"), clip("b", { props: { title: "x", size: 3 } }), clip("c")], { title: "one" });

  it("say only what changed, and give it back", () => {
    const moved = doc([clip("c"), clip("b", { props: { title: "y", size: 3 } }), clip("n")]);
    const p = json(diff(a, moved));
    expect(applyPatch(a, p)).toEqual(json(moved));
    expect(JSON.stringify(p)).not.toContain("size");
    expect(applyPatch(moved, json(diff(moved, a)))).toEqual(json(a));
  });

  it("leave alone what didn't change", () => {
    const next = doc([clip("a", { from: 9 }), clip("b", { props: { title: "x", size: 3 } }), clip("c")], { title: "one" });
    const out = applyPatch(a, diff(a, next)!) as Timeline;
    expect(out.compositions[0].tracks[0].clips[1]).toBe(a.compositions[0].tracks[0].clips[1]);
  });

  it("are null for two that say the same, with or without undefined keys", () => {
    expect(diff(a, json(a))).toBeNull();
    expect(diff({ x: 1, y: undefined }, { x: 1 })).toBeNull();
    expect(applyPatch({ x: 1, y: 2 }, json(diff({ x: 1, y: 2 }, { x: 1, y: undefined })))).toEqual({ x: 1 });
  });

  it("replace lists without ids whole", () => {
    expect(applyPatch({ k: [[0, 1]] }, json(diff({ k: [[0, 1]] }, { k: [[0, 1], [5, 2]] })))).toEqual({ k: [[0, 1], [5, 2]] });
    expect(applyPatch({ k: [] }, json(diff({ k: [] }, { k: [{ id: "a" }] })))).toEqual({ k: [{ id: "a" }] });
    expect(applyPatch({ k: [{ id: "a" }, { id: "a" }] }, json(diff({ k: [{ id: "a" }, { id: "a" }] }, { k: [{ id: "a" }] })))).toEqual({ k: [{ id: "a" }] });
  });

  it("say so when they aren't for a document", () => {
    const p = json(diff(a, doc([clip("a"), clip("b", { text: "other" }), clip("c")], { title: "one" })));
    expect(() => applyPatch(doc([clip("a")]), p)).toThrow();
  });
});

describe("steps on disk", () => {
  const docs = [doc([]), doc([clip("a")]), doc([clip("a", { from: 5 })]), doc([clip("a", { from: 5 }), clip("b")])];

  it("undo and redo the same after opening again", () => {
    const j = new Journal();
    const h = new StepHistory();
    for (let i = 1; i < docs.length; i++) {
      h.push(docs[i - 1]);
      j.write(h, docs[i]);
    }
    let { h: opened, current } = j.open();
    expect(back(opened, current)).toEqual([...docs].reverse());
    // All undone, and saved as it is: what was undone is still there to redo.
    j.write(opened, docs[0]);
    ({ h: opened, current } = j.open());
    expect(current).toEqual(docs[0]);
    expect(opened.canUndo).toBe(false);
    for (const want of docs.slice(1)) {
      current = opened.redo(current)!.doc;
      expect(current).toEqual(want);
    }
    expect(opened.canRedo).toBe(false);
  });

  it("go on from where they were: undo, reopen, undo, edit, reopen", () => {
    const j = new Journal();
    const h = new StepHistory();
    for (let i = 1; i < docs.length; i++) h.push(docs[i - 1]);
    j.write(h, docs[3]);
    const one = h.undo(docs[3])!.doc;
    j.write(h, one);
    const second = j.open();
    const two = second.h.undo(second.current)!.doc;
    expect(two).toEqual(docs[1]);
    const edited = doc([clip("a"), clip("z")]);
    second.h.push(two);
    j.write(second.h, edited);
    const third = j.open();
    expect(third.h.canRedo).toBe(false);
    expect(back(third.h, third.current)).toEqual([edited, docs[1], docs[0]]);
  });

  it("follow a step that goes on changing", () => {
    const j = new Journal();
    const h = new StepHistory();
    h.push(docs[0]);
    j.write(h, docs[1]);
    h.extend();
    const typed = doc([clip("a", { text: "typed" })]);
    const d = j.write(h, typed)!;
    expect([d.pop, d.push.length]).toEqual([1, 1]);
    const { h: opened, current } = j.open();
    expect(back(opened, current)).toEqual([typed, docs[0]]);
  });

  it("keep a drag saved halfway as a step", () => {
    const j = new Journal();
    const h = new StepHistory();
    h.push(docs[0]);
    j.write(h, docs[1]);
    const halfway = doc([clip("a", { from: 3 })]);
    j.write(h, halfway, docs[1]);
    expect(back(j.open().h, halfway)).toEqual([halfway, docs[1], docs[0]]);
    h.push(docs[1]);
    j.write(h, docs[2]);
    expect(j.past).toHaveLength(2);
    expect(back(j.open().h, docs[2])).toEqual([docs[2], docs[1], docs[0]]);
  });

  it("only tell the journal what is new", () => {
    const j = new Journal();
    const h = new StepHistory();
    let current = docs[0];
    for (let i = 0; i < 30; i++) {
      const next = doc([clip("a", { from: i })]);
      h.push(current);
      const d = j.write(h, (current = next))!;
      expect([d.pop, d.push.length]).toEqual([0, 1]);
    }
    expect(j.write(h, current)).toBeNull();
    current = h.undo(current)!.doc;
    const d = j.write(h, current)!;
    expect([d.pop, d.push.length, d.rpush.length]).toEqual([1, 0, 1]);
  });

  it("stay within the limit, in memory and for the journal", () => {
    const j = new Journal();
    const h = new StepHistory();
    let current = docs[0];
    for (let i = 0; i < MOST_STEPS + 40; i++) {
      h.push(current);
      const d = j.write(h, (current = doc([clip("a", { from: i })])))!;
      expect([d.pop, d.push.length]).toEqual([0, 1]);
    }
    const { h: opened, current: now } = j.open();
    expect(back(opened, now)).toHaveLength(MOST_STEPS + 1);
    h.push(current);
    j.write(h, docs[3]);
    expect(back(j.open().h, docs[3])).toEqual(back(h, docs[3]).map(json));
  });

  it("take the steps made while they were being read on top", () => {
    const j = new Journal();
    const h = new StepHistory();
    h.push(docs[0]);
    j.write(h, docs[1]);
    const late = new StepHistory();
    const current = JSON.parse(j.disk) as Timeline;
    late.push(current);
    late.load(j.stored(), current, () => null);
    expect(late.delta(late.now(docs[2]))).toMatchObject({ pop: 0, push: [{}] });
    expect(back(late, docs[2])).toEqual([docs[2], docs[1], docs[0]]);
  });

  it("make what changed outside one more step", () => {
    const j = new Journal();
    const h = new StepHistory();
    h.push(docs[0]);
    j.write(h, docs[1]);
    const opened = new StepHistory();
    opened.load(j.stored(JSON.stringify(docs[1])), docs[3], (t) => JSON.parse(t) as Timeline);
    expect(opened.delta(opened.now(docs[3]))).toMatchObject({ pop: 0, push: [{}] });
    j.write(opened, docs[3]);
    expect(back(j.open().h, docs[3])).toEqual([docs[3], docs[1], docs[0]]);
  });

  it("tell everything again when somebody else wrote in the journal", () => {
    const j = new Journal();
    const a = new StepHistory();
    a.push(docs[0]);
    j.write(a, docs[1]);
    const b = j.open();
    b.h.push(b.current);
    j.write(b.h, docs[2]);
    // The first one goes on without knowing.
    a.push(docs[1]);
    j.write(a, docs[3]);
    expect(j.past).toHaveLength(2);
    a.push(docs[3]);
    expect(j.write(a, docs[0])!.reset).toBe(true);
    expect(back(j.open().h, docs[0])).toEqual([docs[0], docs[3], docs[1], docs[0]]);
  });

  it("keep steps that were never used when telling everything again", () => {
    const j = new Journal();
    const h = new StepHistory();
    for (let i = 1; i < docs.length; i++) h.push(docs[i - 1]);
    j.write(h, docs[3]);
    const b = j.open();
    j.head = "somebody else's";
    const last = doc([clip("q")]);
    b.h.push(b.current);
    j.write(b.h, last);
    j.write(b.h, last);
    expect(back(j.open().h, last)).toEqual([last, ...[...docs].reverse()]);
  });

  it("carry the versions of a restoration both ways", () => {
    const j = new Journal();
    const h = new StepHistory();
    h.push(docs[0], { before: "v1", after: "v2" });
    j.write(h, docs[1]);
    const { h: opened, current } = j.open();
    const undone = opened.undo(current)!;
    expect(undone.files).toEqual({ before: "v1", after: "v2" });
    j.write(opened, undone.doc);
    const again = j.open();
    expect(again.h.redo(again.current)!.files).toEqual({ before: "v1", after: "v2" });
  });

  it("forget steps that don't match, and leave the document", () => {
    const h = new StepHistory();
    const bad: StoredStep = { p: { o: { compositions: { i: { Nope: { o: {} } }, a: ["Nope"] } } } };
    h.load({ head: "x", past: [bad, bad], future: [], outside: null }, docs[1], () => null);
    expect(h.undo(docs[1])).toBeNull();
    expect(h.canUndo).toBe(false);
  });
});
