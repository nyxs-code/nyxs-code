import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PER_MINUTE, requestTurn, resetTurnsForTests } from "@/lib/video/transcribeTurn";

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  resetTurnsForTests();
});
afterEach(() => void vi.useRealTimers());

it("lets a few go at once and never more than its share in any minute", async () => {
  const at: number[] = [];
  for (let i = 0; i < PER_MINUTE * 2 + 5; i++) void requestTurn().then(() => at.push(Date.now()));
  await vi.advanceTimersByTimeAsync(0);
  expect(at).toHaveLength(PER_MINUTE);
  await vi.advanceTimersByTimeAsync(130_000);
  expect(at).toHaveLength(PER_MINUTE * 2 + 5);
  at.forEach((t, i) => expect(at.filter((x, j) => j >= i && x - t < 60_000).length).toBeLessThanOrEqual(PER_MINUTE));
});

it("stops waiting when it's told", async () => {
  for (let i = 0; i < PER_MINUTE; i++) void requestTurn();
  const stop = new AbortController();
  const waiting = expect(requestTurn(stop.signal)).rejects.toMatchObject({ name: "AbortError" });
  stop.abort();
  await waiting;
});
