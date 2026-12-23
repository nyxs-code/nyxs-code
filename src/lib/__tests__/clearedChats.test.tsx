// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ChatMessage } from "@/components/Message";
import type { Chat } from "@/lib/chatStore";

const disk = vi.hoisted(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  return { files: new Map<string, string>(), unreadable: false, ended: [] as string[][] };
});
vi.mock("@/lib/ipc", () => ({
  invoke: async (cmd: string, a: { workspace: string; sessionId: string; json: string }) => {
    const file = `${a.workspace}/${a.sessionId}`;
    if (cmd === "nyxs_session_read_cleared") {
      if (disk.unreadable) throw new Error("locked");
      return disk.files.get(file) ?? "";
    }
    if (cmd === "nyxs_session_write_cleared") {
      if (a.json) disk.files.set(file, a.json);
      else disk.files.delete(file);
    }
    return null;
  },
}));
vi.mock("@/lib/claudeCode", () => ({ closeClaudeCodeChat: (id: string, replies: unknown[]) => void disk.ended.push([id, String(replies.length)]) }));

const { CLEARED_NOTICE_MS, __forgetClearHistories, carryClearHistory, clearChat, stepClear } = await import("@/lib/clearedChats");
const { ClearedNotice } = await import("@/components/message/ClearedNotice");
const { getLanguage, getTranslations } = await import("@/lib/i18n");
const tr = getTranslations(getLanguage()).chatUi;

const msg = (id: string): ChatMessage => ({ id, role: "user", content: id, createdAt: 0 });

function setup(over: Partial<Chat> = {}) {
  let chat: Chat = { id: "c1", title: "t", workspace: "/ws", messages: [msg("a"), msg("b")], summary: "resumen", compactedUpTo: 1, contextTokens: 900, plan: "p", ...over };
  const patch = (_id: string, p: Partial<Chat>) => void (chat = { ...chat, ...p });
  return {
    chat: () => chat,
    ids: () => chat.messages.map((m) => m.id),
    write: (...ids: string[]) => patch("", { messages: [...chat.messages, ...ids.map(msg)] }),
    clear: () => clearChat(chat, patch),
    step: (s: "undo" | "redo") => stepClear(s, chat.id, () => chat, patch),
  };
}

beforeEach(() => {
  __forgetClearHistories();
  disk.files.clear();
  Object.assign(disk, { unreadable: false, ended: [] });
});
afterEach(cleanup);

describe("undoing /clear", () => {
  it("brings back the messages, the summary and the plan, and clears again with redo", async () => {
    const c = setup();
    await c.clear();
    expect(c.chat()).toMatchObject({ messages: [], summary: "", plan: "", contextTokens: 0 });
    expect(await c.step("undo")).toBe(true);
    expect(c.chat()).toMatchObject({ summary: "resumen", compactedUpTo: 1, contextTokens: 900, plan: "p" });
    expect(c.ids()).toEqual(["a", "b"]);
    expect(await c.step("undo")).toBe(false);
    expect(await c.step("redo")).toBe(true);
    expect(c.chat()).toMatchObject({ messages: [], summary: "" });
    // Each conversation put away ends its agent, so the next turn resumes the right one.
    expect(disk.ended).toEqual([["c1", "2"], ["c1", "0"], ["c1", "2"]]);
  });

  it("works after a restart", async () => {
    const c = setup();
    await c.clear();
    __forgetClearHistories();
    expect(await c.step("undo")).toBe(true);
    expect(c.ids()).toEqual(["a", "b"]);
  });

  it("never loses what was written after the clear", async () => {
    const c = setup();
    await c.clear();
    c.write("x");
    await c.step("undo");
    expect(c.ids()).toEqual(["a", "b"]);
    await c.step("redo");
    expect(c.ids()).toEqual(["x"]);
    // Cleared again from the older one, both stay within reach.
    await c.step("undo");
    await c.clear();
    await c.step("undo");
    expect(c.ids()).toEqual(["a", "b"]);
    await c.step("undo");
    expect(c.ids()).toEqual(["x"]);
  });

  it("goes back through several clears", async () => {
    const c = setup();
    await c.clear();
    c.write("x");
    await c.clear();
    await c.step("undo");
    expect(c.ids()).toEqual(["x"]);
    await c.step("undo");
    expect(c.ids()).toEqual(["a", "b"]);
  });

  it("has nothing to undo when the session was opened with its messages back", async () => {
    const c = setup();
    await c.clear();
    c.write("a", "b");
    expect(await c.step("undo")).toBe(false);
    expect(c.ids()).toEqual(["a", "b"]);
    expect(disk.files.size).toBe(0);
  });

  it("changes nothing while a reply runs", async () => {
    const c = setup();
    await c.clear();
    c.write("x");
    c.chat().messages[0].streaming = true;
    expect(await c.step("undo")).toBe(false);
    expect(c.ids()).toEqual(["x"]);
  });

  it("doesn't write over a file it couldn't read, and still undoes that clear", async () => {
    disk.files.set("/ws/c1", '{"past":[{"messages":[{"id":"old"}]}]}');
    disk.unreadable = true;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = setup();
    await c.clear();
    expect(disk.files.get("/ws/c1")).toContain("old");
    expect(await c.step("undo")).toBe(true);
    expect(c.ids()).toEqual(["a", "b"]);
  });

  it("goes along when the session moves to another project", async () => {
    const c = setup();
    await c.clear();
    await carryClearHistory({ id: "c1", workspace: "/ws" }, { id: "c2", workspace: "/other" });
    expect(disk.files.get("/other/c2")).toBe(disk.files.get("/ws/c1"));
  });

  it("offers it in the empty chat, also after a restart, and only when there is one", async () => {
    const c = setup();
    const onUndo = vi.fn();
    const none = await act(async () => render(<ClearedNotice chatId="c1" workspace="/ws" onUndo={onUndo} />));
    expect(none.container.textContent).toBe("");
    await act(() => c.clear());
    expect(none.container.textContent).toContain(tr.conversationCleared);
    cleanup();
    __forgetClearHistories();
    await act(async () => void render(<ClearedNotice chatId="c1" workspace="/ws" onUndo={onUndo} />));
    fireEvent.click(screen.getByRole("button", { name: tr.undoClear }));
    expect(onUndo).toHaveBeenCalledOnce();
  });

  it("takes the notice away after a while, but not from under the pointer", async () => {
    const c = setup();
    await c.clear();
    vi.useFakeTimers();
    try {
      await act(async () => void render(<ClearedNotice chatId="c1" workspace="/ws" onUndo={vi.fn()} />));
      const notice = screen.getByText(tr.conversationCleared).parentElement!;
      const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
      wait(CLEARED_NOTICE_MS - 1);
      fireEvent.pointerEnter(notice);
      wait(CLEARED_NOTICE_MS * 2);
      expect(notice.hasAttribute("inert")).toBe(false);
      fireEvent.pointerLeave(notice);
      wait(CLEARED_NOTICE_MS - 1);
      expect(notice.hasAttribute("inert")).toBe(false);
      wait(1);
      expect(notice.hasAttribute("inert")).toBe(true);
      expect(notice.className).toContain("invisible");
    } finally {
      vi.useRealTimers();
    }
  });
});
