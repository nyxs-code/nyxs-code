// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MascotMood } from "@/lib/mascotMood";

const loads = vi.hoisted(() => new Map<string, () => void>());
vi.mock("@/lib/mascot/avellana", async (original) => ({
  ...(await original<typeof import("@/lib/mascot/avellana")>()),
  avellanaSheet: (mood: MascotMood) => new Promise((done) => loads.set(mood, () => done(mood))),
}));
vi.mock("@/lib/ipc", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/appearance", () => ({ useReducedMotion: () => false }));
import { AvellanaMascot } from "@/components/AvellanaMascot";

/** What each frame drew: [sheet, column, row, opacity]. */
let drawn: [string, number, number, number][];
beforeEach(() => {
  vi.useFakeTimers();
  loads.clear();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  drawn = [];
  const ctx = {
    globalAlpha: 1,
    globalCompositeOperation: "",
    clearRect: () => { drawn = []; },
    drawImage(sheet: unknown, x: number, y: number) {
      drawn.push([String(sheet), x / 192, y / 144, this.globalAlpha]);
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const loaded = (mood: MascotMood) => act(async () => { loads.get(mood)!(); });
const frames = (n: number) => act(async () => { for (let i = 0; i < n; i++) await vi.advanceTimersToNextTimerAsync(); });

it("keeps the gesture on screen until the next one is ready, then dissolves into it", async () => {
  const { rerender } = render(<AvellanaMascot mood="think" width={112} />);
  await loaded("think");
  await frames(13);
  expect(drawn).toEqual([["think", 1, 1, 1]]);

  rerender(<AvellanaMascot mood="code" width={112} />);
  await frames(1);
  expect(drawn).toEqual([["think", 2, 1, 1]]);
  await loaded("code");
  expect(drawn.map(([sheet]) => sheet)).toEqual(["think", "code"]);
  expect(drawn[0][3] + drawn[1][3]).toBeCloseTo(1);
  await frames(6);
  expect(drawn).toEqual([["code", 6, 0, 1]]);
});

it("skips a gesture that is no longer wanted when its sheet arrives", async () => {
  const { rerender } = render(<AvellanaMascot mood="rest" width={112} />);
  await loaded("rest");
  rerender(<AvellanaMascot mood="search" width={112} />);
  const late = loads.get("search")!;
  rerender(<AvellanaMascot mood="plan" width={112} />);
  await loaded("plan");
  await act(async () => late());
  await frames(8);
  expect(drawn.map(([sheet]) => sheet)).toEqual(["plan"]);
});

it("greets once and settles into resting", async () => {
  render(<AvellanaMascot mood="wave" width={112} />);
  await loaded("wave");
  await frames(80);
  expect(drawn).toEqual([["wave", 11, 5, 1]]);
  await loaded("rest");
  await frames(10);
  expect(drawn.map(([sheet]) => sheet)).toEqual(["rest"]);
});
