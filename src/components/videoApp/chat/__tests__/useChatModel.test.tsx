// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ModelInfo } from "@/lib/models";

const model = (provider: ModelInfo["provider"], id: string, name: string): ModelInfo => ({ id, apiModel: id.split(":")[1] ?? id, name, description: "", provider });
const grok = model("grok-cli", "grok-cli:grok-4.7", "Grok 4.7");
const sonnet = model("anthropic", "anthropic:sonnet", "Sonnet");
const haiku = model("anthropic", "anthropic:haiku", "Haiku");

const picked = vi.hoisted(() => ({ model: "grok-cli:grok-4.7", saved: [] as string[] }));
vi.mock("@/lib/settings", async (original) => {
  const real = await original<typeof import("@/lib/settings")>();
  return {
    ...real,
    // A user whose models are an agent with its own CLI and an API model, the agent picked in Nyxs.
    loadSettings: () => ({
      ...real.loadSettings(),
      "grok-cli": { apiKey: "cli", models: [grok], enabled: [grok.id] },
      anthropic: { apiKey: "sk", models: [sonnet, haiku], enabled: [sonnet.id] },
    }),
    loadSelectedModel: () => picked.model,
    saveSelectedModel: (id: string) => picked.saved.push(id),
    saveSettings: () => undefined,
  };
});
// Opening "Manage models" reads each provider's list again: here, the lists stay as they are.
vi.mock("@/lib/refreshModels", () => ({ refreshProviderModels: async () => undefined }));

const { useChatModel } = await import("../useChatModel");
const { openVideoManageModels } = await import("../modelDialogs");
const { VideoModelDialogs } = await import("../VideoModelDialogs");
const { getTranslations } = await import("@/lib/i18n");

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

  it("switches a model on from Nyxs Video's own Manage models, and the chat's menu lists it at once", async () => {
    const { result } = renderHook(() => useChatModel(undefined, undefined));
    expect(result.current.models.map((m) => m.name)).not.toContain("Haiku");
    render(<VideoModelDialogs />);
    act(() => openVideoManageModels());
    const tm = getTranslations("en-US").models;
    // The dialog's own chunk loads on this first open, which takes longer on a busy computer.
    fireEvent.click(await screen.findByRole("tab", { name: "Anthropic" }, { timeout: 10_000 }));
    fireEvent.click(screen.getByRole("switch", { name: `${tm.enable} Haiku` }));
    expect(result.current.models.map((m) => m.name)).toContain("Haiku");
  });
});
