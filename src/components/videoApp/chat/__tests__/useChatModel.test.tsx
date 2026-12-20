// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ModelInfo } from "@/lib/models";

const model = (provider: ModelInfo["provider"], id: string, name: string): ModelInfo => ({ id, apiModel: id.split(":")[1] ?? id, name, description: "", provider });
const grok = model("grok-cli", "grok-cli:grok-4.7", "Grok 4.7");
const sonnet = model("anthropic", "anthropic:sonnet", "Sonnet");

const picked = vi.hoisted(() => ({ model: "grok-cli:grok-4.7", saved: [] as string[] }));
vi.mock("@/lib/settings", async (original) => ({
  ...(await original<typeof import("@/lib/settings")>()),
  // A user whose models are an agent with its own CLI and an API model, the agent picked in Nyxs.
  loadSettings: () => ({
    "grok-cli": { apiKey: "cli", models: [grok], enabled: [grok.id] },
    anthropic: { apiKey: "sk", models: [sonnet], enabled: [sonnet.id] },
  }),
  loadSelectedModel: () => picked.model,
  saveSelectedModel: (id: string) => picked.saved.push(id),
}));

const { useChatModel } = await import("../useChatModel");

describe("the video chat's model chip", () => {
  it("offers the models Nyxs' picker offers, agents with their own CLI too, and starts on Nyxs' pick", () => {
    const { result } = renderHook(() => useChatModel(undefined, undefined));
    expect(result.current.models.map((m) => m.name)).toEqual(expect.arrayContaining(["Grok 4.7", "Sonnet"]));
    expect(result.current.selectedModel).toBe(grok.id);
  });

  it("shows the chat's own model, and a pick here is Nyxs' pick too", () => {
    const { result } = renderHook(() => useChatModel(sonnet.id, "high"));
    expect(result.current.selectedModel).toBe(sonnet.id);
    act(() => result.current.onModelChange(grok.id));
    expect(result.current.selectedModel).toBe(grok.id);
    expect(picked.saved).toEqual([grok.id]);
  });
});
