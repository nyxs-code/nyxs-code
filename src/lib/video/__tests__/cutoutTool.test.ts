import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Timeline, VideoClip } from "../timelineSchema";

let saved = "";
const api = vi.hoisted(() => ({ prepare: vi.fn(), attempt: vi.fn(), downloadMb: 0, sources: {} as Record<string, object> }));
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("../videoApi")>()),
  listProjects: async () => [{ slug: "p", kind: "nyxs", path: "ws/videos/p", name: "P", compositions: [], updatedAt: 0, installed: true }],
  readTimeline: async () => saved,
  writeTimeline: async (_ws: string, _slug: string, json: string) => void (saved = json),
  cutouts: async () => ({ sources: api.sources, downloadMb: api.downloadMb }),
  cutoutPrepare: api.prepare,
  cutoutTry: api.attempt,
  onToolProgress: async () => () => {},
}));
vi.mock("@/lib/video/tools/jobs", () => ({ ensureRuntime: async () => {} }));
vi.mock("@/lib/ipc", async (original) => ({ ...(await original<typeof import("@/lib/ipc")>()), invoke: async (cmd: string) => {
  if (cmd !== "agent_read_image") throw new Error(cmd);
  return { base64: "AAAA", mediaType: "image/png" };
} }));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<typeof import("@tauri-apps/api/core")>()), convertFileSrc: (p: string) => p }));
const { CUTOUT_TOOLS } = await import("../tools/cutout");
const { resetCutoutsForTests } = await import("../cutoutJobs");
const { resetVideoControlForTests, setVideoChatContext, targetFor } = await import("../videoControl");

const doc: Timeline = {
  version: 1,
  assets: [{ id: "f", kind: "video", src: "media/f.mp4", name: "f", durationInFrames: 900, fps: 30 }],
  compositions: [{ id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 120, background: "#000", markers: [], tracks: [{ id: "t", name: "Video", kind: "video", clips: [{ id: "a", type: "video", assetId: "f", from: 0, durationInFrames: 120, trimStart: 0 }] }] }],
};
const source = { path: "p", url: "/cutout/f/people.mp4", spans: [[0, 4]], width: 1280, height: 720 };
const ctx = { chat: "c1", workspace: "ws" };
const run = (input: Record<string, unknown>) => CUTOUT_TOOLS[0].run(input, ctx);
const clip = () => (JSON.parse(saved) as Timeline).compositions[0].tracks[0].clips[0] as VideoClip;

beforeEach(() => {
  saved = JSON.stringify(doc);
  api.downloadMb = 0;
  api.sources = {};
  api.prepare.mockImplementation(async () => (api.sources = { f: source }).f);
  setVideoChatContext({ active: () => "another", workspaceOf: () => "ws" });
});
afterEach(() => {
  resetVideoControlForTests();
  resetCutoutsForTests();
  vi.clearAllMocks();
});

it("doesn't download or change anything until the user knows what it weighs", async () => {
  api.downloadMb = 36;
  for (const action of ["try", "remove"]) await expect(run({ action, clip_id: "a", frame: 0 })).rejects.toThrow(/36 MB.*download: true/);
  expect(clip().cutout).toBeUndefined();
  expect(api.attempt).not.toHaveBeenCalled();
  await run({ action: "remove", clip_id: "a", download: true, wait: true });
  expect(api.prepare.mock.lastCall![5]).toBe(true);
});

it("shows one frame without changing the project, and says when nobody is there", async () => {
  api.attempt.mockResolvedValue({ output: "C:/t.png", people: 0.3, msPerLook: 100, msPerFrame: 20, looks: 0.6, others: 0 });
  const good = await run({ action: "try", clip_id: "a", frame: 30 });
  expect(good).toMatchObject({ thumbnail: "C:/t.png", image: { data: "AAAA" } });
  expect(good.text).toContain("takes about 16 s");
  api.attempt.mockResolvedValue({ output: "C:/t.png", people: 0, msPerLook: 100, msPerFrame: 20, looks: 0.6, others: 0 });
  const none = await run({ action: "try", clip_id: "a", frame: 30 });
  expect(none.text).toContain("Nobody was found");
  expect(none.image).toBeUndefined();
  expect(clip()).toEqual(doc.compositions[0].tracks[0].clips[0]);
});

it("says what still has its background, finishes it when asked, and undoes in one step", async () => {
  const r = await run({ action: "remove", clip_id: "a", behind: "blur" });
  expect(clip().cutout).toEqual({ behind: "blur" });
  expect(r.text).toContain('Still with the background in "a"');
  expect(api.prepare).not.toHaveBeenCalled();
  expect((await run({ action: "status", wait: true })).text).toContain("Every clip that needs it");
  const t = await targetFor(ctx);
  expect(await t.undo()).toBe(true);
  expect(clip().cutout).toBeUndefined();
  expect(t.canUndo()).toBe(false);
});

it("puts a title behind the people", async () => {
  await run({ action: "text_behind", clip_id: "a", text: "VERANO", wait: true });
  expect((JSON.parse(saved) as Timeline).compositions[0].tracks[1].clips[0]).toMatchObject({ type: "text", text: "VERANO", behindPeople: true });
  expect(api.prepare).toHaveBeenCalledOnce();
});
