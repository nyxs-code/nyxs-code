import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sleep } from "../sleep";

/** How many listeners a signal has now. */
function counted(signal: AbortSignal): () => number {
  let n = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((...a: Parameters<typeof add>) => (n++, add(...a))) as typeof signal.addEventListener;
  signal.removeEventListener = ((...a: Parameters<typeof remove>) => (n--, remove(...a))) as typeof signal.removeEventListener;
  return () => n;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("sleep", () => {
  it("leaves nothing on the signal once the time is up", async () => {
    const { signal } = new AbortController();
    const listeners = counted(signal);
    for (let i = 0; i < 50; i++) {
      const done = sleep(1000, signal);
      expect(listeners()).toBe(1);
      await vi.advanceTimersByTimeAsync(1000);
      await done;
    }
    expect(listeners()).toBe(0);
  });

  it("ends as soon as the signal aborts, or at once when it already had", async () => {
    const stop = new AbortController();
    const done = vi.fn();
    void sleep(60_000, stop.signal).then(done);
    await vi.advanceTimersByTimeAsync(10);
    expect(done).not.toHaveBeenCalled();
    stop.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalled();
    await sleep(60_000, stop.signal);
    expect(vi.getTimerCount()).toBe(0);
  });
});
