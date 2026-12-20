import { afterEach, describe, expect, it, vi } from "vitest";

const turn = vi.hoisted(() => ({ run: async () => "" as string }));
vi.mock("@/lib/agentTurn", () => ({ runAgentTurn: () => turn.run(), defaultAgentTurnDeps: () => ({}) }));

import { streamChat } from "@/lib/ai";
import { resetVideoChatsForTests, videoChatModel, workspaceOfVideoChat } from "@/lib/video/videoChats";

const MODEL = "anthropic:claude-sonnet-4-5";
const settings = { anthropic: { apiKey: "k", models: [{ id: MODEL, provider: "anthropic", apiModel: "claude-sonnet-4-5", name: "Sonnet" }] } };
const chat = () => streamChat({ modelId: MODEL, settings, sessionKey: "headless-1", workspace: "/w", history: [], onChunk: () => undefined } as never);

afterEach(resetVideoChatsForTests);

describe("streamChat", () => {
  // A headless run and a cloud turn have no window, so nothing else tells the tools.
  it("tells the tools which model and folder it works with while the turn lasts", async () => {
    let seen: unknown;
    turn.run = async () => {
      seen = [videoChatModel("headless-1")?.modelId, workspaceOfVideoChat("headless-1")];
      return "";
    };
    await chat();
    expect(seen).toEqual([MODEL, "/w"]);
    expect(workspaceOfVideoChat("headless-1")).toBeUndefined();
    expect(videoChatModel("headless-1")).toBeNull();
  });

  it("forgets it when the turn fails", async () => {
    turn.run = () => Promise.reject(new Error("x"));
    await expect(chat()).rejects.toThrow("x");
    expect(videoChatModel("headless-1")).toBeNull();
  });
});
