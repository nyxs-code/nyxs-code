// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantTurn } from "@/lib/assistantTurn";
import type { Chat } from "@/lib/chatStore";
import type { SessionSummary } from "@/lib/sessionStorage";

// Sessions made in the development app were listed in the installed one, but a message to them
// answered "No session …": only the ones in this window's memory took messages.

const storage = vi.hoisted(() => ({
  saveSession: vi.fn(async () => undefined),
  renameSession: vi.fn(async () => undefined),
  setSessionArchived: vi.fn(async () => undefined),
}));
vi.mock("@/lib/sessionStorage", async (original) => ({ ...(await original<typeof import("@/lib/sessionStorage")>()), ...storage }));
vi.mock("@/lib/models", async (original) => ({
  ...(await original<typeof import("@/lib/models")>()),
  getModel: (id: string) => ({ id, apiModel: id, name: id, provider: "anthropic" }),
}));
vi.mock("@/lib/settings", async (original) => ({ ...(await original<typeof import("@/lib/settings")>()), hasKey: () => true }));
vi.mock("@/lib/sessionModels", async (original) => ({ ...(await original<typeof import("@/lib/sessionModels")>()), drivableModels: () => [{ id: "m" }] }));
vi.mock("@/lib/projects/cloudRoute", () => ({ routeToCloud: async () => false }));
/** The sessions with a turn in another Nyxs, and how many holds this one has. */
const lease = vi.hoisted(() => ({ elsewhere: new Set<string>(), held: 0 }));
vi.mock("@/lib/turnLease", () => ({
  forgetTurnsOfLastPage: () => {},
  holdTurn: async (_ws: string, id: string) => {
    if (lease.elsewhere.has(id)) return null;
    lease.held++;
    return () => void lease.held--;
  },
}));

import { sessionBridge } from "@/lib/sessionBridge";
import { sessionToolFor } from "@/lib/sessionTools";
import { useSessionBridge } from "@/lib/useSessionBridge";

const WS = "E:\\proj";
const send = sessionToolFor("SendToSession")!;
let liveChats: { current: Chat[] };
let turns: string[];
const refreshSessions = vi.fn();
const openSession = vi.fn();

const chat = (id: string, messages: Chat["messages"] = []): Chat => ({ id, title: `Title ${id}`, messages, workspace: WS, model: "m" });
const summary = (id: string, more: Partial<SessionSummary> = {}) => ({ id, title: `Title ${id}`, workspace: WS, modifiedAt: 1, ...more }) as SessionSummary;
const inMemory = () => liveChats.current.map((c) => c.id);

beforeEach(() => {
  vi.clearAllMocks();
  lease.elsewhere.clear();
  lease.held = 0;
  turns = [];
  liveChats = { current: [chat("coord")] };
  const hydratedRef = { current: new Set(["coord"]) };
  openSession.mockImplementation(async (_ws: string, id: string) => {
    if (id === "gone") return false;
    liveChats.current = [chat(id, [{ id: "old", role: "user", content: "before" }]), ...liveChats.current];
    hydratedRef.current.add(id);
    return true;
  });
  const deps = {
    streamAssistantTurn: async (turn: AssistantTurn) => void turns.push(turn.chatId),
    chats: liveChats.current,
    sessions: [
      summary("coord"), summary("saved"), summary("gone"), summary("old", { archived: true }),
      summary("sky", { cloud: {} }), summary("left", { cloudLink: { to: "x" } as SessionSummary["cloudLink"] }),
    ],
    setChats: vi.fn(), refreshSessions, openSession, hydratedRef, liveChatsRef: liveChats,
    buildChatHistory: vi.fn(async () => ({ history: [], compaction: undefined })),
    abortControllers: { current: new Map() }, turnsDone: { current: new Map() },
    workspace: "E:\\another", settings: {}, effectiveModel: "m", effort: () => "medium",
  };
  renderHook(() => useSessionBridge(deps as unknown as Parameters<typeof useSessionBridge>[0]));
});
afterEach(cleanup);

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

describe("a session that is listed but not in this window's memory", () => {
  it("takes a message: it's loaded from disk, not opened, and its turn runs after what it had", async () => {
    const out = await send.run({ session_id: "saved", message: "Continúa donde lo dejaste.", report_back: false }, { chat: "coord" });
    expect(out).toContain("Sent to saved");
    await settle();
    expect(openSession).toHaveBeenCalledWith(WS, "saved", false);
    expect(turns).toEqual(["saved"]);
    const messages = liveChats.current.find((c) => c.id === "saved")!.messages;
    expect(messages.map((m) => m.content)).toEqual(["before", expect.stringContaining("Continúa donde lo dejaste.")]);
    expect(lease.held).toBe(0);
  });

  it("is still refused when archived, in the cloud, deleted or unknown", async () => {
    for (const id of ["old", "sky", "left", "gone", "nobody"]) expect(await sessionBridge()!.send("coord", id, "hi"), id).toBe("missing");
    await settle();
    expect(turns).toEqual([]);
    expect(inMemory()).toEqual(["coord"]);
    // Only the one the list had took a look at the disk.
    expect(openSession.mock.calls.map((c) => c[1])).toEqual(["gone"]);
  });

  it("starts no second turn on one at work in another Nyxs", async () => {
    lease.elsewhere.add("saved");
    await expect(send.run({ session_id: "saved", message: "Continúa donde lo dejaste." }, { chat: "coord" })).rejects.toThrow("another Nyxs window");
    await settle();
    expect(turns).toEqual([]);
  });

  it("can be started by the room, renamed and archived", async () => {
    const b = sessionBridge()!;
    expect(b.reach!("saved")).toBe("idle");
    expect(b.reach!("old")).toBe("unreachable");
    expect(b.workspaceOf!("saved")).toBe(WS);
    expect(await b.rename("saved", "New")).toBe(true);
    expect(storage.renameSession).toHaveBeenCalledWith(WS, "saved", "New");
    expect(await b.archive("saved")).toBe(true);
    expect(storage.setSessionArchived).toHaveBeenCalledWith(WS, "saved", true, expect.any(Number));
    expect(refreshSessions).toHaveBeenCalledTimes(2);
    expect(await b.archive("sky")).toBe(false);
    expect(openSession).not.toHaveBeenCalled();
  });
});
