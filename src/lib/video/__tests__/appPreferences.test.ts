// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const user = vi.hoisted(() => ({ value: {} as Record<string, unknown>, writes: [] as unknown[] }));
vi.mock("@/lib/settingsRuntime", () => ({
  getMergedSnapshot: () => user.value,
  getSettingsForSource: async () => user.value,
  subscribeSettings: () => () => {},
  updateSettingsForSource: async (_source: string, patch: Record<string, unknown>) => {
    user.writes.push(patch);
    user.value = { ...user.value, ...patch };
    return user.value;
  },
}));

const general = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/lib/globalConfig", () => ({
  loadGlobalConfig: async () => ({ general: general.value }),
  updateGeneralPreferences: async (patch: Record<string, unknown>) => void (general.value = { ...general.value, ...patch }),
}));

const { PREFERENCE_COMMANDS } = await import("../appPreferences");
const { settingsPatch } = await import("../settingsCommands");
const { getVideoSettings, resetVideoSettingsForTests, setVideoSettings } = await import("../videoSettings");
const { getAppearance } = await import("@/lib/appearance");
const { getThemePreference } = await import("@/lib/theme");
const { CUSTOM_THEMES, getCustomTheme, setCustomTheme } = await import("@/themes");

const run = (id: string, input: Record<string, unknown> = {}) => PREFERENCE_COMMANDS.find((c) => c.id === id)!.run!({ input } as never);

beforeEach(() => {
  localStorage.clear();
  resetVideoSettingsForTests();
  user.value = {};
  user.writes = [];
  general.value = {};
  setCustomTheme(null);
});

describe("the agent's way into the app's own preferences", () => {
  it("names in its arguments everything it reads", async () => {
    const told = Object.keys(JSON.parse(await run("preferences.read")) as object);
    const { args } = PREFERENCE_COMMANDS.find((c) => c.id === "preferences.set")!;
    expect(told.filter((key) => !args.includes(`${key}?`))).toEqual(["permission_mode"]);
  });

  it("changes them where the Settings pages do", async () => {
    const answer = await run("preferences.set", { theme: "light", chat_text_size: "large", scroll_on_send: false, keep_awake: true, error_reports: false });
    expect(getThemePreference()).toBe("light");
    expect(getAppearance()).toMatchObject({ transcriptTextSize: "large", scrollOnSend: false });
    expect(user.writes).toEqual([{ desktop: { keepAwake: true }, privacy: { errorReports: false } }]);
    expect(JSON.parse(answer.slice(answer.indexOf("{")))).toMatchObject({ theme: "light", chat_text_size: "large", keep_awake: true, error_reports: false });
  });

  it("leaves the theme with a picture when a plain one is asked for, as the page does", async () => {
    await run("preferences.set", { picture_theme: CUSTOM_THEMES[0].id });
    expect(getCustomTheme()?.id).toBe(CUSTOM_THEMES[0].id);
    await run("preferences.set", { theme: "dark" });
    expect(getCustomTheme()).toBeNull();
  });

  it("changes the notifications, the instructions and the dictation, and says so back", async () => {
    const said = await run("preferences.set", { notify_done: false, notify_question: "badge", instructions: "Speak Spanish", dictation_language: "es", enter_newline: true });
    expect(user.writes).toEqual([{ enterNewline: true, voice: { dictationLanguage: "es" } }]);
    expect(general.value).toMatchObject({ customInstructions: "Speak Spanish", notifications: { responseCompletions: false }, notificationLevels: { question: "badge" } });
    expect(JSON.parse(said.slice(said.indexOf("{")))).toMatchObject({ notify_done: false, notify_question: "badge", notify_permission: "banner", instructions: "Speak Spanish", dictation_language: "es", enter_newline: true });
    await expect(run("preferences.set", { dictation_language: "klingon" })).rejects.toThrow(/dictation_language must be one of/);
  });

  it("reads the permission mode, and refuses to give itself another", async () => {
    setVideoSettings({ permissionMode: "ask" });
    expect(JSON.parse(await run("preferences.read"))).toMatchObject({ permission_mode: "ask" });
    await expect(run("preferences.set", { chat_text_size: "large", permission_mode: "skip" })).rejects.toThrow(/Only the user/);
    expect(() => settingsPatch({ permission_mode: "skip" })).toThrow(/Unknown settings/);
    expect(getVideoSettings().permissionMode).toBe("ask");
    expect(user.writes).toEqual([]);
    expect(getAppearance().transcriptTextSize).toBe("medium");
  });

  it("changes nothing when one of them is wrong", async () => {
    await expect(run("preferences.set", { chat_text_size: "large", theme: "sepia" })).rejects.toThrow(/theme must be one of/);
    await expect(run("preferences.set", { chat_text_size: "large", api_key: "x" })).rejects.toThrow(/Unknown preferences: api_key/);
    await expect(run("preferences.set")).rejects.toThrow(/at least one/);
    expect(getAppearance().transcriptTextSize).toBe("medium");
    expect(user.writes).toEqual([]);
  });
});
