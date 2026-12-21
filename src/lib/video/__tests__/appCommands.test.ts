// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ calls: [] as [string, Record<string, unknown>][], docs: new Map<string, string>(), unused: 3 }));
vi.mock("@/lib/ipc", async (original) => ({
  ...(await original<typeof import("@/lib/ipc")>()),
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
    h.calls.push([cmd, args]);
    if (cmd === "video_list_projects") return [{ slug: "demo", name: "Demo", kind: "nyxs", path: "/w/videos/demo", compositions: [], installed: true, updatedAt: 0 }];
    if (cmd === "video_read_timeline") return h.docs.get("demo");
    if (cmd === "video_write_timeline") return void h.docs.set("demo", args.json as string);
    if (cmd === "video_storage_usage") return { projects: 1, mediaBytes: 9e6, unusedFiles: h.unused, unusedBytes: 4e6, historyBytes: 0, cacheBytes: 0 };
    if (cmd === "video_free_space") return { files: h.unused, bytes: 4e6, failed: 0 };
    if (cmd === "video_asset_frame") return "/w/cache/frame.png";
    if (cmd === "video_import_media") return [{ id: "still", kind: "image", src: "media/frame.png", name: "frame.png" }];
    return undefined;
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined), emitTo: vi.fn(async () => undefined) }));
vi.mock("@/lib/workspace", () => ({ loadWorkspace: () => "/w", loadRecentWorkspaces: () => ["C:\\videos", "/w"] }));

import { VIDEO_TOOLS } from "@/lib/videoTools";
import { captionStyleById, restyleCaptions } from "../captionStyles";
import { runVideoCommand, type VideoCommandHost } from "../commands";
import { registerVideoConfirmHost, type VideoConfirmRequest } from "../confirm";
import { heldPicture } from "../holdFrame";
import { emptyTimeline, type Clip, type Composition, type Timeline, type VideoClip } from "../timelineSchema";
import { resetTimelineStoreForTests } from "../timelineStore";
import { saidOnScreen } from "../tools/screen";
import { resetVideoControlForTests, targetFor } from "../videoControl";
import { registerWindowShell, type WindowPage } from "../windowShell";

const ctx = { chat: "c", workspace: "/w" };
const host: VideoCommandHost = { target: (c) => targetFor(c), runTool: async () => "" };
const run = async (id: string, input: Record<string, unknown> = {}) => (await runVideoCommand(ctx, id, input, host)).text;
const asked = (cmd: string) => h.calls.filter(([c]) => c === cmd);

const shown = { page: "home" as WindowPage, settings: null as string | null, folder: "/w" };
registerWindowShell({
  page: () => shown.page,
  goTo: (page) => void (shown.page = page),
  folder: () => shown.folder,
  switchFolder: async (path) => void (shown.folder = path),
  settings: () => shown.settings,
  openSettings: (page) => void (shown.settings = page),
});

const captions = (id: string): Clip => ({ id, type: "captions", from: 0, durationInFrames: 60, captions: [{ text: "Hola", startMs: 0, endMs: 500, timestampMs: 0, confidence: 1 }], mode: "line", maxWords: 9, style: { fontFamily: "Inter", fontSize: 40, fontWeight: 400, color: "#fff", align: "center" } }) as Clip;

function document_(clips: Clip[] = []): Timeline {
  const tl = emptyTimeline({ width: 1080, height: 1920, fps: 30, durationInFrames: 300 });
  tl.compositions[0].tracks.push({ id: "caps", name: "Captions", kind: "text", clips });
  return tl;
}

beforeEach(() => {
  h.calls.length = 0;
  h.unused = 3;
  h.docs.set("demo", JSON.stringify(document_()));
  Object.assign(shown, { page: "home", settings: null, folder: "/w" });
  document.body.innerHTML = "";
  resetVideoControlForTests();
  resetTimelineStoreForTests();
});

