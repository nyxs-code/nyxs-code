import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const other = vi.hoisted(() => ({ state: { running: false, working: false } as { running: boolean; working: boolean; runs?: number } }));
vi.mock("@/lib/otherApp", () => ({ OTHER_APP_CLOSED: { running: false, working: false }, otherAppState: async () => other.state }));

import { __workGuardForTests, answerGuard, clearToUpdate, endWaiting, guardUpdate, guardWork, setBusyCount, setJobCount } from "@/lib/workGuard";

const state = () => __workGuardForTests.get();

beforeEach(() => {
  other.state = { running: false, working: false };
  __workGuardForTests.reset();
});
afterEach(() => vi.useRealTimers());

describe("workGuard", () => {
  it("goes ahead at once when nothing is in progress", () => {
    const go = vi.fn();
    guardWork("quit", go);
    expect(go).toHaveBeenCalledOnce();
    expect(state().asking).toBeNull();
  });

  it("asks with turns in progress, and cancel leaves it", () => {
    setBusyCount(2);
    const go = vi.fn();
    guardWork("quit", go);
    expect(state().asking).toBe("quit");
    answerGuard("cancel");
    expect(go).not.toHaveBeenCalled();
    setBusyCount(0);
    expect(go).not.toHaveBeenCalled();
  });

  it("goes ahead now when asked to", () => {
    setBusyCount(1);
    const go = vi.fn();
    guardWork("update", go);
    answerGuard("now");
    expect(go).toHaveBeenCalledOnce();
  });

  it("waits for the last turn to end, then goes ahead once", () => {
    setBusyCount(2);
    const go = vi.fn();
    guardWork("update", go);
    answerGuard("wait");
    expect(state().waiting).toBe("update");
    setBusyCount(1);
    expect(go).not.toHaveBeenCalled();
    setBusyCount(0);
    expect(go).toHaveBeenCalledOnce();
    expect(state().waiting).toBeNull();
    setBusyCount(1);
    setBusyCount(0);
    expect(go).toHaveBeenCalledOnce();
  });

  it("asks before an update cuts a run without a window, and waits for it to end", async () => {
    vi.useFakeTimers();
    other.state = { running: false, working: false, runs: 1 };
    const go = vi.fn();
    await guardUpdate(go);
    expect(state().asking).toBe("update");
    answerGuard("wait");
    await vi.advanceTimersByTimeAsync(3000);
    expect(go).not.toHaveBeenCalled();
    other.state = { running: false, working: false, runs: 0 };
    await vi.advanceTimersByTimeAsync(3000);
    expect(go).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("waits again, without asking, for what starts while an update chosen for when it's free downloads", async () => {
    setBusyCount(1);
    await guardUpdate(() => {});
    answerGuard("wait");
    setBusyCount(0);
    setBusyCount(1);
    const clear = clearToUpdate();
    await vi.waitFor(() => expect(state().waiting).toBe("update"));
    expect(state().asking).toBeNull();
    setBusyCount(0);
    expect(await clear).toBe(true);

    // Pressed again another day: it asks.
    await guardUpdate(() => {});
    setBusyCount(1);
    const later = clearToUpdate();
    await vi.waitFor(() => expect(state().asking).toBe("update"));
    answerGuard("cancel");
    expect(await later).toBe(false);
  });

  it("stops waiting, or goes ahead without waiting more", () => {
    setBusyCount(1);
    const go = vi.fn();
    guardWork("quit", go);
    answerGuard("wait");
    endWaiting(false);
    setBusyCount(0);
    expect(go).not.toHaveBeenCalled();
    setBusyCount(1);
    guardWork("quit", go);
    answerGuard("wait");
    endWaiting(true);
    expect(go).toHaveBeenCalledOnce();
  });
});

describe("exports and recordings", () => {
  it("count as work, beside the turns", () => {
    setJobCount(1);
    const go = vi.fn();
    guardWork("quit", go);
    answerGuard("wait");
    setBusyCount(1);
    setJobCount(0);
    expect(go).not.toHaveBeenCalled();
    setBusyCount(0);
    expect(go).toHaveBeenCalledOnce();
  });

  it("that end with the question on screen don't leave it waiting for ever", () => {
    setJobCount(1);
    const go = vi.fn();
    guardWork("quit", go);
    setJobCount(0);
    answerGuard("wait");
    expect(go).toHaveBeenCalledOnce();
  });
});

describe("an update with the other app", () => {
  it("goes ahead at once when it's closed", async () => {
    const go = vi.fn();
    await guardUpdate(go);
    expect(go).toHaveBeenCalledWith(false);
  });

  it("asks when it's open, though nothing works in either", async () => {
    other.state = { running: true, working: false };
    const go = vi.fn();
    await guardUpdate(go);
    expect(go).not.toHaveBeenCalled();
    expect(state().asking).toBe("update");
    answerGuard("now");
    expect(go).toHaveBeenCalledWith(false);
  });

  it("knows the user agreed to cut its work", async () => {
    other.state = { running: true, working: true };
    const go = vi.fn();
    await guardUpdate(go);
    answerGuard("now");
    expect(go).toHaveBeenCalledWith(true);
  });

  it("waits until it stops working, looking at it every few seconds", async () => {
    vi.useFakeTimers();
    other.state = { running: true, working: true };
    const go = vi.fn();
    await guardUpdate(go);
    answerGuard("wait");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(go).not.toHaveBeenCalled();
    other.state = { running: true, working: false };
    await vi.advanceTimersByTimeAsync(4_000);
    expect(go).toHaveBeenCalledOnce();
    expect(go).toHaveBeenCalledWith(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("doesn't stop this app from closing", async () => {
    other.state = { running: true, working: true };
    await guardUpdate(() => {});
    answerGuard("cancel");
    const go = vi.fn();
    guardWork("quit", go);
    expect(go).toHaveBeenCalledOnce();
  });

  it("is asked again right before installing only when something works", async () => {
    other.state = { running: true, working: false };
    expect(await clearToUpdate()).toBe(true);
    other.state = { running: true, working: true };
    const clear = clearToUpdate();
    await vi.waitFor(() => expect(state().asking).toBe("update"));
    answerGuard("cancel");
    expect(await clear).toBe(false);
  });
});
