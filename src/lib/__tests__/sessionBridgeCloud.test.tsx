// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Chat } from "@/lib/chatStore";
import type { Settings } from "@/lib/settings";

// A session created in a folder of the cloud computer works there, never on this PC.

const storage = vi.hoisted(() => ({ saveSession: vi.fn(async () => undefined) }));
vi.mock("@/lib/sessionStorage", async (original) => ({ ...(await original<typeof import("@/lib/sessionStorage")>()), ...storage }));

import { holdSession } from "@/lib/cloud/away";
import { sessionBridge } from "@/lib/sessionBridge";
import { useSessionBridge } from "@/lib/useSessionBridge";

const FOLDER = "cloud://home/nyxs/projects/app";
const MODEL = { id: "anthropic:opus", apiModel: "opus", name: "Opus", description: "", provider: "anthropic" };
const settings = { anthropic: { apiKey: "k", models: [MODEL], enabled: [MODEL.id] } } as unknown as Settings;
const streamAssistantTurn = vi.fn();
const setChats = vi.fn();
const startCloudSession = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  const chats: Chat[] = [{ id: "parent", title: "Parent", messages: [], workspace: FOLDER, model: MODEL.id, effort: "low" }];
  const deps = {
    chats, sessions: [], setChats, settings, streamAssistantTurn, startCloudSession, effectiveModel: MODEL.id, effort: () => "high", refreshSessions: vi.fn(), buildChatHistory: vi.fn(),
    liveChatsRef: { current: chats }, hydratedRef: { current: new Set() }, abortControllers: { current: new Map() }, turnsDone: { current: new Map() }, workspace: FOLDER,
  };
  renderHook(() => useSessionBridge(deps as unknown as Parameters<typeof useSessionBridge>[0]));
});
afterEach(cleanup);

const nothingHere = () => {
  for (const local of [streamAssistantTurn, setChats, storage.saveSession]) expect(local).not.toHaveBeenCalled();
};

it("creates it in the cloud, with the model and effort it would have here", async () => {
  startCloudSession.mockResolvedValue({ id: "there" });
  const made = await sessionBridge()!.create("parent", { title: "Child", message: "Do it", reportBack: true });
  expect(made).toEqual({ id: "there", model: "Opus", effort: "low", cloud: true });
  expect(startCloudSession).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("Do it"), model: MODEL.id, effort: "low" }), FOLDER);
  nothingHere();
});

it("says why the cloud didn't take it", async () => {
  startCloudSession.mockResolvedValue({ refused: "no" });
  expect(await sessionBridge()!.create(undefined, { title: "x", message: "y", reportBack: false })).toEqual({ refused: "no" });
  nothingHere();
});

it("takes no message for a session on its way to the cloud, where it would be left behind", async () => {
  const release = holdSession("parent");
  expect(await sessionBridge()!.send(undefined, "parent", "sigue")).toBe("missing");
  release();
  nothingHere();
});

it("refuses the ones that need to be here: a voice call's and a project's thread", async () => {
  expect(await sessionBridge()!.create(undefined, { title: "x", message: "", reportBack: false, empty: true })).toBe("cloud-folder");
  expect(await sessionBridge()!.create("parent", { title: "x", message: "y", reportBack: false, prepare: async () => ({}) })).toBe("cloud-folder");
  expect(startCloudSession).not.toHaveBeenCalled();
  nothingHere();
});
