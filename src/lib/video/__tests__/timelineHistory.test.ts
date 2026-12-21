import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeVideo } from "./fakeHistory";

let video: FakeVideo;
const calls: string[] = [];

/** A test's own answers, before the video's. */
let first: (cmd: string, args: Record<string, unknown>) => Promise<unknown> | undefined = () => undefined;

vi.mock("@/lib/ipc", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    const own = first(cmd, args);
    if (own) return own;
    calls.push(cmd === "video_version_save" ? `version:${String(args.reason)}` : cmd);
    if (cmd === "video_list_projects") return [{ slug: "trip", name: "trip", kind: "nyxs", path: "", compositions: [], installed: true, updatedAt: 0 }];
    return video.command(cmd, args);
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@/lib/video/videoOpen", () => ({ requestVideoOpen: vi.fn() }));
vi.mock("@/lib/workspace", () => ({ loadWorkspace: () => "/w" }));

let changed: (() => void) | null = null;
vi.mock("@/lib/fsWatch", () => ({
  changeMayTouch: () => true,
  subscribeFsChange: (_w: string, cb: () => void) => {
    changed = cb;
    return () => {
      changed = null;
    };
  },
}));

import { BY_EDITOR } from "../historySteps";
import { emptyTimeline, type Clip, type Timeline } from "../timelineSchema";
import {
  checkExternalChange,
  closeTimeline,
  filesPutBack,
  flushSave,
  getPlayhead,
  getShownState,
  getTimelineState,
  historyLoaded,
  openTimeline,
  redo,
  redoReply,
  resetTimelineStoreForTests,
  serializeTimeline,
  setPlayhead,
  setTimelineIo,
  timelineActions,
  undo,
  undoReply,
  VERSION_EVERY_MS,
  viewVersion,
} from "../timelineStore";
import { inProjectTurn, noteVideoChatTurn, playerOf, resetVideoControlForTests, restoreVersion, runEdit, targetFor } from "../videoControl";
import { CLIP_TOOLS } from "../tools/clips";

const style = { fontFamily: "Inter", fontSize: 40, fontWeight: 600, color: "#ffffff", align: "center" as const };
const text = (id: string, from: number): Clip => ({ id, type: "text", from, durationInFrames: 30, text: id, style });

function doc(clips: Clip[]): Timeline {
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 900 });
  tl.compositions[0].tracks = [{ id: "t1", name: "Text", kind: "text", clips }];
  return tl;
}

const ids = (tl = getTimelineState().timeline!) => tl.compositions[0].tracks[0].clips.map((c) => `${c.id}@${c.from}`).join(" ");
const onDisk = () => ids(JSON.parse(video.text) as Timeline);
const add = (id: string, from: number) =>
  timelineActions.apply((tl) => ({ ...tl, compositions: [{ ...tl.compositions[0], tracks: [{ ...tl.compositions[0].tracks[0], clips: [...tl.compositions[0].tracks[0].clips, text(id, from)] }] }] }));
const open = async () => {
  await openTimeline("/w", "trip");
  await historyLoaded();
};
const reopen = async () => {
  await closeTimeline();
  await open();
};
/** As if the app had closed: nothing of it is left in memory. */
const restart = () => {
  resetTimelineStoreForTests();
  resetVideoControlForTests();
};
const ctx = { chat: "chat-a", workspace: "/w" };
const agentAdds = (id: string, from: number) =>
  runEdit(ctx, (tl) => {
    const c = tl.compositions[0];
    return { timeline: { ...tl, compositions: [{ ...c, tracks: [{ ...c.tracks[0], clips: [...c.tracks[0].clips, text(id, from)] }] }] }, message: "ok" };
  });

beforeEach(() => {
  video = new FakeVideo(serializeTimeline(doc([text("a", 0)])));
  calls.length = 0;
  first = () => undefined;
});

afterEach(() => {
  vi.useRealTimers();
  resetTimelineStoreForTests();
  resetVideoControlForTests();
  setTimelineIo();
});

