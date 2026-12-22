// @vitest-environment jsdom
import { useState } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ModelInfo } from "@/lib/models";
import type { Settings } from "@/lib/settings";

const opus = (name: string): ModelInfo => ({ id: "claude-code:opus", apiModel: "opus", name, description: "Claude Code", provider: "claude-code" });

const fake = vi.hoisted(() => ({ version: "Opus 5.5", updated: new Set<() => void>() }));

vi.mock("@/lib/claudeCode", () => ({
  fetchClaudeCodeModels: async () => [opus(fake.version)],
  startClaudeCodeMaintenance: () => () => {},
  onClaudeCodeUpdated: (listener: () => void) => {
    fake.updated.add(listener);
    return () => fake.updated.delete(listener);
  },
}));
vi.mock("@/lib/codexUpdate", () => ({ startCodexMaintenance: () => () => {} }));
vi.mock("@/lib/mcpBridge", () => ({ listenForRequests: () => {}, startMcpBridge: async () => {} }));
vi.mock("@/lib/modelBasics", () => ({ warmModelRegistry: async () => {} }));
vi.mock("@/lib/nyxsProvider", () => ({ useNyxsModel: () => {} }));
vi.mock("@/lib/providerModels", () => ({ fetchProviderModelsWithRetry: async () => [] }));
vi.mock("@/lib/settings", () => ({ saveSettings: () => {} }));
vi.mock("@/lib/settingsSync", () => ({ syncSettingsAcrossWindows: () => () => {} }));
vi.mock("@/lib/splash", () => ({
  afterStartup: (run: () => void) => {
    run();
    return () => {};
  },
}));

const { useProviderModels } = await import("@/lib/useProviderModels");

describe("Claude Code's model list", () => {
  it("is read again when the CLI is updated while the app runs", async () => {
    const start = { "claude-code": { apiKey: "subscription", models: [opus("Opus 5")], enabled: ["claude-code:opus"] } } as unknown as Settings;
    const { result, unmount } = renderHook(() => {
      const [settings, setSettings] = useState(start);
      useProviderModels(settings, setSettings);
      return settings["claude-code"];
    });
    await waitFor(() => expect(result.current.models?.[0].name).toBe("Opus 5.5"));

    fake.version = "Opus 5.6";
    act(() => fake.updated.forEach((listener) => listener()));
    await waitFor(() => expect(result.current.models?.[0].name).toBe("Opus 5.6"));
    expect(result.current.enabled).toEqual(["claude-code:opus"]);

    unmount();
    expect(fake.updated.size).toBe(0);
  });
});
