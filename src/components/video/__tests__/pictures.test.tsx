// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ asks: [] as { times: number[]; exact: boolean; answer: (made: unknown) => void; fail: () => void }[] }));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), convertFileSrc: (p: string) => `asset:${p}` }));
vi.mock("@/lib/ipc", () => ({
  invoke: (cmd: string, args: { times: number[]; exact: boolean }) => {
    expect(cmd).toBe("video_pictures");
    return new Promise((answer, reject) => h.asks.push({ ...args, answer, fail: () => reject(new Error("no")) }));
  },
}));

import { lightCopyChanged, resetLightCopiesForTests } from "@/lib/video/lightCopies";
import { resetPicturesForTests, usePictures } from "../timeline/pictures";

const project = { workspace: "ws", slug: "p" };
const plan = (times: number[], over: object = {}) => ({ tiles: times.map((ms, i) => ({ x: i * 100, ms })), from: 0, to: 60_000, span: 1000, ...over });
const show = (times: number[]) => renderHook(({ p }) => usePictures(project, "a", p), { initialProps: { p: plan(times) } });
const answer = (i: number, rough = false) => act(async () => h.asks[i].answer(h.asks[i].times.map((ms) => ({ path: `${ms}${rough ? "-near" : ""}`, rough }))));

beforeEach(() => {
  h.asks.length = 0;
  resetPicturesForTests();
  resetLightCopiesForTests();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the pictures of the footage", () => {
  it("come a few at a time, one request at once, and each is asked for once", async () => {
    const view = show([0, 1000, 2000, 3000, 4000, 5000]);
    expect(h.asks.map((a) => a.times)).toEqual([[0, 1000, 2000, 3000]]);
    await answer(0);
    expect(view.result.current).toEqual(["asset:0", "asset:1000", "asset:2000", "asset:3000", "", ""]);
    expect(h.asks[1].times).toEqual([4000, 5000]);
    await answer(1);
    show([1000, 5000]);
    expect(h.asks).toHaveLength(2);
  });

  it("aren't made for what scrolled away before its turn", async () => {
    const view = show([0, 1000, 2000, 3000, 4000, 5000]);
    view.rerender({ p: plan([40_000, 41_000]) });
    await answer(0);
    expect(h.asks[1].times).toEqual([40_000, 41_000]);
    await answer(1);
    expect(h.asks).toHaveLength(2);
  });

  it("have the nearest one meanwhile, never from outside the clip or a tile away", async () => {
    const view = show([4000]);
    await answer(0);
    view.rerender({ p: plan([4500], { span: 1000 }) });
    expect(view.result.current).toEqual(["asset:4000"]);
    view.rerender({ p: plan([4500], { span: 1000, from: 4200 }) });
    expect(view.result.current).toEqual([]);
    view.rerender({ p: plan([4500], { span: 250 }) });
    expect(view.result.current).toEqual([]);
  });

  it("are taken again, exact, once the light copy of heavy footage is there", async () => {
    const view = show([1000, 2000]);
    await answer(0, true);
    expect(view.result.current).toEqual(["asset:1000-near", "asset:2000-near"]);
    expect(h.asks).toHaveLength(1);
    await act(async () => lightCopyChanged({ workspace: "ws", slug: "p", assetId: "a", state: "ready", progress: 1 } as never));
    expect(h.asks[1].times).toEqual([1000, 2000]);
    // The keyframes stay on screen until the exact ones arrive.
    expect(view.result.current).toEqual(["asset:1000-near", "asset:2000-near"]);
    await answer(1);
    expect(view.result.current).toEqual(["asset:1000", "asset:2000"]);
  });

  it("don't ask without end for one that can't be made, and try again later", async () => {
    vi.useFakeTimers();
    const view = show([1000]);
    await act(async () => h.asks[0].fail());
    expect(view.result.current).toEqual([]);
    expect(h.asks).toHaveLength(1);
    view.unmount();
    vi.advanceTimersByTime(60_000);
    show([1000]);
    expect(h.asks).toHaveLength(2);
  });
});
