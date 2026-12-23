// The agent's way into the pages of Settings that every app has (Appearance, Privacy, Desktop app)
// and the language of the account menu: `preferences.read` and `preferences.set` of the editor tool.
// They change Nyxs Video's own copy; Nyxs Code keeps its own. Accounts, keys and the profile are
// the user's to put in.

import { getAppearance, setAppearance, type AppearancePrefs } from "@/lib/appearance";
import { DEFAULT_SETTINGS } from "@/lib/configSchema";
import { keepAwakeEnabled } from "@/lib/desktopSettings";
import { DICTATION_LANGUAGES, type VoiceSettings } from "@/lib/capabilitySettings";
import { loadGlobalConfig, updateGeneralPreferences, type GeneralPreferences } from "@/lib/globalConfig";
import type { MemorySettings } from "@/lib/memorySettings";
import { notificationEnabledIn, notificationLevelIn, resolveNotificationSound, type LevelKind, type NotificationKind, type NotificationLevel } from "@/lib/notificationPrefs";
import { NOTIFICATION_SOUND_IDS } from "@/lib/notificationSounds";
import { MAX_INSTRUCTIONS } from "@/lib/prompts/userProfile";
import { getLanguage, LANGUAGES, setLanguage, type LangCode } from "@/lib/i18n";
import { privacySettings, type PrivacySettings } from "@/lib/privacySettings";
import { getSettingsForSource, updateSettingsForSource } from "@/lib/settingsRuntime";
import { getThemePreference, setThemePreference, THEME_ORDER, type ThemePreference } from "@/lib/theme";
import { CUSTOM_THEMES, getCustomTheme, setCustomTheme, type CustomThemeId } from "@/themes";
import { VideoToolError } from "./agentEdits";
import type { EditorCommand } from "./commands";
import { getVideoSettings } from "./videoSettings";

const LANGUAGE_CODES = LANGUAGES.map((l) => l.code as LangCode);
const PICTURE_THEMES = CUSTOM_THEMES.map((t) => t.id);

/** The appearance's choices, by the name the agent gives them. */
const LOOKS = {
  interface_font: { key: "interfaceFont", values: ["sans", "system"] },
  response_font: { key: "responseFont", values: ["default", "serif", "mono"] },
  chat_text_size: { key: "transcriptTextSize", values: ["small", "medium", "large"] },
  reduce_motion: { key: "reduceMotion", values: ["system", "on", "off"] },
  contrast: { key: "contrast", values: ["system", "increased"] },
  scroll_on_send: { key: "scrollOnSend", values: [true, false] },
  flash_taskbar: { key: "requestAttention", values: [true, false] },
} as const satisfies Record<string, { key: keyof AppearancePrefs; values: readonly (string | boolean)[] }>;

/** What may go to the Nyxs service, as Settings › Privacy has it. */
const PRIVACY = {
  chat_titles: "chatTitles",
  image_descriptions: "imageDescriptions",
  device_details: "deviceDetails",
  error_reports: "errorReports",
} as const satisfies Record<string, keyof PrivacySettings>;

/** Settings › Notifications: which events notify, and how those that wait for the user do. */
const NOTIFY = { notify_done: "responseCompletions", notify_other_chats: "otherSessions" } as const satisfies Record<string, NotificationKind>;
const NOTIFY_LEVEL = { notify_permission: "permission", notify_question: "question" } as const satisfies Record<string, LevelKind>;
const LEVELS: readonly NotificationLevel[] = ["off", "badge", "banner"];
const DICTATION = ["auto", ...DICTATION_LANGUAGES];

/** What it reads and can't change: what it may do without asking is only the user's to say. */
const USERS_ALONE = ["permission_mode"];

async function described(): Promise<Record<string, unknown>> {
  const look = getAppearance();
  const user = (await getSettingsForSource("user").catch(() => ({}))) as { promptSuggestions?: boolean; enterNewline?: boolean; voice?: VoiceSettings; memory?: MemorySettings };
  const general = (await loadGlobalConfig()).general ?? {};
  const privacy = await privacySettings();
  const names = <K extends string>(list: Record<K, unknown>) => Object.keys(list) as K[];
  return {
    permission_mode: getVideoSettings().permissionMode,
    language: getLanguage(),
    theme: getThemePreference(),
    picture_theme: getCustomTheme()?.id ?? null,
    ...Object.fromEntries(names(LOOKS).map((name) => [name, look[LOOKS[name].key]])),
    keep_awake: keepAwakeEnabled(),
    prompt_suggestions: user.promptSuggestions ?? DEFAULT_SETTINGS.promptSuggestions,
    ...Object.fromEntries(names(PRIVACY).map((name) => [name, privacy[PRIVACY[name]]])),
    enter_newline: user.enterNewline ?? false,
    dictation_language: user.voice?.dictationLanguage ?? "auto",
    offer_to_save_memory: user.memory?.offerToSave ?? true,
    instructions: general.customInstructions ?? "",
    ...Object.fromEntries(names(NOTIFY).map((name) => [name, notificationEnabledIn(general, NOTIFY[name])])),
    ...Object.fromEntries(names(NOTIFY_LEVEL).map((name) => [name, notificationLevelIn(general, NOTIFY_LEVEL[name])])),
    notification_sound: resolveNotificationSound(general.notificationSound),
  };
}

function pick<T>(name: string, value: unknown, list: readonly T[]): T {
  if (!list.includes(value as T)) throw new VideoToolError(`${name} must be one of ${list.map((v) => JSON.stringify(v)).join(", ")}, got ${JSON.stringify(value)}.`);
  return value as T;
}

const ON_OFF = [true, false] as const;

