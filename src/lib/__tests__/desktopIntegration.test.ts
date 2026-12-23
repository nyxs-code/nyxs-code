// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ video: false, invoked: [] as string[], listeners: {} as Record<string, () => void>, quits: [] as unknown[] }));
(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
vi.mock("@/lib/appKind", () => ({ isVideoApp: () => h.video }));
vi.mock("@/lib/ipc", () => ({ invoke: async (cmd: string) => void h.invoked.push(cmd) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, run: () => void) => {
    h.listeners[name] = run;
    return () => undefined;
  },
}));
vi.mock("@/lib/settingsRuntime", () => ({ getMergedSettings: async () => ({}), getMergedSnapshot: () => ({}), subscribeSettings: () => () => {}, updateSettingsForSource: async () => ({}) }));
vi.mock("@/lib/desktopSettings", async (original) => ({
  ...(await original<typeof import("@/lib/desktopSettings")>()),
  quitApp: async (o?: unknown) => void h.quits.push(o),
}));

const { installDesktopIntegration } = await import("@/lib/desktopIntegration");

beforeEach(() => {
  Object.assign(h, { video: false, invoked: [], listeners: {}, quits: [] });
});

describe("each app with the system", () => {
  it("gives Nyxs Code its tray and Quick Entry, and Nyxs Video only the computer awake", async () => {
    const stop = installDesktopIntegration();
    await vi.waitFor(() => expect(h.invoked).toContain("quick_shortcut_set"));
    expect(h.invoked).toEqual(expect.arrayContaining(["app_working_set", "keep_awake_set", "tray_set"]));
    stop();

    h.invoked = [];
    h.video = true;
    const stopVideo = installDesktopIntegration();
    await vi.waitFor(() => expect(h.invoked).toContain("keep_awake_set"));
    expect(h.invoked).not.toContain("tray_set");
    expect(h.invoked).not.toContain("quick_shortcut_set");
    stopVideo();
  });

  it("closes without asking when the other app updates, and asking from the tray", async () => {
    const stop = installDesktopIntegration();
    await vi.waitFor(() => expect(Object.keys(h.listeners).sort()).toEqual(["app:quit-for-update", "tray:quit"]));
    h.listeners["app:quit-for-update"]();
    h.listeners["tray:quit"]();
    expect(h.quits).toEqual([{ agreed: true }, undefined]);
    stop();
  });
});
