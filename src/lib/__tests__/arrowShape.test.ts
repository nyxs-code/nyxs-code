// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ARROW, arrowShape, paintArrow, type ArrowPoint } from "@/lib/arrowShape";

const dist = (a: ArrowPoint, b: ArrowPoint) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const middle = (a: ArrowPoint, b: ArrowPoint): ArrowPoint => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

/** A canvas that writes down what is drawn on it, with the width of each stroke. */
function recorder() {
  const calls: [string, ...number[]][] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (own, name: string) =>
      own[name] ?? ((...args: number[]) => void (/^(moveTo|lineTo|fill|stroke)$/.test(name) && calls.push(name === "stroke" ? [name, own.lineWidth as number] : [name, ...args]))),
    set: (own, name: string, v) => ((own[name] = v), true),
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

describe("the arrow", () => {
  it("has a body that ends at the base of a head whose tip is where it was released", () => {
    // The same numbers as in marks.rs.
    expect(arrowShape([0, 0], [100, 0], 4)).toEqual({ width: 4, line: [[0, 0], [82, 0]], heads: [[[100, 0], [82, 8.8], [82, -8.8]]] });
  });

  it("is the same one whatever its direction", () => {
    for (const to of [[0, 90], [-90, 0], [0, -90], [60, 70], [-60, 70], [-50, -80]] as ArrowPoint[]) {
      const { width, line, heads: [[tip, a, b]] } = arrowShape([0, 0], to, 4);
      expect(width).toBe(4);
      expect(tip).toEqual(to);
      expect(dist(a, b)).toBeCloseTo(4 * ARROW.half * 2);
      expect(dist(tip, line[1])).toBeCloseTo(4 * ARROW.length);
      expect(dist(line[1], middle(a, b))).toBeCloseTo(0);
      expect(dist(line[0], line[1]) + dist(line[1], tip)).toBeCloseTo(dist([0, 0], to));
    }
  });

  it("gets smaller when it's short, so its body always shows", () => {
    for (const length of [29, 15, 5, 0.01]) {
      const { width, line, heads: [[tip, a, b]] } = arrowShape([0, 0], [0, length], 4);
      expect(dist(...line)).toBeCloseTo(length * (1 - ARROW.most));
      expect(dist(a, b) / width).toBeCloseTo(ARROW.half * 2);
      expect(tip).toEqual([0, length]);
    }
    const both = arrowShape([0, 0], [20, 0], 4, { start: true });
    expect(both.heads).toHaveLength(2);
    expect(both.line[1][0] - both.line[0][0]).toBeCloseTo(8);
  });

  it("has no head without a length or when none is asked for", () => {
    expect(arrowShape([5, 5], [5, 5], 4).heads).toEqual([]);
    expect(arrowShape([0, 0], [9, 0], 4, { end: false })).toEqual({ width: 4, line: [[0, 0], [9, 0]], heads: [] });
    const { ctx, calls } = recorder();
    paintArrow(ctx, [5, 5], [5, 5], 4, "#e03131");
    expect(calls).toEqual([]);
  });
});

describe("the ones that repeat it", () => {
  it("draws the same in the browser's pages", async () => {
    let page = recorder();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => page.ctx) as never);
    new Function(readFileSync("src-tauri/src/agent/preview_agent.js", "utf8"))();
    const api = window as unknown as { __nyxsAgentRun: (id: string, cmd: string, args: object) => void };
    document.elementsFromPoint = () => [document.body];
    api.__nyxsAgentRun("1", "annotate", { tool: "arrow", color: "#e03131", width: 6 });
    await new Promise((r) => setTimeout(r, 0));
    const layer = document.querySelector("canvas[data-nyxs-annotations]")!;
    const at = (type: string, [clientX, clientY]: ArrowPoint) => layer.dispatchEvent(new MouseEvent(type, { clientX, clientY, button: 0, bubbles: true }));
    for (const [from, to] of [[[10, 10], [200, 90]], [[90, 80], [80, 70]]] as [ArrowPoint, ArrowPoint][]) {
      at("pointerdown", from);
      page = recorder();
      at("pointermove", to);
      const mine = recorder();
      paintArrow(mine.ctx, from, to, 6, "#e03131");
      expect(page.calls.map(([name]) => name)).toEqual(mine.calls.map(([name]) => name));
      page.calls.forEach(([, ...args], i) => args.forEach((v, k) => expect(v).toBeCloseTo(mine.calls[i][k + 1] as number)));
      // Not kept: the next one is drawn alone.
      at("pointermove", from);
      at("pointerup", from);
    }
    // A click without a drag leaves nothing.
    page = recorder();
    window.dispatchEvent(new Event("resize"));
    expect(page.calls).toEqual([]);
    vi.restoreAllMocks();
  });

  it("has the same proportions in the picture of a video", () => {
    const rust = readFileSync("src-tauri/src/video/marks.rs", "utf8");
    const value = (name: string) => Number(new RegExp(`const ${name}: f32 = ([\\d.]+);`).exec(rust)?.[1]);
    expect({ length: value("HEAD_LENGTH"), half: value("HEAD_HALF"), most: value("HEAD_MOST") }).toEqual(ARROW);
  });
});