describe("undo after closing", () => {
  it("undoes and redoes the same before and after opening again", async () => {
    await open();
    add("b", 40);
    add("c", 80);
    undo();
    expect(ids()).toBe("a@0 b@40");
    redo();
    await reopen();
    expect(ids()).toBe("a@0 b@40 c@80");
    expect([getTimelineState().canUndo, getTimelineState().canRedo]).toEqual([true, false]);
    undo();
    undo();
    expect(ids()).toBe("a@0");
    expect(getTimelineState().canUndo).toBe(false);
    await reopen();
    expect(onDisk()).toBe("a@0");
    redo();
    redo();
    expect(ids()).toBe("a@0 b@40 c@80");
    expect(getTimelineState().canRedo).toBe(false);
  });

  it("goes back through several openings, and an edit after an undo drops what could be redone", async () => {
    await open();
    add("b", 40);
    await reopen();
    add("c", 80);
    await reopen();
    undo();
    add("d", 120);
    await reopen();
    expect(getTimelineState().canRedo).toBe(false);
    const seen = [ids()];
    while (getTimelineState().canUndo) {
      undo();
      seen.push(ids());
    }
    expect(seen).toEqual(["a@0 b@40 d@120", "a@0 b@40", "a@0"]);
  });

  it("keeps the steps of an app closed without warning, up to the last save", async () => {
    await open();
    add("b", 40);
    await flushSave();
    add("c", 80);
    restart();
    await open();
    expect(ids()).toBe("a@0 b@40");
    undo();
    expect(ids()).toBe("a@0");
  });

  it("keeps undone steps even when the document ends as it was", async () => {
    await open();
    add("b", 40);
    await flushSave();
    undo();
    redo();
    undo();
    await reopen();
    expect(getTimelineState().canRedo).toBe(true);
  });

  it("opens without waiting for the steps, and an edit made meanwhile goes on top of them", async () => {
    await open();
    add("b", 40);
    await closeTimeline();
    let letIn = () => {};
    const slow = new Promise<void>((r) => (letIn = r));
    first = (cmd, args) => (cmd === "video_history_open" ? slow.then(() => video.command(cmd, args)) : undefined);
    await openTimeline("/w", "trip");
    expect(getTimelineState().status).toBe("ready");
    add("c", 80);
    const saved = flushSave();
    letIn();
    await saved;
    expect(onDisk()).toBe("a@0 b@40 c@80");
    undo();
    undo();
    expect(ids()).toBe("a@0");
  });

  it("works without a history that can be read", async () => {
    first = (cmd) => (/history|version/.test(cmd) ? Promise.reject(new Error("the disk is full")) : undefined);
    await open();
    add("b", 40);
    await flushSave();
    expect(onDisk()).toBe("a@0 b@40");
    undo();
    expect(ids()).toBe("a@0");
    await closeTimeline();
    expect(onDisk()).toBe("a@0");
  });
});

describe("a file changed outside", () => {
  it("is a step to undo, also when it changed while closed", async () => {
    await open();
    add("b", 40);
    await closeTimeline();
    video.text = serializeTimeline(doc([text("z", 5)]));
    await open();
    expect(ids()).toBe("z@5");
    undo();
    expect(ids()).toBe("a@0 b@40");
    undo();
    expect(ids()).toBe("a@0");
  });

  it("is still a step after opening again", async () => {
    await open();
    add("b", 40);
    await flushSave();
    video.text = serializeTimeline(doc([text("z", 5)]));
    changed?.();
    await checkExternalChange();
    expect(ids()).toBe("z@5");
    await reopen();
    undo();
    expect(ids()).toBe("a@0 b@40");
    redo();
    expect(ids()).toBe("z@5");
  });
});