describe("the window around the editor", () => {
  it("goes to a page and opens Settings on one by its plain name", async () => {
    await run("app.page", { page: "channel" });
    expect(shown.page).toBe("channel");
    await run("app.settings", { page: "account" });
    expect(shown.settings).toBe("cuenta");
    await run("app.settings", { page: null });
    expect(shown.settings).toBeNull();
    await expect(run("app.page", { page: "nowhere" })).rejects.toThrow(/page must be one of/);
  });

  it("only moves to folders the user opened before", async () => {
    await run("app.folder", { path: "c:/videos/" });
    expect(shown.folder).toBe("C:\\videos");
    await expect(run("app.folder", { path: "C:/Windows" })).rejects.toThrow(/opened before/);
    expect(shown.folder).toBe("C:\\videos");
  });

  it("frees space only if the user accepts, who sees how much", async () => {
    const requests: VideoConfirmRequest[] = [];
    let yes = false;
    const off = registerVideoConfirmHost((request, done) => (requests.push(request), done(yes)));
    await expect(run("storage.free")).rejects.toThrow(/didn't confirm/);
    expect(asked("video_free_space")).toHaveLength(0);
    yes = true;
    expect(await run("storage.free")).toMatch(/Deleted 3 files/);
    expect(requests[0]).toEqual({ kind: "free-space", files: 3, bytes: 4e6 });
    h.unused = 0;
    expect(await run("storage.free")).toMatch(/nothing to free/);
    expect(requests).toHaveLength(2);
    off();
  });

  it("repairs a project that can't be opened, and changes nothing when it can't", async () => {
    const broken = document_([{ ...captions("b"), from: 90 } as Clip, captions("a"), { ...captions("c"), from: 30 } as Clip]);
    h.docs.set("demo", JSON.stringify(broken));
    await run("project.repair", { project: "demo" });
    const tracks = (JSON.parse(h.docs.get("demo")!) as Timeline).compositions[0].tracks.filter((t) => t.name.startsWith("Captions"));
    expect(tracks.map((t) => t.clips.map((c) => c.id))).toEqual([["a", "b"], ["c"]]);
    h.docs.set("demo", "{ not json");
    await expect(run("project.repair", { project: "demo" })).rejects.toThrow(/nothing was changed/);
    expect(h.docs.get("demo")).toBe("{ not json");
  });
});

describe("what the window says", () => {
  it("reads notices, errors and dialogs once, and leaves out the chat and what is hidden", () => {
    document.body.innerHTML = `
      <section data-video-chat><p role="alert">of the chat</p></section>
      <span role="status" data-agent-knows>Saved</span>
      <div hidden><p role="alert">of a page behind</p></div>
      <div role="dialog">Export <p role="alert">No room on the disk</p></div>
      <p role="alert">Couldn't
        import</p>
      <p role="status"></p>`;
    expect(saidOnScreen()).toEqual(['dialog: "Export No room on the disk"', `error or warning: "Couldn't / import"`]);
  });

  it("doesn't read Settings, which has the account, only which page it's on", async () => {
    document.body.innerHTML = `<div role="dialog">me@example.com <p role="alert">inside</p></div><p role="status">Outside</p>`;
    shown.settings = "cuenta";
    const said = await run("app.state");
    expect(said).toMatch(/Settings is open, on its account page/);
    expect(said).toMatch(/Outside/);
    expect(said).not.toMatch(/example\.com|inside/);
  });
});

describe("one function for the button and the tool", () => {
  it("captions with a style restyles the ones there, as the tab's card does, without transcribing", async () => {
    const before = document_([captions("k")]);
    h.docs.set("demo", JSON.stringify(before));
    const def = captionStyleById("karaoke")!;
    const tool = VIDEO_TOOLS.find((t) => t.name === "captions")!;
    await tool.run({ clip_id: "k", style: "karaoke" }, ctx);
    const now = JSON.parse(h.docs.get("demo")!) as Timeline;
    expect(now).toEqual(JSON.parse(JSON.stringify(restyleCaptions(before, "Main", "k", def))));
    await expect(tool.run({ clip_id: "k" }, ctx)).rejects.toThrow(/captions already/);
  });

  it("a freeze takes the moment of the file the clip shows then, with its speed curve", async () => {
    const comp = { id: "Main", fps: 30 } as Composition;
    const clip = { id: "v", type: "video", assetId: "a", from: 30, durationInFrames: 60, trimStart: 15 } as VideoClip;
    await heldPicture("/w", "demo", comp, clip, 60);
    await heldPicture("/w", "demo", comp, { ...clip, playbackRate: 2 }, 60);
    await heldPicture("/w", "demo", comp, { ...clip, speedCurve: { points: [{ frame: 0, speed: 2 }, { frame: 59, speed: 2 }] } }, 60);
    expect(asked("video_asset_frame").map(([, a]) => Math.round((a.timeSecs as number) * 100) / 100)).toEqual([1.5, 2.5, 2.5]);
  });
});
