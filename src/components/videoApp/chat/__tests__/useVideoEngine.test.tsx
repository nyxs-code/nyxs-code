// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantTurn, TurnEnv } from "@/lib/assistantTurn";
import type { Chat } from "@/lib/chatStore";

/** The turns asked for, each running until the test ends it. */
const h = vi.hoisted(() => ({
  turns: [] as { turn: AssistantTurn; env: TurnEnv; end: () => void }[],
  saved: [] as { id: string; modifiedAt: number; archived?: boolean; videoProject?: { workspace: string; slug: string } }[],
  onDisk: {} as Record<string, Chat>,
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined), emit: vi.fn(), emitTo: vi.fn() }));
vi.mock("@/lib/assistantTurn", async (original) => ({
  ...(await original<typeof import("@/lib/assistantTurn")>()),
  runAssistantTurn: vi.fn((turn: AssistantTurn, env: TurnEnv) => {
    const controller = new AbortController();
    env.abortControllers.set(turn.chatId, controller);
    env.startStreaming(turn.chatId);
    const done = new Promise<void>((resolve) => {
      const end = () => {
        env.abortControllers.delete(turn.chatId);
        env.stopStreaming(turn.chatId);
        env.turnsDone.delete(turn.chatId);
        resolve();
      };
      controller.signal.addEventListener("abort", end);
      h.turns.push({ turn, env, end });
    });
    env.turnsDone.set(turn.chatId, done);
    return done;
  }),
}));
vi.mock("@/lib/agentLoader", () => ({ preloadAgent: vi.fn(), loadAgent: vi.fn() }));
vi.mock("@/lib/sessionStorage", async (original) => ({
  ...(await original<typeof import("@/lib/sessionStorage")>()),
  listSessions: vi.fn(async () => h.saved),
  readSession: vi.fn(async (_ws: string, id: string) => h.onDisk[id] ?? null),
  saveSession: vi.fn(async () => undefined),
}));
vi.mock("@/lib/titles", async (original) => ({ ...(await original<typeof import("@/lib/titles")>()), generateChatTitle: vi.fn(async () => "Concert teaser") }));
vi.mock("@/lib/models", async (original) => ({
  ...(await original<typeof import("@/lib/models")>()),
  getModel: (id: string) => (id === "m" ? { id: "m", provider: "openai", apiModel: "m", name: "M" } : undefined),
  getActiveModels: () => [{ id: "m", provider: "openai", apiModel: "m", name: "M" }],
}));
vi.mock("@/lib/settings", async (original) => ({ ...(await original<typeof import("@/lib/settings")>()), hasKey: () => true, loadSelectedModel: () => "m" }));

const { useVideoEngine, VideoChatSendError } = await import("../useVideoEngine");
const { isVideoChatOnScreen, stopVideoChat, videoChatStopped, workspaceOfVideoChat } = await import("@/lib/video/videoChats");
const { sessionBridge } = await import("@/lib/sessionBridge");
const { resetVideoSettingsForTests, setVideoSettings } = await import("@/lib/video/videoSettings");

const project = { workspace: "C:/work", slug: "neon", name: "Neon light", path: "C:/work/videos/neon" };
const payload = (message: string, model = "m") => ({ message, files: [], pastedContent: [], model, isThinkingEnabled: false });
const lastText = (i: number) => String(h.turns[i].turn.history.at(-1)?.content);

const engine = async () => {
  const hook = renderHook(() => useVideoEngine());
  await act(async () => {});
  const now = () => hook.result.current;
  const send = (message: string, chatId: string | null = null, extra = {}) =>
    act(() => now().actions.send({ chatId, project, payload: payload(message), effort: "high", ...extra }));
  return { now, send };
};

beforeEach(() => {
  localStorage.clear();
  resetVideoSettingsForTests();
  Object.assign(h, { turns: [], saved: [], onDisk: {} });
});
afterEach(cleanup);

