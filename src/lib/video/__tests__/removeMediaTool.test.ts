import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Asset, Timeline } from "../timelineSchema";

let saved = "";
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("../videoApi")>()),
  listProjects: async () => [{ slug: "p", kind: "nyxs", path: "ws/videos/p", name: "P", compositions: [], updatedAt: 0, installed: true }],
  readTimeline: async () => saved,
  writeTimeline: async (_ws: string, _slug: string, json: string) => void (saved = json),
}));
vi.mock("@/lib/video/tools/jobs", () => ({ ensureRuntime: async () => {} }));
const { SCENE_TOOLS } = await import("../tools/scenes");
const { resetVideoControlForTests, setVideoChatContext, targetFor } = await import("../videoControl");

const asset = (id: string, kind: Asset["kind"]): Asset => ({ id, kind, src: `media/${id}`, name: id, durationInFrames: 600, fps: 30 });
const doc: Timeline = {
  version: 1,
  assets: [asset("pantalla", "video"), asset("voz", "audio"), asset("voz2", "audio")],
  compositions: [
    {
      id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 300, background: "#000", markers: [],
      tracks: [
        { id: "v", name: "Video", kind: "video", clips: [{ id: "a", type: "video", assetId: "pantalla", from: 0, durationInFrames: 90, trimStart: 0 }, { id: "b", type: "video", assetId: "pantalla", from: 100, durationInFrames: 90, trimStart: 0 }] },
        { id: "m", name: "Voice", kind: "audio", clips: [{ id: "c", type: "audio", assetId: "voz", from: 0, durationInFrames: 60, trimStart: 0 }] },
      ],
    },
  ],
};
// A chat in the background: its edits go straight to the file.
const ctx = { chat: "c1", workspace: "ws" };
const tool = SCENE_TOOLS.find((t) => t.name === "remove_media")!;
const run = (input: Record<string, unknown>) => tool.run(input, ctx);
const read = () => JSON.parse(saved) as Timeline;
const clipIds = () => read().compositions[0].tracks.flatMap((t) => t.clips.map((c) => c.id));

beforeEach(() => {
  saved = JSON.stringify(doc);
  setVideoChatContext({ active: () => "another", workspaceOf: () => "ws" });
});
afterEach(() => {
  resetVideoControlForTests();
  vi.clearAllMocks();
});

it("removes the media with its clips, says how many, and undoes in one step", async () => {
  const r = await run({ asset_ids: ["pantalla", "voz2"] });
  expect(read().assets.map((a) => a.id)).toEqual(["voz"]);
  expect(clipIds()).toEqual(["c"]);
  expect(r.text).toContain("2 clips");
  expect(r.text).toContain("a, b");
  const t = await targetFor(ctx);
  expect(await t.undo()).toBe(true);
  expect(read().assets.map((a) => a.id)).toEqual(["pantalla", "voz", "voz2"]);
  expect(clipIds()).toEqual(["a", "b", "c"]);
  expect(t.canUndo()).toBe(false);
});

it("says when no clip used it", async () => {
  const r = await run({ asset_ids: ["voz2"] });
  expect(r.text).toContain("no clips");
  expect(clipIds()).toEqual(["a", "b", "c"]);
});

it("refuses an unknown id and changes nothing", async () => {
  await expect(run({ asset_ids: ["voz", "nope"] })).rejects.toThrow('No asset "nope"');
  await expect(run({ asset_ids: [] })).rejects.toThrow("asset_ids");
  expect(read().assets).toHaveLength(3);
});
