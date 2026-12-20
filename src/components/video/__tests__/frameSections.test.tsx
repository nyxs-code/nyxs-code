// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFrameEdit, setFrameEdit } from "@/lib/video/frameTarget";
import { editFrame } from "@/lib/video/frameEdits";
import type { ReframeAnalysis } from "@/lib/video/reframe";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions, useTimelineStore } from "@/lib/video/timelineStore";
import type { Clip, Timeline } from "@/lib/video/timelineSchema";
import { FrameEditBar } from "../FrameEditBar";
import { Inspector } from "../inspector/Inspector";
import { placeClips } from "../inspector/frameActions";

const { detect, cancel } = vi.hoisted(() => ({ detect: vi.fn(), cancel: vi.fn(async () => {}) }));
vi.mock("@/lib/video/reframeApi", () => ({ detectFaces: detect, cancelReframe: cancel }));
vi.mock("../useAssetThumbnail", () => ({ useAssetThumbnail: () => null }));

const video = (id: string, from: number): Clip => ({ id, type: "video", assetId: "a1", from, durationInFrames: 100, trimStart: 0 });
const doc = (): Timeline => ({
  version: 1,
  assets: [{ id: "a1", kind: "video", src: "media/a.mp4", name: "a.mp4", durationInFrames: 300, fps: 30, width: 1920, height: 1080 }],
  compositions: [{ id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 300, background: "#000000", tracks: [{ id: "t1", name: "Video", kind: "video", clips: [video("a", 0), video("b", 100)] }], markers: [] }],
});
const face = (x: number): ReframeAnalysis => ({ width: 1920, height: 1080, sampleFps: 4, fromMs: 0, toMs: 1000, frames: [{ ms: 0, faces: [{ x, y: 300, w: 200, h: 240, score: 0.9 }] }] });
const clip = (id: string) => getTimelineState().timeline!.compositions[0].tracks.flatMap((t) => t.clips).find((c) => c.id === id)!;

function Editor() {
  const ready = useTimelineStore((s) => !!s.timeline);
  return ready ? (
    <>
      <FrameEditBar />
      <Inspector workspace="ws" slug="slug" />
    </>
  ) : null;
}
const open = async () => {
  await openTimeline("ws", "slug");
  act(() => timelineActions.select(["a"]));
  render(<Editor />);
};
const part = (name: string) => screen.getByRole("button", { name });
const isOpen = (name: string) => part(name).getAttribute("aria-expanded");

const scrolled = vi.fn();
beforeEach(() => {
  Element.prototype.scrollIntoView = scrolled;
  scrolled.mockClear();
  setTimelineIo({ read: async () => JSON.stringify(doc()), write: async () => {}, watch: () => () => {} });
  detect.mockReset();
  detect.mockResolvedValue({ ...face(0), frames: [] });
});
afterEach(() => {
  cleanup();
  act(() => setFrameEdit(null));
  resetTimelineStoreForTests();
  setTimelineIo();
});

