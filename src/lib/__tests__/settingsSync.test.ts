// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  // Only the mocked events and keychain below answer: nothing else here talks to a backend.
  (window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__ = {};
  return {
    label: "video",
    secrets: new Map<string, string>(),
    /** Each event this window emitted, with the OpenAI key the keychain held at that moment. */
    emitted: [] as { event: string; payload: unknown; keyThen?: string }[],
    listeners: new Map<string, Set<(e: { payload: unknown }) => void>>(),
  };
});

vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(async (event: string, payload: unknown) => void h.emitted.push({ event, payload, keyThen: h.secrets.get("7:openai") })),
  listen: vi.fn(async (event: string, fn: (e: { payload: unknown }) => void) => {
    let set = h.listeners.get(event);
    if (!set) h.listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: h.label }) }));
vi.mock("@/lib/secureStore", () => ({
  providerSecretAccount: (id: string, uid?: string | null) => `${uid ?? ""}:${id}`,
  getSecret: async (a: string) => h.secrets.get(a) ?? null,
  getSecrets: async (as: string[]) => as.map((a) => h.secrets.get(a) ?? null),
  // The keychain answers a moment later, as the real one does.
  setSecret: async (a: string, v: string) => {
    await new Promise((r) => setTimeout(r, 5));
    if (v) h.secrets.set(a, v);
    else h.secrets.delete(a);
  },
  deleteSecret: async (a: string) => void h.secrets.delete(a),
}));
vi.mock("@/lib/auth", () => ({ getToken: async () => "tok", getCurrentUserId: () => "7" }));
vi.mock("@/lib/cloud/keyLedger", () => ({ noteKeyChange: () => undefined }));

const { hydrateProviderKeys, loadSettings, saveSettings } = await import("@/lib/settings");
const { SETTINGS_SAVED_EVENT, syncSettingsAcrossWindows } = await import("@/lib/settingsSync");
const { resetWindowSettingsForTests, setWindowSettings, useWindowSettings } = await import("@/lib/windowSettings");

const saved = () => h.emitted.filter((e) => e.event === SETTINGS_SAVED_EVENT);
const fromWindow = (from: string) => act(async () => {
  for (const fn of h.listeners.get(SETTINGS_SAVED_EVENT) ?? []) fn({ payload: { from } });
  await new Promise((r) => setTimeout(r, 0));
});

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem("optimicer.providers.adopted.v1", "1");
  h.secrets.clear();
  h.emitted = [];
  h.listeners.clear();
  resetWindowSettingsForTests();
  await hydrateProviderKeys({ tokenRead: true });
});
afterEach(() => vi.clearAllMocks());

describe("provider settings shared by the app's windows", () => {
  it("tells the others of a save that changed something, once its key is in the keychain, and of no other", async () => {
    const stop = syncSettingsAcrossWindows(() => undefined);
    const settings = loadSettings();
    saveSettings(settings);
    await waitFor(() => expect(saved()).toHaveLength(1));
    // What is already stored, saved again (a window that just read it): nobody hears of it.
    saveSettings(loadSettings());
    saveSettings(settings);
    await new Promise((r) => setTimeout(r, 20));
    expect(saved()).toHaveLength(1);
    saveSettings({ ...settings, openai: { ...settings.openai, apiKey: "sk-new", enabled: ["openai:gpt"] } });
    await waitFor(() => expect(saved()).toHaveLength(2));
    expect(saved()[1]).toMatchObject({ payload: { from: "video" }, keyThen: "sk-new" });
    stop();
  });

  it("reads what another window saved, its keys too, and not its own news", async () => {
    const apply = vi.fn();
    const stop = syncSettingsAcrossWindows(apply);
    // Nyxs' window connects Anthropic and switches a model on.
    h.secrets.set("7:anthropic", "sk-ant");
    localStorage.setItem("optimicer.settings.v1::7", JSON.stringify({ anthropic: { models: [], enabled: ["anthropic:opus"] } }));
    await fromWindow("video");
    expect(apply).not.toHaveBeenCalled();
    await fromWindow("main");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0][0].anthropic).toMatchObject({ apiKey: "sk-ant", enabled: ["anthropic:opus"] });
    stop();
  });

  it("keeps one copy for the video window: changed there, every menu sees it, and so does Nyxs", async () => {
    const a = renderHook(() => useWindowSettings());
    const b = renderHook(() => useWindowSettings());
    act(() => setWindowSettings((prev) => ({ ...prev, grok: { ...prev.grok, apiKey: "xai", enabled: ["grok:4"] } })));
    expect(a.result.current[0].grok.enabled).toEqual(["grok:4"]);
    expect(b.result.current[0].grok.apiKey).toBe("xai");
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(JSON.parse(localStorage.getItem("optimicer.settings.v1::7")!).grok.enabled).toEqual(["grok:4"]);
    // Nyxs switches it off: the window's menus follow.
    localStorage.setItem("optimicer.settings.v1::7", JSON.stringify({ ...JSON.parse(localStorage.getItem("optimicer.settings.v1::7")!), grok: { enabled: [] } }));
    await fromWindow("main");
    expect(a.result.current[0].grok.enabled).toEqual([]);
    a.unmount();
    b.unmount();
  });
});
