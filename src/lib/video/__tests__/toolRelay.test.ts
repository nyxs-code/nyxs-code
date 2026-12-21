import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = new Map<string, (e: { payload: unknown }) => unknown>();
const emitted: [string, string, unknown][] = [];

vi.mock("@/lib/ipc", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (e: { payload: unknown }) => unknown) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  }),
  emitTo: vi.fn(async (target: string, name: string, payload: unknown) => void emitted.push([target, name, payload])),
}));

import { invoke } from "@/lib/ipc";
import { installVideoToolRelay, RELAY_EVENTS, resetVideoToolRelayForTests, runVideoTool, videoToolsRelayed } from "../toolRelay";
import {
  applyVideoChatsState,
  chatInPlanMode,
  currentReply,
  noteVideoChatTurn,
  noteWorkingChat,
  onVideoChatTurn,
  resetVideoChatsForTests,
  setVideoAgentStopper,
  setVideoChatContext,
  videoChatStopped,
  videoChatsState,
  videoChatTurn,
} from "../videoChats";

const def = { name: "add_clip", run: vi.fn(async () => ({ text: "ran here" })) };

beforeEach(() => {
  handlers.clear();
  emitted.length = 0;
  vi.mocked(invoke).mockReset();
  def.run.mockClear();
  resetVideoToolRelayForTests();
  resetVideoChatsForTests();
});

describe("the relay", () => {
  it("runs a tool right here until the main window installs it", async () => {
    expect(videoToolsRelayed()).toBe(false);
    expect(await runVideoTool(def, { a: 1 }, { chat: "c" })).toEqual({ text: "ran here" });
    expect(def.run).toHaveBeenCalledWith({ a: 1 }, { chat: "c" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("sends each call to the video window with the chat's folder, and never runs it here", async () => {
    installVideoToolRelay();
    setVideoChatContext({ active: () => undefined, workspaceOf: (c) => (c === "c" ? "C:/proj" : undefined) });
    vi.mocked(invoke).mockResolvedValueOnce({ ok: true, result: { text: "ran there" } });
    expect(await runVideoTool(def, { a: 1 }, { chat: "c", toolCallId: "t1" })).toEqual({ text: "ran there" });
    expect(def.run).not.toHaveBeenCalled();
    const [cmd, args] = vi.mocked(invoke).mock.calls[0] as [string, { id: string; request: Record<string, unknown> }];
    expect(cmd).toBe("video_relay_call");
    expect(args.request).toEqual({ tool: "add_clip", args: { a: 1 }, chat: "c", workspace: "C:/proj", toolCallId: "t1", tracksEdits: false });
  });

  it("fails with the video window's error, and cancels there when the turn stops", async () => {
    installVideoToolRelay();
    vi.mocked(invoke).mockResolvedValueOnce({ ok: false, error: "no project" });
    await expect(runVideoTool(def, {}, { chat: "c" })).rejects.toThrow("no project");

    const stop = new AbortController();
    let answer: (v: unknown) => void = () => undefined;
    vi.mocked(invoke).mockImplementation((cmd: string) => (cmd === "video_relay_call" ? new Promise((r) => (answer = r)) : Promise.resolve(undefined)));
    const pending = runVideoTool(def, {}, { chat: "c", signal: stop.signal });
    await Promise.resolve();
    stop.abort();
    const id = (vi.mocked(invoke).mock.calls.at(-2)![1] as { id: string }).id;
    expect(vi.mocked(invoke).mock.calls.at(-1)).toEqual(["video_relay_cancel", { id }]);
    answer({ ok: false, error: "Aborted" });
    await expect(pending).rejects.toThrow("Aborted");
  });

  it("makes a file revertible when the video window asks, before the edit goes on", async () => {
    installVideoToolRelay();
    const trackEdit = vi.fn(async () => undefined);
    let answer: (v: unknown) => void = () => undefined;
    vi.mocked(invoke).mockImplementation(() => new Promise((r) => (answer = r)));
    const pending = runVideoTool(def, {}, { chat: "c", trackEdit });
    await Promise.resolve();
    const { id, request } = vi.mocked(invoke).mock.calls[0][1] as { id: string; request: { tracksEdits: boolean } };
    expect(request.tracksEdits).toBe(true);
    await handlers.get(RELAY_EVENTS.trackEdit)?.({ payload: { call: id, request: "r1", path: "C:/proj/videos/a/timeline.json" } });
    expect(trackEdit).toHaveBeenCalledWith("C:/proj/videos/a/timeline.json");
    expect(emitted).toContainEqual(["video", RELAY_EVENTS.trackEditDone, "r1"]);
    answer({ ok: true, result: { text: "done" } });
    await pending;
  });

  it("keeps the video window told of the chats, and takes its Stop to the turn", () => {
    installVideoToolRelay();
    const stopped: string[] = [];
    setVideoAgentStopper((c) => stopped.push(c));
    noteVideoChatTurn("c", "plan");
    expect(emitted.at(-1)).toEqual(["video", RELAY_EVENTS.chats, videoChatsState()]);
    handlers.get(RELAY_EVENTS.stop)?.({ payload: "c" });
    expect(stopped).toEqual(["c"]);
    expect((emitted.at(-1)![2] as { stopped: string[] }).stopped).toEqual(["c"]);
    emitted.length = 0;
    handlers.get(RELAY_EVENTS.ready)?.({ payload: null });
    expect(emitted).toEqual([["video", RELAY_EVENTS.chats, videoChatsState()]]);
  });
});

describe("the video window's copy of the chats", () => {
  it("takes plan mode, Stop and the working chats, and starts only the turns that began since", () => {
    const started: string[] = [];
    onVideoChatTurn((c) => started.push(c));
    const settings = {} as never;
    applyVideoChatsState({ plan: ["a"], stopped: ["b"], turns: [["a", 3]], working: [["a", { modelId: "m", settings, workspace: "C:/p" }]] });
    expect(started).toEqual([]);
    expect(chatInPlanMode("a")).toBe(true);
    expect(videoChatStopped("b")).toBe(true);
    expect(videoChatTurn("a")).toBe(3);
    applyVideoChatsState({ plan: [], stopped: [], turns: [["a", 4], ["c", 1]], working: [] });
    expect(started).toEqual(["a", "c"]);
    expect(chatInPlanMode("a")).toBe(false);
    expect(videoChatStopped("b")).toBe(false);
  });

  it("knows which reply each chat is writing, and none from a window that doesn't say", () => {
    noteVideoChatTurn("a", "default", "r1");
    const state = videoChatsState();
    resetVideoChatsForTests();
    applyVideoChatsState(state);
    expect(currentReply("a")).toBe("a/r1");
    applyVideoChatsState({ plan: [], stopped: [], turns: [["a", 2]], working: [] });
    expect(currentReply("a")).toBeUndefined();
    expect(currentReply(undefined)).toBeUndefined();
  });

  it("says when a working chat starts and ends", () => {
    installVideoToolRelay();
    const end = noteWorkingChat("a", { modelId: "m", settings: {} as never });
    expect((emitted.at(-1)![2] as { working: unknown[] }).working).toHaveLength(1);
    end();
    expect((emitted.at(-1)![2] as { working: unknown[] }).working).toHaveLength(0);
  });
});

describe("the guard", () => {
  it("keeps the relaying window from running a tool against a document", async () => {
    installVideoToolRelay();
    const { targetFor } = await import("../videoControl");
    await expect(targetFor({ chat: "c", workspace: "C:/proj" })).rejects.toThrow(/Nyxs Video's window/);
  });
});
