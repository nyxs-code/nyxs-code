import { describe, expect, it } from "vitest";
import { markSamples, markShape, MOST_POINTS, simplify, tidyMark, type MarkPoint, type MarkShape, type MarkTool, type VideoMark } from "../marks";

const HD = { width: 1920, height: 1080 };
type Pair = [number, number];
const points = (list: Pair[]): MarkPoint[] => list.map(([x, y]) => ({ x, y }));
const shape = (tool: MarkTool, list: Pair[]) => markShape({ tool, points: points(list) }, HD);
/** A stroke round an ellipse, from one angle to another (in turns), as a steady hand draws it. */
const round = (cx: number, cy: number, rx: number, ry: number, from: number, to: number): Pair[] =>
  Array.from({ length: 60 }, (_, i) => {
    const a = 2 * Math.PI * (from + ((to - from) * i) / 59);
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
  });
/** A stroke through these corners, a point every 12 pixels. */
const line = (corners: Pair[]): Pair[] =>
  corners.slice(1).flatMap(([x, y], i) => {
    const [a, b] = corners[i];
    const n = Math.max(1, Math.round(Math.hypot(x - a, y - b) / 12));
    return Array.from({ length: n }, (_, k): Pair => [a + ((x - a) * (k + 1)) / n, b + ((y - b) * (k + 1)) / n]);
  });

describe("what a mark means", () => {
  it("a tap is a point with any tool, and a number always is", () => {
    for (const tool of ["arrow", "circle", "rect", "pen"] as const) expect(shape(tool, [[400, 300], [404, 302]])).toEqual({ kind: "point", at: { x: 402, y: 301 } });
    expect(shape("number", [[10, 20]])).toEqual({ kind: "point", at: { x: 10, y: 20 } });
  });

  it("an arrow points at where it ends, and a box is the same from any corner", () => {
    expect(shape("arrow", [[100, 100], [700, 400]])).toEqual({ kind: "arrow", from: { x: 100, y: 100 }, tip: { x: 700, y: 400 } });
    expect(shape("rect", [[700, 400], [100, 100]])).toMatchObject({ kind: "zone", round: false, box: { x: 100, y: 100, width: 600, height: 300 } });
    expect(shape("circle", [[100, 400], [700, 100]])).toMatchObject({ kind: "zone", round: true });
  });

  it("a free stroke that closes is an area, stopping short of where it began or going past it", () => {
    for (const [from, to] of [[0, 1], [0.1, 1.02], [0, 0.95], [0.3, 1.45]]) expect(shape("pen", round(900, 500, 260, 140, from, to)).kind, `${from} to ${to}`).toBe("zone");
    expect(shape("pen", round(900, 500, 260, 140, 0, 0.6)).kind).toBe("line");
    expect(shape("pen", line([[100, 100], [500, 110], [490, 400], [95, 390], [105, 120]])).kind).toBe("zone");
  });

  it("a scribble back and forth is a line, not an area", () => {
    expect(shape("pen", line([[300, 600], [900, 604], [310, 612], [905, 616]])).kind).toBe("line");
  });

  it("an arrow drawn by hand is an arrow, and a tick or a zigzag isn't", () => {
    const drawn = shape("pen", line([[200, 200], [800, 420], [700, 440], [800, 420], [740, 330]]));
    expect(drawn.kind).toBe("arrow");
    const { tip } = drawn as Extract<MarkShape, { kind: "arrow" }>;
    expect(Math.hypot(tip.x - 800, tip.y - 420)).toBeLessThan(20);
    expect(shape("pen", line([[200, 300], [300, 420], [600, 100]])).kind).toBe("line");
    expect(shape("pen", line([[100, 500], [300, 300], [500, 500], [700, 300], [900, 500]])).kind).toBe("line");
  });
});

describe("a stroke as it's kept", () => {
  it("has few points, whole ones, inside the video", () => {
    const mark: VideoMark = { id: "m", tool: "pen", color: "#ff0000", frame: 12.4, points: points(round(100, 500, 300, 200, 0, 1)) };
    const tidy = tidyMark(mark, HD);
    expect(tidy.frame).toBe(12);
    expect(tidy.points.length).toBeLessThan(45);
    expect(tidy.points.every((p) => Number.isInteger(p.x) && p.x >= 0 && p.x <= 1920)).toBe(true);
    const wild = { ...mark, points: Array.from({ length: 4000 }, (_, i): MarkPoint => ({ x: 900 + 800 * Math.sin(i * 1.7), y: 500 + 400 * Math.cos(i * 2.3) })) };
    expect(tidyMark(wild, HD).points.length).toBeLessThanOrEqual(MOST_POINTS);
  });

  it("a straight one is its two ends", () => {
    expect(simplify(points(line([[0, 0], [600, 300]])), 1)).toHaveLength(2);
  });
});

describe("where to look under a mark", () => {
  it("across an area, only what is inside it", () => {
    const box = markSamples(shape("rect", [[0, 0], [700, 700]]), HD);
    const oval = markSamples(shape("circle", [[0, 0], [700, 700]]), HD);
    expect(box.on).toHaveLength(49);
    expect(oval.on.length).toBeGreaterThan(30);
    expect(oval.on.every((p) => Math.hypot(p.x - 350, p.y - 350) <= 350)).toBe(true);
    expect(box.each * box.on.length).toBeCloseTo(490_000);
  });

  it("an arrow at its tip and just ahead of it, and a flat line over the words it runs under", () => {
    const arrow = markSamples(shape("arrow", [[0, 500], [400, 500]]), HD);
    expect(arrow.on).toEqual([{ x: 400, y: 500 }]);
    expect(arrow.near.every((p) => p.x > 400 && p.y === 500)).toBe(true);
    const under = markSamples(shape("pen", line([[200, 800], [900, 800]])), HD);
    expect(under.on[0].x).toBeLessThan(230);
    expect(under.on.at(-1)!.x).toBeCloseTo(900);
    expect(under.near.every((p) => p.y < 800)).toBe(true);
    expect(markSamples(shape("pen", line([[200, 100], [220, 900]])), HD).near).toEqual([]);
  });
});
