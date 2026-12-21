import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { templateContent } from "../templates";
import type { Asset, Timeline } from "../timelineSchema";
import type { ChosenFile, TemplateInfo } from "../videoApi";

const files = new Map<string, string>();
const saveTemplate = vi.fn();
const deleteTemplate = vi.fn(async () => {});
const look = vi.fn<(paths: string[]) => Promise<ChosenFile[]>>();
const created = vi.fn();
let templates: TemplateInfo[] = [];
const project = (slug: string) => ({ slug, kind: "nyxs", path: `ws/videos/${slug}`, name: slug, compositions: [], updatedAt: 0, installed: true });
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("../videoApi")>()),
  listProjects: async () => [...files.keys()].filter((k) => k !== "template").map(project),
  readTimeline: async (_ws: string, slug: string) => files.get(slug)!,
  writeTimeline: async (_ws: string, slug: string, json: string) => void files.set(slug, json),
  listTemplates: async () => templates,
  templateTimeline: async () => files.get("template")!,
  createFromTemplate: async (_ws: string, id: string, name: string, timeline: Timeline) => {
    created(id, name);
    files.set("made", JSON.stringify(timeline));
    return { project: project("made"), missing: [] };
  },
  importMedia: async (_ws: string, _slug: string, [path]: string[]) => [video(`from ${path}`, 900)],
  lookAtFiles: look,
  saveTemplate,
  deleteTemplate,
}));
vi.mock("@/lib/video/tools/jobs", () => ({ ensureRuntime: async () => {} }));
const { TEMPLATE_TOOLS } = await import("../tools/templates");
const { PROJECT_TOOLS } = await import("../tools/projects");
const { registerVideoConfirmHost } = await import("../confirm");
const { resetVideoControlForTests, setVideoChatContext } = await import("../videoControl");

const video = (id: string, frames: number): Asset => ({ id, kind: "video", src: `media/${id}.mp4`, name: id, durationInFrames: frames, fps: 30 });
const doc: Timeline = {
  version: 1,
  assets: [video("lake", 900), video("boat", 900)],
  compositions: [{ id: "Main", name: "Trip", width: 1920, height: 1080, fps: 30, durationInFrames: 600, background: "#000", markers: [], tracks: [{ id: "t", name: "Video", kind: "video", clips: [{ id: "a", type: "video", assetId: "lake", from: 0, durationInFrames: 300, trimStart: 0 }, { id: "b", type: "video", assetId: "boat", from: 300, durationInFrames: 300, trimStart: 0 }] }] }],
};
const content = templateContent(doc, ["lake", "boat"], []);
const template = (): TemplateInfo => ({ id: "trip-1", name: "Trip", createdAt: 1, slots: content.slots, texts: [], fixed: [], missing: [], bytes: 2e6, cover: null, examples: {}, width: 1920, height: 1080, seconds: 20, broken: false });
const ctx = { chat: "c1", workspace: "C:/ws" };
const run = (input: Record<string, unknown>) => TEMPLATE_TOOLS[0].run(input, ctx).then((r) => r.text);
const create = (input: Record<string, unknown>) => PROJECT_TOOLS.find((t) => t.name === "create_project")!.run(input, ctx).then((r) => r.text);
const ok = (path: string): ChosenFile => ({ path, asset: video(path, 900), error: null, picture: null });

beforeEach(() => {
  files.clear();
  files.set("trip", JSON.stringify(doc));
  files.set("template", JSON.stringify(content.timeline));
  templates = [];
  setVideoChatContext({ active: () => "another", workspaceOf: () => "C:/ws" });
  look.mockImplementation(async (paths) => paths.map(ok));
  saveTemplate.mockImplementation(async () => template());
});
afterEach(() => {
  resetVideoControlForTests();
  vi.clearAllMocks();
});

it("saves the open video, and doesn't take another's place without being told", async () => {
  await run({ action: "save", name: "Trip", change_files: ["lake"] });
  expect(saveTemplate.mock.calls[0][2]).toMatchObject({ name: "Trip", replaces: null, slots: [{ id: "lake" }], fixed: [{ src: "media/boat.mp4" }] });
  await expect(run({ action: "save", name: "Trip", change_files: ["nope"] })).rejects.toThrow("lake, boat");
  templates = [template()];
  await expect(run({ action: "save", name: "trip" })).rejects.toThrow("replace: true");
  await run({ action: "save", name: "trip", replace: true });
  expect(saveTemplate.mock.calls[1][2]).toMatchObject({ replaces: "trip-1" });
});

it("makes a video from one, with its files in order", async () => {
  templates = [template()];
  const text = await create({ template: "Trip", name: "North", files: ["C:/one.mp4"] });
  expect(created).toHaveBeenCalledWith("trip-1", "North");
  expect(text).toContain("boat");
  const clips = (JSON.parse(files.get("made")!) as Timeline).compositions[0].tracks[0].clips;
  expect(clips).toMatchObject([{ id: "a", assetId: "from C:/one.mp4" }]);
});

it("makes nothing from a damaged file or a place that isn't there", async () => {
  templates = [template()];
  look.mockResolvedValue([{ path: "C:/one.mp4", asset: null, error: "unreadable", picture: null }]);
  await expect(create({ template: "Trip", files: { lake: "C:/one.mp4" } })).rejects.toThrow("is unreadable");
  await expect(create({ template: "Trip", files: { sea: "C:/one.mp4" } })).rejects.toThrow('no file "sea"');
  await expect(create({ template: "Other" })).rejects.toThrow('trip-1 ("Trip")');
  expect(created).not.toHaveBeenCalled();
});

it("deletes one only when the user says yes", async () => {
  templates = [template()];
  await expect(run({ action: "delete", template: "Trip" })).rejects.toThrow("isn't showing this project");
  let answer = false;
  const off = registerVideoConfirmHost((request, done) => done(request.kind === "delete-template" && answer));
  await expect(run({ action: "delete", template: "Trip" })).rejects.toThrow("didn't confirm");
  expect(deleteTemplate).not.toHaveBeenCalled();
  answer = true;
  await run({ action: "delete", template: "Trip" });
  expect(deleteTemplate).toHaveBeenCalledWith("trip-1");
  off();
});
