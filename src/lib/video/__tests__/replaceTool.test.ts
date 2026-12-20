import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Asset, Timeline, VideoClip } from "../timelineSchema";

let saved = "";
const importMedia = vi.fn<(ws: string, slug: string, paths: string[]) => Promise<Asset[]>>();
const improveSounds = vi.fn();
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("../videoApi")>()),
  listProjects: async () => [{ slug: "p", kind: "nyxs", path: "ws/videos/p", name: "P", compositions: [], updatedAt: 0, installed: true }],
  readTimeline: async () => saved,
  writeTimeline: async (_ws: string, _slug: string, json: string) => void (saved = json),
  importMedia: (ws: string, slug: string, paths: string[]) => importMedia(ws, slug, paths),
}));
vi.mock("@/lib/video/tools/jobs", () => ({ ensureRuntime: async () => {} }));
vi.mock("@/lib/video/clipSound", async (original) => ({ ...(await original<typeof import("../clipSound")>()), improveSounds }));
const { REPLACE_TOOLS } = await import("../tools/replace");
const { resetVideoControlForTests, setVideoChatContext, targetFor } = await import("../videoControl");

const video = (id: string, frames: number): Asset => ({ id, kind: "video", src: `media/${id}.mp4`, name: id, durationInFrames: frames, fps: 30 });
const doc: Timeline = {
  version: 1,
  assets: [video("old", 900), video("new", 600)],
  compositions: [
    {
      id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 300, background: "#000", markers: [],
      tracks: [{ id: "t", name: "Video", kind: "video", clips: [{ id: "a", type: "video", assetId: "old", from: 0, durationInFrames: 300, trimStart: 0, sound: { gainDb: -4 } }] }],
    },
  ],
};
// A chat in the background: its edits go straight to the file.
const ctx = { chat: "c1", workspace: "ws" };
const run = (input: Record<string, unknown>) => REPLACE_TOOLS[0].run(input, ctx);
const clip = () => (JSON.parse(saved) as Timeline).compositions[0].tracks[0].clips[0] as VideoClip;

beforeEach(() => {
  saved = JSON.stringify(doc);
  setVideoChatContext({ active: () => "another", workspaceOf: () => "ws" });
  improveSounds.mockResolvedValue([{ clipId: "a", assetId: "new", sound: { gainDb: 7 }, quiet: false, files: {} }]);
});
afterEach(() => {
  resetVideoControlForTests();
  vi.clearAllMocks();
});

it("replaces and measures the new file in one undo step", async () => {
  const r = await run({ clip_ids: ["a"], asset_id: "new" });
  expect(clip()).toMatchObject({ assetId: "new", sound: { gainDb: 7 } });
  expect(r.text).toContain("Measured again");
  const t = await targetFor(ctx);
  expect(await t.undo()).toBe(true);
  expect(clip()).toMatchObject({ assetId: "old", sound: { gainDb: -4 } });
  expect(t.canUndo()).toBe(false);
});

it("still replaces when the volume can't be measured, and says it", async () => {
  improveSounds.mockRejectedValue(new Error("no sound in it"));
  const r = await run({ clip_ids: ["a"], asset_id: "new" });
  expect(clip()).toMatchObject({ assetId: "new" });
  expect(clip().sound).toBeUndefined();
  expect(r.text).toContain("no sound in it");
});

it("copies no file for a clip that can't take it", async () => {
  await expect(run({ clip_ids: ["nope"], path: "C:/a.mp4" })).rejects.toThrow('No clip "nope"');
  await expect(run({ clip_ids: ["a"], path: "C:/a.mp3" })).rejects.toThrow("takes a video or an image");
  expect(importMedia).not.toHaveBeenCalled();
  importMedia.mockResolvedValue([video("fresh", 600)]);
  await run({ clip_ids: ["a"], path: "C:/a.mp4" });
  expect(clip()).toMatchObject({ assetId: "fresh" });
});
