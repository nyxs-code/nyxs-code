import { beforeEach, expect, it, vi } from "vitest";
import { FakeVideo } from "./fakeHistory";

let video: FakeVideo;
vi.mock("@/lib/ipc", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "video_list_projects") return [{ slug: "trip", name: "trip", kind: "nyxs", path: "", compositions: [], installed: true, updatedAt: 0 }];
    return video.command(cmd, args);
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@/lib/video/videoOpen", () => ({ requestVideoOpen: vi.fn() }));
vi.mock("@/lib/workspace", () => ({ loadWorkspace: () => "/w" }));

import { videoCallReadOnly } from "@/lib/videoToolCatalog";
import { registerVideoConfirmHost } from "../confirm";
import { emptyTimeline, type Timeline } from "../timelineSchema";
import { serializeTimeline } from "../timelineStore";
import { VERSION_TOOLS } from "../tools/versions";
import { CLIP_TOOLS } from "../tools/clips";
import { resetVideoControlForTests } from "../videoControl";

const ctx = { chat: "c1", workspace: "/w" };
const run = (input: Record<string, unknown>) => VERSION_TOOLS[0].run(input, ctx).then((r) => r.text);
const clipTool = (name: string, input: Record<string, unknown>) => CLIP_TOOLS.find((t) => t.name === name)!.run(input, ctx).then((r) => r.text);
const clips = () => (JSON.parse(video.text) as Timeline).compositions[0].tracks.flatMap((t) => t.clips.map((c) => (c.type === "text" ? c.text : c.type)));

beforeEach(() => {
  resetVideoControlForTests();
  video = new FakeVideo(serializeTimeline(emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 })));
});

it("lists what there was before its edits, and brings it back as one step", async () => {
  expect(await run({ action: "list" })).toMatch(/^No versions yet/);
  await clipTool("add_clip", { clip: { type: "text", text: "one", from: 0 } });
  await clipTool("add_clip", { clip: { type: "text", text: "two", from: 100 } });
  expect(await run({ action: "list" })).toMatch(/v1 .*before an agent's edits/);
  expect(await run({ action: "restore", version: "v1" })).toMatch(/0 clips/);
  expect(clips()).toEqual([]);
  // What there was is a version too, and one undo gives it back.
  expect(video.versions.at(-1)!.doc).toContain("two");
  await clipTool("undo", {});
  expect(clips()).toEqual(["one", "two"]);
});

it("says which scenes an undo left as they were", async () => {
  video.code = { "scenes/A.tsx": "one" };
  await clipTool("add_clip", { clip: { type: "text", text: "one", from: 0 } });
  video.code["scenes/A.tsx"] = "two";
  await run({ action: "restore", version: "v1" });
  expect(video.code["scenes/A.tsx"]).toBe("one");
  video.code["scenes/A.tsx"] = "by hand";
  expect(await clipTool("undo", {})).toContain("scenes/A.tsx");
});

it("saves with a name, finds by it, and names and deletes", async () => {
  await expect(run({ action: "save" })).rejects.toThrow(/Pass name/);
  await clipTool("add_clip", { clip: { type: "text", text: "one", from: 0 } });
  await run({ action: "save", name: "First cut" });
  expect(await run({ action: "compare", version: "first cut" })).toContain('"First cut"');
  await run({ action: "rename", version: "First cut", name: "The good one" });
  expect(await run({ action: "list" })).toContain('"The good one"');
  await expect(run({ action: "restore", version: "nope" })).rejects.toThrow(/No version "nope"/);

  await expect(run({ action: "delete", version: "The good one" })).rejects.toThrow(/Nyxs Video isn't showing this project/);
  let answer = false;
  const unregister = registerVideoConfirmHost((request, done) => {
    expect(request).toMatchObject({ kind: "delete-version", version: { name: "The good one" } });
    done(answer);
  });
  await expect(run({ action: "delete", version: "The good one" })).rejects.toThrow(/didn't confirm/);
  answer = true;
  await run({ action: "delete", version: "The good one" });
  expect(video.versions.some((v) => v.name === "The good one")).toBe(false);
  unregister();
});

it("can be looked at in plan mode, and nothing else", () => {
  const reads = (action: string) => videoCallReadOnly("versions", { action });
  expect(["list", "compare", "save", "restore", "delete"].map(reads)).toEqual([true, true, false, false, false]);
});