describe("two sessions on one video", () => {
  it("what an agent did out of sight is undone in the editor, and the other way round", async () => {
    await open();
    add("b", 40);
    await closeTimeline();
    await targetFor(ctx);
    await agentAdds("c", 80);
    await open();
    expect(ids()).toBe("a@0 b@40 c@80");
    undo();
    expect(ids()).toBe("a@0 b@40");
    await closeTimeline();
    const t = await targetFor(ctx);
    expect(t.kind).toBe("headless");
    expect(t.canRedo()).toBe(true);
    await t.undo();
    expect(onDisk()).toBe("a@0");
  });

  it("another Nyxs that wrote in between costs its steps, never the document", async () => {
    await open();
    add("b", 40);
    await flushSave();
    // The other one, on the same files.
    video.head = "theirs";
    video.past = [];
    add("c", 80);
    await flushSave();
    expect(onDisk()).toBe("a@0 b@40 c@80");
    add("d", 120);
    await reopen();
    expect(ids()).toBe("a@0 b@40 c@80 d@120");
    undo();
    undo();
    undo();
    expect(ids()).toBe("a@0");
  });
});

describe("versions kept by themselves", () => {
  it("one on opening, every ten minutes of work and on closing, which doesn't wait for it", async () => {
    vi.useFakeTimers();
    await open();
    expect(calls.filter((c) => c.startsWith("version"))).toEqual(["version:open"]);
    add("b", 40);
    await flushSave();
    vi.advanceTimersByTime(VERSION_EVERY_MS);
    add("c", 80);
    await flushSave();
    add("d", 120);
    await flushSave();
    expect(calls.filter((c) => c.startsWith("version"))).toEqual(["version:open", "version:auto"]);
    first = (cmd) => (cmd === "video_version_save" ? new Promise(() => {}) : undefined);
    await closeTimeline();
    expect(getTimelineState().project).toBeNull();
  });

  it("the first save waits for the one on opening, so it has what there was", async () => {
    await openTimeline("/w", "trip");
    add("b", 40);
    await flushSave();
    expect(calls.indexOf("version:open")).toBeLessThan(calls.indexOf("video_write_timeline"));
    expect(video.versions[0].doc).not.toContain('"b"');
  });

  it("one before the first edit of each turn of an agent", async () => {
    await targetFor(ctx);
    noteVideoChatTurn("chat-a", "default");
    await agentAdds("b", 40);
    await agentAdds("c", 80);
    expect(calls.filter((c) => c === "version:agent")).toHaveLength(1);
    expect(video.versions.at(-1)).toMatchObject({ reason: "agent" });
    expect(video.versions.at(-1)!.doc).not.toContain('"b"');
    noteVideoChatTurn("chat-a", "default");
    await agentAdds("d", 120);
    expect(calls.filter((c) => c === "version:agent")).toHaveLength(2);
    expect(video.versions.at(-1)!.doc).toContain('"c"');
  });
});