describe("the parts of a picture's framing", () => {
  it("are open one at a time", async () => {
    await open();
    expect([isOpen("Framing"), isOpen("Mask"), isOpen("Crop edges")]).toEqual(["true", "false", "false"]);
    fireEvent.click(part("Mask"));
    expect([isOpen("Framing"), isOpen("Mask"), isOpen("Crop edges")]).toEqual(["false", "true", "false"]);
    // What closed above it doesn't take it out of sight.
    expect(scrolled.mock.contexts.at(-1)).toBe(part("Mask").closest("section"));
    fireEvent.click(part("Mask"));
    expect(isOpen("Mask")).toBe("false");
    fireEvent.click(part("Framing"));
  });

  it("puts a mask on and adjusts it over the video until Escape, which keeps the selection", async () => {
    await open();
    fireEvent.click(part("Mask"));
    fireEvent.click(screen.getByRole("radio", { name: "Circle" }));
    expect(clip("a").mask).toEqual({ shape: "circle", x: 0.5, y: 0.5, width: 0.8 });
    fireEvent.click(part("Adjust on the video"));
    expect(getFrameEdit()).toEqual({ clipId: "a", target: "mask" });
    expect(screen.getByText("Adjusting the mask")).toBeTruthy();
    const below = vi.fn();
    window.addEventListener("keydown", below);
    fireEvent.keyDown(document.body, { key: "Escape" });
    window.removeEventListener("keydown", below);
    expect(below).not.toHaveBeenCalled();
    expect(getFrameEdit()).toBeNull();
    expect(getTimelineState().selection.clipIds).toEqual(["a"]);
    fireEvent.click(part("Framing"));
  });

  it("stops adjusting for good when another clip is chosen", async () => {
    await open();
    act(() => setFrameEdit({ clipId: "a", target: "crop" }));
    expect(screen.getByText("Cropping the edges")).toBeTruthy();
    act(() => timelineActions.select(["b"]));
    act(() => timelineActions.select(["a"]));
    expect(screen.queryByText("Cropping the edges")).toBeNull();
  });

  it("covers an area with its handles ready, and the list of effects leaves it out", async () => {
    await open();
    fireEvent.click(part("Cover another area"));
    expect(clip("a").effects).toMatchObject([{ kind: "cover", mode: "blur" }]);
    expect(getFrameEdit()).toEqual({ clipId: "a", target: { cover: 0 } });
    fireEvent.click(part("Effects"));
    expect(screen.getByText("No effects")).toBeTruthy();
    fireEvent.click(part("Remove"));
    expect(clip("a").effects).toBeUndefined();
    fireEvent.click(part("Effects"));
    fireEvent.click(part("Framing"));
  });
});

describe("placing with a click", () => {
  it("places at once, then around the face, in one undo step", async () => {
    await open();
    let found = (_: ReframeAnalysis) => {};
    detect.mockReturnValue(new Promise<ReframeAnalysis>((ok) => (found = ok)));
    let done: Promise<boolean> = Promise.resolve(false);
    act(() => void (done = placeClips("ws", "slug", ["a"], "circle")));
    expect(clip("a").mask).toMatchObject({ shape: "circle", x: 0.5, y: 0.5 });
    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => {
      found(face(400));
      await done;
    });
    expect(clip("a").mask?.x).toBeCloseTo(500 / 1920, 4);
    act(() => timelineActions.undo());
    expect(clip("a")).toEqual(video("a", 0));
  });

  it("what the user does meanwhile wins over the face", async () => {
    await open();
    let found = (_: ReframeAnalysis) => {};
    detect.mockReturnValue(new Promise<ReframeAnalysis>((ok) => (found = ok)));
    let done: Promise<boolean> = Promise.resolve(false);
    act(() => void (done = placeClips("ws", "slug", ["a"], "circle")));
    act(() => void timelineActions.updateClip("a", { name: "Me" }));
    const mine = clip("a");
    await act(async () => {
      found(face(400));
      await done;
    });
    expect(clip("a")).toBe(mine);
  });

  it("a detector that fails leaves the middle, without an error", async () => {
    await open();
    detect.mockRejectedValue(new Error("offline"));
    await act(async () => void (await placeClips("ws", "slug", ["a"], "left")));
    expect(clip("a").crop).toBeDefined();
  });

  it("two clips in a row go on two tracks, and one undo brings them back", async () => {
    await open();
    detect.mockResolvedValue(face(400));
    await act(async () => void (await placeClips("ws", "slug", ["a", "b"], "left")));
    const tracks = getTimelineState().timeline!.compositions[0].tracks;
    expect(tracks.map((t) => t.clips.map((c) => [c.id, c.from]))).toEqual([[["a", 0]], [["b", 0]]]);
    act(() => timelineActions.undo());
    expect(getTimelineState().timeline).toEqual(doc());
  });

  it("the panel and the agent's tool leave the same document", async () => {
    await open();
    const before = getTimelineState().timeline!;
    await act(async () => void (await placeClips("ws", "slug", ["a"], "top")));
    expect(clip("a")).toEqual(editFrame(before, "Main", { action: "layout", clip_id: "a", layout: "top" }).timeline.compositions[0].tracks[0].clips[0]);
  });
});
