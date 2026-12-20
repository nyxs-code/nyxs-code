import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ render: vi.fn(), prepareSounds: vi.fn(), readTimeline: vi.fn(), cancelTool: vi.fn(async () => {}) }));
vi.mock("@/lib/video/videoApi", async (real) => ({ ...(await real<object>()), ...api, onToolProgress: async () => () => {}, onRenderProgress: async () => () => {} }));

import { cancelRender, getRenderJobs, startRender } from "@/components/video/render/renderJobs";
import { resetSoundsForTests } from "@/lib/video/soundSources";
import { emptyTimeline } from "@/lib/video/timelineSchema";

const start = (muted?: boolean) => startRender("/w", "p", "P · MP4", { compositionId: "Main", codec: "h264", outputName: "p", ...(muted ? { muted } : {}) });

beforeEach(() => {
  vi.clearAllMocks();
  resetSoundsForTests();
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 90 });
  tl.compositions[0].tracks = [{ id: "a", name: "A", kind: "audio", clips: [{ id: "c", type: "audio", assetId: "v", from: 0, durationInFrames: 90, trimStart: 0, pan: -1 }] }];
  api.readTimeline.mockResolvedValue(JSON.stringify(tl));
  api.render.mockResolvedValue("r1");
});

describe("a render with a clip that has its own sound", () => {
  it("waits for it, and says what it's doing", async () => {
    let ready: (v: object) => void = () => {};
    api.prepareSounds.mockImplementation(() => new Promise((r) => { ready = r; }));
    const id = start();
    await vi.waitFor(() => expect(api.prepareSounds).toHaveBeenCalled());
    expect(api.render).not.toHaveBeenCalled();
    ready({});
    expect(await id).toBe("r1");
    expect(api.render).toHaveBeenCalledTimes(1);
  });

  it("doesn't go out without it: it fails and says why", async () => {
    api.prepareSounds.mockRejectedValue(new Error("the file is gone"));
    await expect(start()).rejects.toThrow("the file is gone");
    expect(api.render).not.toHaveBeenCalled();
    expect(getRenderJobs()[0]).toMatchObject({ stage: "error", error: "the file is gone" });
  });

  it("can be cancelled while it waits", async () => {
    let stop: (e: Error) => void = () => {};
    api.prepareSounds.mockImplementation(() => new Promise((_, r) => { stop = r; }));
    const id = start();
    await vi.waitFor(() => expect(api.prepareSounds).toHaveBeenCalled());
    await cancelRender(getRenderJobs()[0].id);
    expect(api.cancelTool).toHaveBeenCalledTimes(1);
    stop(new Error("Cancelled."));
    expect(await id).toMatch(/^local-/);
    expect(getRenderJobs()[0].stage).toBe("cancelled");
    expect(api.render).not.toHaveBeenCalled();
  });

  it("doesn't prepare a sound nobody will hear", async () => {
    await start(true);
    expect(api.prepareSounds).not.toHaveBeenCalled();
    expect(api.render).toHaveBeenCalledTimes(1);
  });
});