describe("everything a reply of the agent did, at once", () => {
  const says = (reply: string) => noteVideoChatTurn("chat-a", "default", reply);
  const steps = (reply: string) => getTimelineState().replies.get(`chat-a/${reply}`);
  const undoTool = CLIP_TOOLS.find((t) => t.name === "undo")!;
  const redoTool = CLIP_TOOLS.find((t) => t.name === "redo")!;

  it("goes and comes back in one press, and still does after opening the video again", async () => {
    await open();
    add("b", 40);
    says("r1");
    await agentAdds("c", 80);
    await agentAdds("d", 120);
    expect(steps("r1")).toEqual({ undo: 2, others: 0, redo: 0 });
    await reopen();
    expect(undoReply("chat-a/r1")).toBe(true);
    expect(ids()).toBe("a@0 b@40");
    expect(steps("r1")).toEqual({ undo: 0, others: 0, redo: 2 });
    await reopen();
    expect(redoReply("chat-a/r1")).toBe(true);
    expect(ids()).toBe("a@0 b@40 c@80 d@120");
    expect(undoReply("chat-a/other")).toBe(false);
  });

  it("counts what the user did after it, takes it along and gives it back", async () => {
    await open();
    says("r1");
    await agentAdds("c", 80);
    add("b", 40);
    await agentAdds("d", 120);
    add("e", 160);
    expect(steps("r1")).toEqual({ undo: 4, others: 2, redo: 0 });
    undoReply("chat-a/r1");
    expect(ids()).toBe("a@0");
    expect(steps("r1")).toMatchObject({ redo: 4 });
    const before = getTimelineState().timeline;
    redoReply("chat-a/r1");
    expect(getTimelineState().timeline).not.toBe(before);
    expect(ids().split(" ").sort()).toEqual(["a@0", "b@40", "c@80", "d@120", "e@160"]);
  });

  it("tells replies apart, and Ctrl+Z goes on step by step in the middle of one", async () => {
    await open();
    says("r1");
    await agentAdds("c", 80);
    says("r2");
    await agentAdds("d", 120);
    await agentAdds("e", 160);
    undo();
    expect(steps("r2")).toEqual({ undo: 1, others: 0, redo: 1 });
    // To take the first back, what the second did goes too.
    expect(steps("r1")).toEqual({ undo: 2, others: 1, redo: 0 });
    undoReply("chat-a/r2");
    expect(ids()).toBe("a@0 c@80");
    add("f", 200);
    expect(steps("r2")).toBeUndefined();
  });

  it("a file the editor added on its own isn't an edit of the user's", async () => {
    await open();
    says("r1");
    await agentAdds("c", 80);
    timelineActions.apply((tl) => ({ ...tl, assets: [...tl.assets, { id: "x", kind: "audio", src: "media/x.mp3", name: "x.mp3" }] }), { by: BY_EDITOR });
    expect(steps("r1")).toEqual({ undo: 2, others: 0, redo: 0 });
  });

  it("the agent does it with undo, and stops when the user edited after it", async () => {
    await open();
    says("r1");
    await agentAdds("c", 80);
    await agentAdds("d", 120);
    // Another turn, which only undoes: it's the one before that goes.
    says("r2");
    expect((await undoTool.run({ turn: true }, ctx)).text).toContain("Undid 2 steps");
    expect(ids()).toBe("a@0");
    expect((await undoTool.run({ turn: true }, ctx)).text).toContain("Nothing you did");
    expect((await redoTool.run({ turn: true }, ctx)).text).toContain("Redid 2 steps");
    add("b", 40);
    await expect(undoTool.run({ turn: true }, ctx)).rejects.toThrow(/edited once more/);
    expect(ids()).toContain("b@40");
    // Another chat's turn isn't this one's to undo.
    expect((await undoTool.run({ turn: true }, { chat: "chat-b", workspace: "/w" })).text).toContain("Nothing you did");
    await undoTool.run({ turn: true, with_later: true }, ctx);
    expect(ids()).toBe("a@0");
  });

  it("works the same with the video out of sight, and the editor knows it when it opens", async () => {
    await targetFor(ctx);
    says("r1");
    await agentAdds("c", 80);
    await agentAdds("d", 120);
    expect((await undoTool.run({ turn: true }, ctx)).text).toContain("Undid 2 steps");
    expect(onDisk()).toBe("a@0");
    await redoTool.run({ turn: true }, ctx);
    restart();
    await open();
    expect(steps("r1")).toEqual({ undo: 2, others: 0, redo: 0 });
  });
});

describe("an edit of the user's while the version before the agent is kept", () => {
  it("isn't lost", async () => {
    await open();
    let letGo: (() => void) | null = null;
    first = (cmd, args) => (cmd === "video_version_save" && args.reason === "agent" ? new Promise<void>((r) => (letGo = r)) : undefined);
    const edit = agentAdds("c", 80);
    await vi.waitFor(() => expect(letGo).not.toBeNull());
    add("b", 40);
    letGo!();
    await edit;
    expect(ids()).toBe("a@0 b@40 c@80");
  });
});

