// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { textAnimationOf } from "@/lib/video/textMotions";
import type { Clip, Composition, TextClip, Timeline } from "@/lib/video/timelineSchema";

const files = vi.hoisted(() => ({ there: new Set<string>(), written: [] as { path: string; content: string }[] }));
const BANANAS = { id: "polyhaven.bananas", kind: "model", name: "Plátanos", tags: [], status: "ready", license: "CC0-1.0", credit: null, use: '<Model src={asset("polyhaven.bananas", "bananas.gltf")} />' };
let saved = "";
vi.mock("@/lib/ipc", async (original) => ({
  ...(await original<object>()),
  invoke: vi.fn(async (cmd: string, args: { path: string; content: string }) => {
    if (cmd === "agent_path_exists") return files.there.has(args.path);
    if (cmd === "agent_write_file") {
      files.written.push({ path: args.path, content: args.content });
      files.there.add(args.path);
    }
    if (cmd === "video_asset_library") return { assets: [BANANAS, { ...BANANAS, id: "sketchfab.new", status: "pending" }] };
    // No history kept on this disk: the agent's edits are written whole.
    if (cmd.startsWith("video_history")) throw new Error("none");
    return null;
  }),
}));
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<object>()),
  listProjects: async () => [{ slug: "p", kind: "nyxs", path: "C:\\ws\\videos\\p", name: "P", compositions: [], updatedAt: 0, installed: true }],
  readTimeline: async () => saved,
  writeTimeline: async (_w: string, _s: string, json: string) => void (saved = json),
}));

import { applyLibraryCard, cardClip, transitionClip } from "../library/libraryCards";
import { getLibraryTab } from "../library/libraryTab";
import { SCENE_TOOLS } from "@/lib/video/tools/scenes";
import { resetVideoControlForTests, setVideoChatContext, targetFor } from "@/lib/video/videoControl";
import { emptyTimeline } from "@/lib/video/timelineSchema";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setPlayhead, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";

// jsdom has no CSS.escape, which finds the inspector's text field.
vi.stubGlobal("CSS", { escape: (s: string) => s });

const image = (id: string, from: number, over: Partial<Clip> = {}) => ({ id, type: "image", assetId: "pic", from, durationInFrames: 30, ...over }) as Clip;

function doc(): Timeline {
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 120 });
  tl.assets = [{ id: "pic", kind: "image", src: "media/pic.png", name: "pic" }];
  tl.compositions[0].tracks = [
    { id: "low", name: "Low", kind: "video", clips: [image("a", 0), image("b", 30), image("c", 80)] },
    { id: "top", name: "Top", kind: "video", clips: [image("over", 35)] },
    { id: "locked", name: "Locked", kind: "video", locked: true, clips: [image("no", 0, { durationInFrames: 120 } as Partial<Clip>)] },
  ];
  return tl;
}
const comp = (): Composition => getTimelineState().timeline!.compositions[0];
const clips = () => comp().tracks.flatMap((t) => t.clips);
const clip = (id: string) => clips().find((c) => c.id === id)!;

describe("the clip a card goes on", () => {
  const c = doc().compositions[0];
  const any = () => true;
  it("is the selected one, else the topmost under the playhead, else the first", () => {
    expect(cardClip(c, any, 40, ["a"])?.id).toBe("a");
    expect(cardClip(c, any, 40, [])?.id).toBe("over");
    expect(cardClip(c, any, 70, [])?.id).toBe("a");
    expect(cardClip(c, any, 5, ["no"])?.id).toBe("a");
    expect(cardClip(c, () => false, 0, [])).toBeUndefined();
  });
  it("for a transition, is the one coming in at the nearest cut", () => {
    expect(transitionClip(c, 100, [])?.id).toBe("b");
    expect(transitionClip(c, 100, ["c"])?.id).toBe("c");
  });
});

