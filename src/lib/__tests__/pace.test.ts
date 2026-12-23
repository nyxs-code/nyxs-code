// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onFrame } from "../frameClock";
import { currentPace, noteBeat, resetPace } from "../pace";
import { createStreamBuffer } from "../streamBuffer";

beforeEach(resetPace);
afterEach(() => {
  resetPace();
  vi.useRealTimers();
});

let now = 0;
/** `seconds` of a clock's beats, each one `late` ms late. */
function beats(late: number, seconds: number) {
  for (const end = now + seconds * 1000; now < end; now += 33) noteBeat(late, now);
}

describe("the page's pace", () => {
  it("slows down while the page doesn't keep up and goes back once it does", () => {
    beats(1, 30);
    expect(currentPace()).toBe(1);
    beats(60, 2.5);
    expect(currentPace()).toBe(2);
    beats(60, 10);
    expect(currentPace()).toBe(4);
    beats(1, 5);
    expect(currentPace()).toBe(4);
    beats(1, 30);
    expect(currentPace()).toBe(1);
  });

  it("isn't changed by one hiccup", () => {
    beats(1, 10);
    noteBeat(400, now);
    beats(1, 10);
    expect(currentPace()).toBe(1);
  });

  it("waits longer each time going faster was too soon", () => {
    beats(60, 2.5);
    expect(currentPace()).toBe(2);
    let changes = 0;
    let last = currentPace() as number;
    // Fits at half the pace, and not at the whole one.
    for (const end = now + 300_000; now < end; now += 33) {
      noteBeat(currentPace() === 1 ? 60 : 1, now);
      if (currentPace() !== last) changes++;
      last = currentPace();
    }
    // Every ten seconds, it would be some fifty.
    expect(changes).toBeLessThan(14);
  });

  it("is the clock's and the reply's", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    const count = () => {
      const run = vi.fn();
      const off = onFrame(30, run);
      const texts: string[] = [];
      const buffer = createStreamBuffer({ content: (d) => texts.push(d), reasoning: () => {} });
      for (let i = 0; i < 100; i++) {
        buffer.content("x");
        vi.advanceTimersByTime(20);
      }
      off();
      return [run.mock.calls.length, texts.length];
    };
    const [frames, updates] = count();
    now = performance.now();
    beats(60, 5);
    resetClock();
    const [slowFrames, slowUpdates] = count();
    expect(slowFrames).toBeLessThan(frames * 0.6);
    expect(slowUpdates).toBeLessThan(updates * 0.6);
    expect(slowUpdates).toBeGreaterThan(3);
  });
});

/** The beats above ran ahead of the fake clock. */
function resetClock() {
  vi.setSystemTime(Date.now() + 5_000);
  vi.advanceTimersByTime(5_000);
}