describe("Nyxs Video's own chats", () => {
  it("makes the project's chat with its first message and runs its turn here", async () => {
    const e = await engine();
    const id = await e.send("A teaser of the concert", null, { start: { format: "vertical", duration: 30 } });
    await waitFor(() => expect(h.turns).toHaveLength(1));
    const { turn } = h.turns[0];
    expect(turn).toMatchObject({ chatId: id, modelId: "m", workspace: "C:/work", sessionWorkspace: "C:/work", effort: "high" });
    expect(lastText(0)).toMatch(/^A teaser of the concert\n\n<system-reminder>[\s\S]*"Neon light" \(slug neon[\s\S]*format vertical, about 30 seconds long/);
    const chat = e.now().chats.find((c) => c.id === id)!;
    // The note is the model's: the chat keeps what the user wrote.
    expect(chat.messages[0].content).toBe("A teaser of the concert");
    expect(chat).toMatchObject({ model: "m", effort: "high", videoProject: { workspace: "C:/work", slug: "neon" } });
    await waitFor(() => expect(e.now().chats.find((c) => c.id === id)?.title).toBe("Concert teaser"));
    expect(e.now().busyIds.has(id!)).toBe(true);
  });

  it("finds a project's newest saved chat when it opens again, never an archived one", async () => {
    const videoProject = { workspace: "C:/work", slug: "neon" };
    h.saved = [{ id: "old", modifiedAt: 1, videoProject }, { id: "new", modifiedAt: 5, videoProject }, { id: "gone", modifiedAt: 9, archived: true, videoProject }, { id: "other", modifiedAt: 7 }];
    h.onDisk.new = { id: "new", title: "T", workspace: "C:/work", messages: [{ id: "u", role: "user", content: "hi" }], videoProject };
    const e = await engine();
    let id: string | null = null;
    await act(async () => { id = await e.now().actions.openFor(project); });
    expect(id).toBe("new");
    expect(e.now().chats.find((c) => c.id === "new")?.messages).toHaveLength(1);
  });

  it("takes a message sent while it works into the running turn, or after it", async () => {
    const e = await engine();
    const id = (await e.send("First"))!;
    await waitFor(() => expect(h.turns).toHaveLength(1));
    act(() => e.now().actions.show(id, project));
    await e.send("And louder", id);
    expect(e.now().queue.items.map((i) => i.payload.message)).toEqual(["And louder"]);
    expect(h.turns).toHaveLength(1);
    await act(async () => h.turns[0].end());
    await waitFor(() => expect(h.turns).toHaveLength(2));
    expect(lastText(1)).toMatch(/^And louder/);
    expect(e.now().queue.items).toHaveLength(0);
  });

  it("stops the turn from the editor too, and keeps what waits in the queue", async () => {
    const e = await engine();
    const id = (await e.send("First"))!;
    await waitFor(() => expect(h.turns).toHaveLength(1));
    act(() => e.now().actions.show(id, project));
    await e.send("Later", id);
    await act(async () => stopVideoChat(id));
    expect(videoChatStopped(id)).toBe(true);
    expect(e.now().busyIds.has(id)).toBe(false);
    expect(e.now().queue).toMatchObject({ paused: true });
    expect(h.turns).toHaveLength(1);
  });

  it("goes on with a chat whose project was closed", async () => {
    const e = await engine();
    const id = (await e.send("First"))!;
    act(() => e.now().actions.show(id, project));
    expect(isVideoChatOnScreen(id)).toBe(true);
    act(() => e.now().actions.show(null));
    expect(isVideoChatOnScreen(id)).toBe(false);
    expect(workspaceOfVideoChat(id)).toBe("C:/work");
    expect(e.now().busyIds.has(id)).toBe(true);
  });

  it("refuses a model that can't be used, without making a chat", async () => {
    const e = await engine();
    await expect(e.now().actions.send({ chatId: null, project, payload: payload("x", "gone"), effort: "high" })).rejects.toBeInstanceOf(VideoChatSendError);
    expect(e.now().chats).toEqual([]);
  });

  it("leaves plan mode when the plan is approved", async () => {
    setVideoSettings({ permissionMode: "plan" });
    const e = await engine();
    const id = (await e.send("Plan it"))!;
    await waitFor(() => expect(h.turns).toHaveLength(1));
    expect(h.turns[0].env.permissionMode()).toBe("plan");
    await act(async () => h.turns[0].end());
    await act(async () => e.now().actions.applyPlan(id));
    await waitFor(() => expect(h.turns).toHaveLength(2));
    expect(h.turns[1].env.permissionMode()).toBe("skip");
  });

  it("has no other sessions to offer the agent", async () => {
    await engine();
    expect(sessionBridge()).toMatchObject({ alone: true });
  });
});
