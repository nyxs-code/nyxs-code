// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/secureStore", () => ({
  providerSecretAccount: (id: string, uid?: string | null) => `${uid ?? ""}:${id}`,
  getSecret: async () => null,
  getSecrets: async (as: string[]) => as.map(() => null),
  setSecret: async () => undefined,
  deleteSecret: async () => undefined,
}));
vi.mock("@/lib/auth", () => ({ getToken: async () => "tok", getCurrentUserId: () => "7" }));
vi.mock("@/lib/cloud/keyLedger", () => ({ noteKeyChange: () => undefined }));

const { hydrateProviderKeys } = await import("@/lib/settings");
const { resetWindowSettingsForTests, setWindowSettings, useWindowSettings } = await import("@/lib/windowSettings");

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem("optimicer.providers.adopted.v1", "1");
  resetWindowSettingsForTests();
  await hydrateProviderKeys({ tokenRead: true });
});

describe("Nyxs Video's provider settings", () => {
  it("are one copy: changed in one place, every menu sees it, and it's saved", () => {
    const a = renderHook(() => useWindowSettings());
    const b = renderHook(() => useWindowSettings());
    act(() => setWindowSettings((prev) => ({ ...prev, grok: { ...prev.grok, apiKey: "xai", enabled: ["grok:4"] } })));
    expect(a.result.current[0].grok.enabled).toEqual(["grok:4"]);
    expect(b.result.current[0].grok.apiKey).toBe("xai");
    const saved = JSON.parse(localStorage.getItem("optimicer.settings.v1::7")!) as Record<string, { enabled?: string[]; apiKey?: string }>;
    expect(saved.grok.enabled).toEqual(["grok:4"]);
    // The key goes to the keychain, never here.
    expect(saved.grok.apiKey).toBeUndefined();
    a.unmount();
    b.unmount();
  });
});
