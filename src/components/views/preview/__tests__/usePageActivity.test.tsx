// @vitest-environment jsdom
// What keeps the cloud computer awake from the built-in browser: the user, never the page.
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ ago: "", calls: [] as string[] }));
vi.mock("@/lib/ipc", () => ({
  invokeFirst: (cmd: string) => void state.calls.push(cmd),
  invoke: async (cmd: string) => {
    state.calls.push(cmd);
    return cmd === "preview_agent_run" ? state.ago : null;
  },
}));

import { usePageActivity } from "../usePageActivity";

const CLOUD = "cloud://home/nyxs/app";
const acted = () => state.calls.filter((c) => c === "remote_user_acted").length;
const asked = () => state.calls.filter((c) => c === "preview_agent_run").length;
const frame = document.createElement("iframe");
const ref = { current: frame };
let run = 0;

beforeEach(() => {
  vi.useFakeTimers();
  // The clock starts at 0 in each test: well past the last action of the test before, as
  // `noteUserAction` leaves a pause between two.
  vi.advanceTimersByTime(++run * 600_000);
  state.calls = [];
  document.body.append(frame);
});
afterEach(() => vi.useRealTimers());

describe("usePageActivity", () => {
  it("a website used in the last minute counts, one left alone doesn't", async () => {
    const { unmount } = renderHook(() => usePageActivity(CLOUD, "t1", true, "http://localhost:5173/", ref));
    state.ago = "";
    await vi.advanceTimersByTimeAsync(60_000);
    state.ago = "90000";
    await vi.advanceTimersByTimeAsync(60_000);
    expect([asked(), acted()]).toEqual([2, 0]);
    state.ago = "1500";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(acted()).toBe(1);
    unmount();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(asked()).toBe(3);
  });

  it("a local page says it itself, and another window can't", () => {
    const { unmount } = renderHook(() => usePageActivity(CLOUD, "t1", true, "", ref));
    const say = (source: Window | null) => window.dispatchEvent(new MessageEvent("message", { data: { source: "nyxs-agent-input" }, source }));
    say(window);
    expect(acted()).toBe(0);
    say(frame.contentWindow);
    expect(acted()).toBe(1);
    unmount();
  });

  it("asks nothing in any other project, nor of a tab out of sight", async () => {
    for (const [ws, active] of [["ssh://vps/home/me/app", true], ["C:\\code\\app", true], [null, true], [CLOUD, false]] as const) {
      const { unmount } = renderHook(() => usePageActivity(ws, "t1", active, "http://localhost:5173/", ref));
      await vi.advanceTimersByTimeAsync(120_000);
      unmount();
    }
    expect(state.calls).toEqual([]);
  });
});
