// @vitest-environment jsdom
import { File as NodeFile } from "node:buffer";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyTimeline } from "../timelineSchema";
import { openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "../timelineStore";
import type { LightCopy } from "../videoApi";

const backend = vi.hoisted(() => ({ ask: vi.fn(), tell: (_: unknown) => {}, calls: [] as { bytes: number; headers: Record<string, string> }[] }));
vi.mock("../videoApi", async (original) => ({
  ...(await original<typeof import("../videoApi")>()),
  lightCopies: backend.ask,
  onLightCopy: async (cb: (c: unknown) => void) => {
    backend.tell = cb;
    return () => {};
  },
}));
vi.mock("@/lib/ipc", async (original) => ({
  ...(await original<typeof import("@/lib/ipc")>()),
  invoke: async (_cmd: string, bytes: Uint8Array, o: { headers: Record<string, string> }) => {
    backend.calls.push({ bytes: bytes.length, headers: o.headers });
    return "C:/cache/é.mp4";
  },
}));

const { lightCopyChanged, onLightCopySettled, resetLightCopiesForTests, setLightCopiesEnabled, useLightCopies } = await import("../lightCopies");
const { stageFile } = await import("../videoApi");

const copy = (assetId: string, state: LightCopy["state"], url?: string): LightCopy => ({ workspace: "ws", slug: "p", assetId, state, progress: 0, url });

beforeEach(async () => {
  localStorage.clear();
  resetLightCopiesForTests();
  backend.ask.mockReset().mockResolvedValue([copy("a", "ready", "/light/a.mp4"), copy("b", "waiting")]);
  const doc = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 90 });
  for (const [id, src] of [["a", "media/a.mp4"], ["b", "media/b.mov"], ["web", "https://x.test/v.mp4"]]) doc.assets.push({ id, kind: "video", src, name: id });
  setTimelineIo({ read: async () => JSON.stringify(doc), write: async () => {}, watch: () => () => {} });
  await openTimeline("ws", "p");
});
afterEach(() => {
  cleanup();
  resetTimelineStoreForTests();
  setTimelineIo();
});

const mount = async () => {
  const r = renderHook(() => useLightCopies("ws", "p", "http://127.0.0.1:5000/"));
  await act(async () => {});
  return r;
};

describe("the light copies of the open project", () => {
  it("gives the player the ones ready, and the rest as they arrive", async () => {
    const { result } = await mount();
    // A video on the web has no file to copy.
    expect(backend.ask).toHaveBeenCalledExactlyOnceWith("ws", "p", ["a", "b"]);
    expect(result.current).toEqual({ a: "http://127.0.0.1:5000/light/a.mp4" });
    act(() => backend.tell(copy("b", "ready", "/light/b.mp4")));
    expect(result.current).toEqual({ a: "http://127.0.0.1:5000/light/a.mp4", b: "http://127.0.0.1:5000/light/b.mp4" });
  });

  it("doesn't ask again for an edit that adds no footage", async () => {
    const { result } = await mount();
    const before = result.current;
    act(() => void timelineActions.updateComposition({ background: "#111111" }));
    expect(backend.ask).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(before);
  });

  it("goes back to the originals when the user turns them off", async () => {
    const { result } = await mount();
    act(() => setLightCopiesEnabled(false));
    expect(result.current).toEqual({});
    act(() => setLightCopiesEnabled(true));
    expect(result.current).toHaveProperty("a");
  });

  it("says when a file's pictures can be taken exactly", () => {
    const seen: string[] = [];
    const off = onLightCopySettled((_w, _s, id) => seen.push(id));
    lightCopyChanged(copy("a", "making"));
    lightCopyChanged(copy("a", "ready", "/light/a.mp4"));
    lightCopyChanged(copy("b", "notNeeded"));
    off();
    expect(seen).toEqual(["a", "b"]);
  });
});

describe("a dropped file", () => {
  it("goes to the backend in pieces, never whole in memory", async () => {
    const mb = 1024 * 1024;
    // Node's: jsdom's files can't be read as bytes.
    const file = new NodeFile([new Uint8Array(20 * mb)], "é.mp4") as unknown as File;
    expect(await stageFile("ws", file)).toBe("C:/cache/é.mp4");
    expect(backend.calls.map((c) => c.bytes / mb)).toEqual([8, 8, 4]);
    expect(backend.calls.map((c) => c.headers["x-append"])).toEqual([undefined, encodeURIComponent("C:/cache/é.mp4"), encodeURIComponent("C:/cache/é.mp4")]);
  });
});
