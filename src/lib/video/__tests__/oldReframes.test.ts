import { afterEach, expect, it, vi } from "vitest";
import { cropAt } from "../reframe";
import { flushSave, getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, undo } from "../timelineStore";
import type { Timeline, VideoClip } from "../timelineSchema";

/** A vertical video as the reframe left it up to v0.9.19, with the frame empty for a face at the right. */
const old = (): Timeline => {
  const at = cropAt(1080, 1920, 1920, 1080, 1800, 540, 110);
  const along = (value: number) => ({ keyframes: [0, 12, 24, 36, 48, 59].map((frame) => ({ frame, value })) });
  return {
    version: 1,
    assets: [{ id: "f", kind: "video", src: "media/f.mp4", name: "f", durationInFrames: 300, fps: 30, width: 1920, height: 1080 }],
    compositions: [
      {
        id: "Main", name: "Main", width: 1080, height: 1920, fps: 30, durationInFrames: 60, background: "#000000", markers: [],
        tracks: [{ id: "v", name: "v", kind: "video", clips: [{ id: "a", type: "video", assetId: "f", from: 0, durationInFrames: 60, trimStart: 0, fit: "cover", transform: { x: along(at.x), y: along(at.y), scale: 1.1, rotation: 0, anchor: "center" } }] }],
      },
    ],
  };
};
const clipOf = (tl: Timeline | null) => tl!.compositions[0].tracks[0].clips[0] as VideoClip;

afterEach(() => {
  resetTimelineStoreForTests();
  setTimelineIo();
});

it("opens right, is saved so, and can be undone", async () => {
  const write = vi.fn(async (_workspace: string, _slug: string, _json: string) => {});
  setTimelineIo({ read: async () => JSON.stringify(old()), write, watch: () => () => {} });
  await openTimeline("ws", "slug");
  const clip = clipOf(getTimelineState().timeline);
  expect(clip.focus?.zoom).toBe(1.1);
  expect(clip.transform).toBeUndefined();
  await flushSave();
  expect(clipOf(JSON.parse(write.mock.lastCall![2])).focus).toEqual(clip.focus);
  undo();
  expect(clipOf(getTimelineState().timeline).transform).toEqual(clipOf(old()).transform);
});

it("leaves every other document as it is on the disk", async () => {
  const write = vi.fn(async (_workspace: string, _slug: string, _json: string) => {});
  const plain = old();
  delete clipOf(plain).transform;
  setTimelineIo({ read: async () => JSON.stringify(plain), write, watch: () => () => {} });
  await openTimeline("ws", "slug");
  await flushSave();
  expect(write).not.toHaveBeenCalled();
});
