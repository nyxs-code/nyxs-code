// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, Timeline } from "../timelineSchema";

const state = vi.hoisted(() => ({ timeline: null as Timeline | null, asked: [] as string[] }));
vi.mock("../timelineStore", () => ({ useTimeline: () => state.timeline }));
vi.mock("../videoApi", () => ({
  cancelTool: async () => undefined,
  onToolProgress: async () => () => undefined,
  soundLevel: async (_w: string, _s: string, id: string) => {
    state.asked.push(id);
    if (id === "broken") throw new Error("The sound couldn't be read.");
    return { rate: 50, data: btoa(id) };
  },
}));
const { levelAssets, resetSoundLevelsForTests, useGivenLevels, useSoundLevels } = await import("../soundLevels");

const doc = (assetId: string, sync?: "music"): Timeline => ({
  version: 1,
  assets: [],
  compositions: [
    {
      id: "Main", name: "", width: 100, height: 100, fps: 30, durationInFrames: 90, background: "#000", markers: [],
      tracks: [
        { id: "t", name: "", kind: "overlay", clips: [{ id: "s", type: "shape", shape: "rect", fill: "#fff", width: 1, height: 1, from: 0, durationInFrames: 90, motion: { loop: { kind: "pulse", sync } } } as Clip] },
        { id: "a", name: "", kind: "audio", clips: [{ id: "music-1", type: "audio", assetId, from: 0, durationInFrames: 90, trimStart: 0 }] },
      ],
    },
  ],
});

beforeEach(() => {
  resetSoundLevelsForTests();
  state.asked = [];
});
afterEach(cleanup);

describe("the levels of the open project", () => {
  it("are asked for only when a clip goes with the music, and once", async () => {
    state.timeline = doc("song");
    const { result, rerender } = renderHook(() => ({ own: useSoundLevels("w", "s"), given: useGivenLevels() }));
    expect(levelAssets(state.timeline)).toEqual([]);
    expect(state.asked).toEqual([]);
    state.timeline = doc("song", "music");
    rerender();
    await waitFor(() => expect(result.current.own).toEqual({ song: { rate: 50, data: btoa("song") } }));
    // The curtain's player gets the same.
    expect(result.current.given).toBe(result.current.own);
    const first = result.current.own.song;
    state.timeline = doc("song", "music");
    rerender();
    expect(result.current.own.song).toBe(first);
    expect(state.asked).toEqual(["song"]);
  });

  it("one that can't be had isn't asked for again and again", async () => {
    state.timeline = doc("broken", "music");
    const { result, rerender } = renderHook(() => useSoundLevels("w", "s"));
    await waitFor(() => expect(state.asked).toEqual(["broken"]));
    await act(async () => undefined);
    state.timeline = doc("broken", "music");
    rerender();
    expect(result.current).toEqual({});
    expect(state.asked).toEqual(["broken"]);
  });
});