describe("a card in the open project", () => {
  beforeEach(async () => {
    files.there.clear();
    files.written = [];
    let json = JSON.stringify(doc());
    setTimelineIo({ read: async () => json, write: async (_w, _s, next) => void (json = next), watch: () => () => undefined });
    await openTimeline("C:/ws", "p");
    setPlayhead(0);
  });
  afterEach(() => {
    resetTimelineStoreForTests();
    resetVideoControlForTests();
    setTimelineIo();
  });

  it("puts a look on a clip, selects it and leaves its tab open, in one undo step", async () => {
    await applyLibraryCard({ type: "color", id: "cinematic" });
    expect(clip("a").effects?.length).toBeGreaterThan(0);
    expect(getTimelineState().selection.clipIds).toEqual(["a"]);
    expect(getLibraryTab()).toBe("color");
    timelineActions.undo();
    expect(clip("a").effects).toBeUndefined();
    expect(getTimelineState().canUndo).toBe(false);
  });

  it("puts a transition, a move and a title where they go", async () => {
    await applyLibraryCard({ type: "transition", id: "cube" });
    expect(clip("b").transitionIn?.kind).toBe("cube");
    timelineActions.select([]);
    await applyLibraryCard({ type: "motion", id: "push-in" });
    expect(clip("a").transform).toBeDefined();
    await applyLibraryCard({ type: "text", id: "neon" });
    expect(clips().filter((c) => c.type === "text")).toHaveLength(1);
  });

  it("puts a way in, a loop and a text's animation where they go, and leaves their cards on show", async () => {
    await applyLibraryCard({ type: "move", id: "in:slide" });
    await applyLibraryCard({ type: "move", id: "loop:pulse" });
    expect(clip("a").motion).toMatchObject({ in: { kind: "slide-left" }, loop: { kind: "pulse" } });
    expect(getLibraryTab()).toBe("motion");
    // A video without any text gets a title to see it on.
    await applyLibraryCard({ type: "text-motion", id: "ripple" });
    const titles = clips().filter((c) => c.type === "text");
    expect(titles).toHaveLength(1);
    expect(textAnimationOf(titles[0] as TextClip)).toBe("ripple");
    await applyLibraryCard({ type: "text-motion", id: "typewriter" });
    expect(clips().filter((c) => c.type === "text")).toHaveLength(1);
    expect(getLibraryTab()).toBe("text");
  });

  it("adds a 3D model as a scene, the same one the agent's add_scene makes, and keeps a scene already changed", async () => {
    await applyLibraryCard({ type: "model", id: BANANAS.id, name: BANANAS.name, use: BANANAS.use });
    expect(files.written).toHaveLength(1);
    expect(files.written[0].path).toBe("C:/ws/videos/p/scenes/ModelPolyhavenBananas.tsx");
    expect(files.written[0].content).toContain('asset("polyhaven.bananas", "bananas.gltf")');
    const scene = clips().find((c) => c.type === "scene");
    expect(scene).toMatchObject({ file: "ModelPolyhavenBananas.tsx", exportName: "ModelPolyhavenBananas", name: "Plátanos" });
    expect(getTimelineState().selection.clipIds).toEqual([scene!.id]);

    // The agent, with the project closed: its edits go to the file.
    resetTimelineStoreForTests();
    setTimelineIo();
    saved = JSON.stringify(doc());
    setVideoChatContext({ active: () => "another", workspaceOf: () => "C:/ws" });
    const add = SCENE_TOOLS.find((t) => t.name === "add_scene")!;
    await add.run({ model: BANANAS.id }, { chat: "c1", workspace: "C:/ws" });
    const made = (await targetFor({ chat: "c1", workspace: "C:/ws" })).timeline().compositions[0].tracks.flatMap((t) => t.clips).find((c) => c.type === "scene");
    expect({ ...made, id: "" }).toEqual({ ...scene, id: "" });
    expect(files.written).toHaveLength(1);
    await expect(add.run({ model: "sketchfab.new" }, { chat: "c1", workspace: "C:/ws" })).rejects.toThrow("pending review");
    await expect(add.run({}, { chat: "c1", workspace: "C:/ws" })).rejects.toThrow("file");
  });
});
