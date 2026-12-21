// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onFrame } from "../frameClock";

/** Runs `ms` of the page's time. */
function screen(ms: number) {
  vi.advanceTimersByTime(ms);
}

/** Frames asked of the browser: each one opens a measuring sequence in Chromium's compositor. */
let asked = 0;
let hidden = false;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  asked = 0;
  hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.stubGlobal("requestAnimationFrame", () => ++asked);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

function setHidden(now: boolean) {
  hidden = now;
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the frame clock", () => {
  it("draws about 30 times a second without asking the browser for a single frame", () => {
    // A frame asked for on every beat left Chromium's compositor a sequence it sometimes never closed:
    // after hours the chat's scrolling stopped answering (2026-12-20).
    const run = vi.fn();
    const off = onFrame(30, run);
    screen(2000);
    expect(run.mock.calls.length).toBeGreaterThanOrEqual(56);
    expect(run.mock.calls.length).toBeLessThanOrEqual(62);
    expect(asked).toBe(0);
    off();
  });

  it("draws everything in the same frames, whenever each one started", () => {
    const a: number[] = [];
    const b: number[] = [];
    const c: number[] = [];
    const offs = [onFrame(30, (t) => a.push(t))];
    screen(117);
    offs.push(onFrame(60, (t) => c.push(t)));
    screen(53);
    offs.push(onFrame(30, (t) => b.push(t)));
    screen(1000);
    expect(b.length).toBeGreaterThan(25);
    expect(b.every((t) => a.includes(t))).toBe(true);
    expect(a.filter((t) => t >= c[0]).every((t) => c.includes(t))).toBe(true);
    expect(c.length).toBeGreaterThan(55);
    offs.forEach((off) => off());
  });

  it("leaves no timer behind once nothing is left, and starts again", () => {
    onFrame(30, () => {})();
    expect(vi.getTimerCount()).toBe(0);
    const run = vi.fn();
    const off = onFrame(60, run);
    screen(500);
    expect(run.mock.calls.length).toBeGreaterThan(25);
    off();
  });

  it("keeps the ones at 30 moving after the last one at 60 goes, whatever frame it went on", () => {
    // A theme's shader at 60 goes away (opening a new session) while the sidebar's spinners at 30 keep
    // running: they must not stand still, whichever beat the shader left on.
    for (const leaveAfter of [100, 104, 108, 113, 117]) {
      const run = vi.fn();
      const off30 = onFrame(30, run);
      const off60 = onFrame(60, () => {});
      screen(leaveAfter);
      off60();
      run.mockClear();
      screen(500);
      expect(run.mock.calls.length, `left after ${leaveAfter} ms`).toBeGreaterThan(10);
      off30();
    }
  });

  it("keeps the ones at 30 moving when one at 60 draws a single frame and stops", () => {
    // A new composer's dictation dots ask for 60, find nothing to draw and stop on their first frame.
    const run = vi.fn();
    const off30 = onFrame(30, run);
    screen(200);
    const offDots: (() => void)[] = [];
    offDots.push(onFrame(60, () => offDots[0]()));
    screen(50);
    run.mockClear();
    screen(500);
    expect(run.mock.calls.length).toBeGreaterThan(10);
    off30();
  });

  it("stands still while the window is hidden and goes on when it shows again", () => {
    const run = vi.fn();
    const off = onFrame(30, run);
    screen(200);
    setHidden(true);
    run.mockClear();
    screen(1000);
    expect(run).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    setHidden(false);
    screen(500);
    expect(run.mock.calls.length).toBeGreaterThan(10);
    off();
  });

  it("drops one that fails and keeps the rest moving", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const run = vi.fn();
    const off = [onFrame(30, () => { throw new Error("no"); }), onFrame(30, run)];
    screen(500);
    expect(error).toHaveBeenCalledTimes(1);
    expect(run.mock.calls.length).toBeGreaterThan(10);
    off.forEach((o) => o());
    error.mockRestore();
  });
});
