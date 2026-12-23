import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MOST_MARKS, type VideoMark } from "../marks";
import { inkOver, MarksSurface } from "../marksSurface";

/** The next frame of the screen, when the test says so. */
let frames: (() => void)[] = [];
const nextFrame = () => {
  const due = frames;
  frames = [];
  due.forEach((f) => f());
};

function canvas() {
  const calls: [string, unknown[]][] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (own, name: string) => own[name] ?? ((...args: unknown[]) => void calls.push([name, args])),
    set: (own, name: string, v) => ((own[name] = v), true),
  });
  const of = (name: string) => calls.filter(([n]) => n === name).map(([, args]) => args);
  return { el: { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement, calls, of, paints: () => of("clearRect").length };
}

const VIEW = { stage: { left: 100, top: 0, width: 960, height: 540 }, composition: { width: 1920, height: 1080 }, width: 1160, height: 540, ratio: 1 };
const kept = (id: string, frame: number): VideoMark => ({ id, tool: "rect", color: "#e5342b", frame, points: [{ x: 0, y: 0 }, { x: 200, y: 200 }] });

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", () => (frames = []));
});
afterEach(() => vi.unstubAllGlobals());

describe("the canvas of the marks", () => {
  it("paints once for each frame of the screen, however much the pointer moves", () => {
    const c = canvas();
    const s = new MarksSurface(c.el);
    s.setView(VIEW);
    nextFrame();
    const before = c.paints();
    expect(s.begin("pen", "#e5342b", { x: 200, y: 100 })).toBe(true);
    for (let i = 0; i < 50; i++) s.move([{ x: 200 + i * 4, y: 100 }, { x: 202 + i * 4, y: 100 }]);
    nextFrame();
    expect(c.paints() - before).toBe(1);
    nextFrame();
    expect(c.paints() - before).toBe(1);
  });

  it("gives the stroke in pixels of the video, without the points that say nothing", () => {
    const s = new MarksSurface(canvas().el);
    s.setView(VIEW);
    s.begin("pen", "#e5342b", { x: 100, y: 0 });
    s.move([{ x: 100.4, y: 0 }, { x: 101, y: 0.5 }, { x: 340, y: 270 }]);
    expect(s.end(12)).toEqual({ tool: "pen", color: "#e5342b", frame: 12, points: [{ x: 0, y: 0 }, { x: 480, y: 540 }] });
    expect(s.end(0)).toBeNull();
    s.begin("arrow", "#e5342b", { x: 100, y: 0 });
    s.move([{ x: 200, y: 50 }]);
    s.move([{ x: 340, y: 270 }]);
    expect(s.end(0)!.points).toEqual([{ x: 0, y: 0 }, { x: 480, y: 540 }]);
  });

  it("begins only on the video, and not past the marks a message takes", () => {
    const s = new MarksSurface(canvas().el);
    expect(s.begin("pen", "#e5342b", { x: 200, y: 100 })).toBe(false);
    s.setView(VIEW);
    expect(s.begin("pen", "#e5342b", { x: 50, y: 100 })).toBe(false);
    s.setMarks(Array.from({ length: MOST_MARKS }, (_, i) => kept(`m${i}`, 0)));
    expect(s.begin("pen", "#e5342b", { x: 200, y: 100 })).toBe(false);
  });

  it("shows a mark on its own frame, and a video that plays over none paints nothing", () => {
    const c = canvas();
    const s = new MarksSurface(c.el);
    s.setView(VIEW);
    s.setMarks([kept("a", 30)]);
    nextFrame();
    expect(c.of("rect")).toHaveLength(0);
    const before = c.paints();
    for (let f = 1; f < 30; f++) s.setFrame(f);
    expect(frames).toHaveLength(0);
    s.setFrame(30);
    nextFrame();
    expect(c.of("rect")).toHaveLength(1);
    s.setFrame(31);
    nextFrame();
    expect(c.of("rect")).toHaveLength(1);
    expect(c.paints() - before).toBe(2);
  });

  it("has nothing on it while the player's picture is taken", () => {
    const c = canvas();
    const s = new MarksSurface(c.el);
    s.setView(VIEW);
    s.setMarks([kept("a", 0)]);
    s.setHidden(true);
    nextFrame();
    expect(c.of("rect")).toHaveLength(0);
    s.setHidden(false);
    nextFrame();
    expect(c.of("rect")).toHaveLength(1);
  });

  it("numbers them as the message will, only when there are several", () => {
    const c = canvas();
    const s = new MarksSurface(c.el);
    s.setView(VIEW);
    s.setMarks([kept("a", 0)]);
    nextFrame();
    expect(c.of("fillText")).toHaveLength(0);
    s.setMarks([kept("a", 5), kept("b", 0)]);
    nextFrame();
    expect(c.of("fillText").map(([n]) => n)).toEqual(["2"]);
  });

  it("draws an arrow with a filled head, and a press that hardly moved as a dot", () => {
    const c = canvas();
    const s = new MarksSurface(c.el);
    s.setView(VIEW);
    s.setMarks([{ id: "a", tool: "arrow", color: "#e5342b", frame: 0, points: [{ x: 200, y: 200 }, { x: 800, y: 200 }] }]);
    nextFrame();
    expect(c.of("fill")).toHaveLength(1);
    // The head begins at the tip; the body ends before it.
    expect(c.of("moveTo")).toEqual([[200, 100], [500, 100]]);
    expect(c.of("lineTo")[0][0]).toBeLessThan(480);
    s.setMarks([{ id: "a", tool: "arrow", color: "#e5342b", frame: 0, points: [{ x: 200, y: 200 }, { x: 204, y: 200 }] }]);
    nextFrame();
    expect(c.of("fill")).toHaveLength(1);
    expect(c.of("stroke")).toHaveLength(2);
  });

  it("writes in what can be read over each color", () => {
    expect([inkOver("#e5342b"), inkOver("#ffd60a")]).toEqual(["#ffffff", "#141414"]);
  });
});