/** What to do for each field, all checked before any of it is done: a wrong one changes nothing. */
function changesFor(input: Record<string, unknown>): (() => unknown)[] {
  const theirs = Object.keys(input).filter((name) => USERS_ALONE.includes(name));
  if (theirs.length) throw new VideoToolError(`Only the user changes ${theirs.join(" and ")}, in Settings › Editor: app.settings with page "editor" opens it.`);
  const todo: (() => unknown)[] = [];
  const look: Partial<Record<keyof AppearancePrefs, unknown>> = {};
  const user: Record<string, unknown> = {};
  const privacy: Partial<PrivacySettings> = {};
  const general: Partial<GeneralPreferences> = {};
  const unknown: string[] = [];
  for (const [name, value] of Object.entries(input)) {
    if (name in LOOKS) {
      const { key, values } = LOOKS[name as keyof typeof LOOKS];
      look[key] = pick<string | boolean>(name, value, values);
    } else if (name in PRIVACY) privacy[PRIVACY[name as keyof typeof PRIVACY]] = pick(name, value, ON_OFF);
    else if (name in NOTIFY) general.notifications = { ...general.notifications, [NOTIFY[name as keyof typeof NOTIFY]]: pick(name, value, ON_OFF) };
    else if (name in NOTIFY_LEVEL) general.notificationLevels = { ...general.notificationLevels, [NOTIFY_LEVEL[name as keyof typeof NOTIFY_LEVEL]]: pick(name, value, LEVELS) };
    else if (name === "notification_sound") general.notificationSound = pick<string>(name, value, NOTIFICATION_SOUND_IDS);
    else if (name === "instructions") {
      if (typeof value !== "string" || value.length > MAX_INSTRUCTIONS) throw new VideoToolError(`instructions must be a text of up to ${MAX_INSTRUCTIONS} characters.`);
      general.customInstructions = value;
    } else if (name === "enter_newline") user.enterNewline = pick(name, value, ON_OFF);
    else if (name === "offer_to_save_memory") user.memory = { offerToSave: pick(name, value, ON_OFF) };
    else if (name === "dictation_language") user.voice = { dictationLanguage: pick<string>(name, value, DICTATION) };
    else if (name === "prompt_suggestions") user.promptSuggestions = pick(name, value, ON_OFF);
    else if (name === "keep_awake") user.desktop = { keepAwake: pick(name, value, ON_OFF) };
    else if (name === "language") {
      const code = pick<LangCode>(name, value, LANGUAGE_CODES);
      user.language = code;
      todo.push(() => setLanguage(code));
    } else if (name === "theme") {
      const theme = pick<ThemePreference>(name, value, THEME_ORDER);
      // A picture fixes its own mode: choosing a plain theme leaves it, as in Settings.
      todo.push(() => {
        if (input.picture_theme === undefined) setCustomTheme(null);
        setThemePreference(theme);
      });
    } else if (name === "picture_theme") {
      const id = value === null ? null : pick<CustomThemeId>(name, value, PICTURE_THEMES);
      todo.push(() => setCustomTheme(id));
    } else unknown.push(name);
  }
  if (unknown.length) throw new VideoToolError(`Unknown preferences: ${unknown.join(", ")}. preferences.read lists them.`);
  if (Object.keys(look).length) todo.push(() => setAppearance(look as Partial<AppearancePrefs>));
  if (Object.keys(privacy).length) user.privacy = privacy;
  if (Object.keys(user).length) todo.push(() => updateSettingsForSource("user", user as Parameters<typeof updateSettingsForSource>[1]));
  if (Object.keys(general).length) todo.push(() => updateGeneralPreferences(general));
  return todo;
}

const oneOf = (values: readonly (string | boolean)[]) => (values.every((v) => typeof v === "boolean") ? "" : `: ${values.map((v) => JSON.stringify(v)).join("|")}`);

export const PREFERENCE_COMMANDS: EditorCommand[] = [
  {
    id: "preferences.read",
    group: "settings",
    title: "Read the app's own preferences: language, theme, fonts, accessibility, keeping the computer awake, what goes to the Nyxs service, the user's instructions, notifications, dictation and the permission mode you work in.",
    args: "{}",
    readOnly: true,
    run: async () => JSON.stringify(await described(), null, 2),
  },
  {
    id: "preferences.set",
    group: "settings",
    title:
      "Change the app's own preferences, only when the user asks. picture_theme is one of the themes with a picture, or null for none. Connecting providers, the account, the dictation shortcut and the permission mode are the user's, in app.settings.",
    args: `{language?${oneOf(LANGUAGE_CODES)}, theme?${oneOf(THEME_ORDER)}, picture_theme?${oneOf(PICTURE_THEMES)}|null, ${Object.entries(LOOKS)
      .map(([name, { values }]) => `${name}?${oneOf(values)}`)
      .join(", ")}, keep_awake?, prompt_suggestions?, enter_newline?, dictation_language?: "auto"|language code, offer_to_save_memory?, instructions?: string, ${Object.keys(NOTIFY).map((name) => `${name}?`).join(", ")}, ${Object.keys(NOTIFY_LEVEL).map((name) => `${name}?${oneOf(LEVELS)}`).join(", ")}, notification_sound?${oneOf(NOTIFICATION_SOUND_IDS)}, ${Object.keys(PRIVACY).map((name) => `${name}?`).join(", ")}}`,
    readOnly: false,
    run: async ({ input }) => {
      const todo = changesFor(input);
      if (!todo.length) throw new VideoToolError("Pass at least one preference to change; preferences.read lists them.");
      for (const change of todo) await change();
      return `Preferences now:\n${JSON.stringify(await described(), null, 2)}`;
    },
  },
];