describe("looking at an old version", () => {
  const old = () => ({ id: "v1", timeline: doc([text("old", 10)]) });

  it("shows it, and every edit goes on with the video as it is", async () => {
    await open();
    timelineActions.select(["a"]);
    viewVersion(old());
    expect(ids(getShownState().timeline!)).toBe("old@10");
    expect(getShownState().selection.clipIds).toEqual([]);
    expect(getShownState().canUndo).toBe(false);
    // The agent goes on meanwhile.
    await agentAdds("b", 40);
    expect(ids()).toBe("a@0 b@40");
    expect(ids(getShownState().timeline!)).toBe("old@10");
    await flushSave();
    expect(onDisk()).toBe("a@0 b@40");
    viewVersion(null);
    expect(getShownState()).toBe(getTimelineState());
    expect(getTimelineState().selection.clipIds).toEqual(["a"]);
    undo();
    expect(ids()).toBe("a@0");
  });

  it("puts the playhead back, and the agent doesn't move it nor drive the player", async () => {
    await open();
    setPlayhead(500);
    const short = old();
    short.timeline.compositions[0].durationInFrames = 100;
    viewVersion(short);
    expect(getPlayhead()).toBe(99);
    const t = await targetFor(ctx);
    t.setPlayhead(3);
    expect(getPlayhead()).toBe(99);
    expect(() => playerOf(t)).toThrow(/old version/);
    viewVersion(null);
    expect(getPlayhead()).toBe(500);
  });
});

describe("restoring a version", () => {
  const prepare = async () => {
    video.code = { "scenes/A.tsx": "one" };
    await open();
    await flushSave();
    add("b", 40);
    await flushSave();
    video.code = { "scenes/A.tsx": "two", "scenes/B.tsx": "new" };
  };

  it("is one step, with its scenes, also after opening again", async () => {
    await prepare();
    await inProjectTurn("/w", "trip", (t) => restoreVersion(t, "v1"));
    expect(ids()).toBe("a@0");
    expect(video.code).toEqual({ "scenes/A.tsx": "one" });
    await reopen();
    undo();
    await filesPutBack();
    expect(ids()).toBe("a@0 b@40");
    expect(video.code).toEqual({ "scenes/A.tsx": "two", "scenes/B.tsx": "new" });
    redo();
    await filesPutBack();
    expect(video.code).toEqual({ "scenes/A.tsx": "one" });
    expect(getTimelineState().filesLeft).toBeNull();
  });

  it("leaves a scene that changed since, and says which", async () => {
    await prepare();
    await inProjectTurn("/w", "trip", (t) => restoreVersion(t, "v1"));
    video.code["scenes/A.tsx"] = "by hand";
    await reopen();
    undo();
    await filesPutBack();
    expect(video.code).toEqual({ "scenes/A.tsx": "by hand", "scenes/B.tsx": "new" });
    expect(getTimelineState().filesLeft).toEqual({ skipped: ["scenes/A.tsx"] });
  });

  it("says so when the version with the scenes is gone, and undoes the rest", async () => {
    await prepare();
    await inProjectTurn("/w", "trip", (t) => restoreVersion(t, "v1"));
    video.versions = [];
    undo();
    await filesPutBack();
    expect(ids()).toBe("a@0 b@40");
    expect(getTimelineState().filesLeft).toEqual({ skipped: [] });
  });

  it("waits for the agent's step", async () => {
    await prepare();
    let finish: (() => void) | null = null;
    const step = runEdit(ctx, async (tl) => {
      await new Promise<void>((r) => (finish = r));
      return { timeline: { ...tl, compositions: [{ ...tl.compositions[0], name: "By the agent" }] }, message: "ok" };
    });
    await vi.waitFor(() => expect(finish).not.toBeNull());
    const restored = inProjectTurn("/w", "trip", (t) => restoreVersion(t, "v1"));
    await Promise.resolve();
    expect(ids()).toBe("a@0 b@40");
    finish!();
    await step;
    await restored;
    expect(ids()).toBe("a@0");
    undo();
    expect(getTimelineState().timeline!.compositions[0].name).toBe("By the agent");
  });

  it("works on a video that isn't on screen", async () => {
    await targetFor(ctx);
    await agentAdds("b", 40);
    await inProjectTurn("/w", "trip", (t) => restoreVersion(t, "v1"));
    expect(onDisk()).toBe("a@0");
    const t = await targetFor(ctx);
    await t.undo();
    expect(onDisk()).toBe("a@0 b@40");
  });
});
