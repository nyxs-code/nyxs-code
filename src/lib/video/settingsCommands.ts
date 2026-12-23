// The agent's way into the pages of Settings about videos (the editor tool's `settings.*` commands):
// what they show, read and changed with the same store, so both end the same. The app's own
// preferences are in appPreferences.ts.

import { VideoToolError } from "./agentEdits";
import { PREFERENCE_COMMANDS } from "./appPreferences";
import { CAPTION_STYLE_IDS } from "./captionStyles";
import type { EditorCommand } from "./commands";
import { lightCopiesEnabled, setLightCopiesEnabled } from "./lightCopies";
import { timelineActions } from "./timelineStore";
import { TRACK_SIZES } from "./trackHeights";
import { DEFAULT_VIDEO_SETTINGS, EXPORT_FORMATS, EXPORT_QUALITIES, EXPORT_SCALES, getVideoSettings, setVideoSettings, type VideoSettings } from "./videoSettings";

/** The settings as the agent writes them: snake_case, one level. */
function described(s: VideoSettings, light = lightCopiesEnabled()): Record<string, unknown> {
  return {
    snapping: s.snapping,
    track_size: s.trackSize.toUpperCase(),
    safe_areas: s.safeAreas,
    light_copies: light,
    export_format: s.exportFormat,
    export_quality: s.exportQuality,
    export_scale: s.exportScale,
    export_audio: s.exportAudio,
    export_normalize: s.exportNormalize,
    export_folder: s.exportFolder,
    export_gpu: s.exportGpu,
    export_reveal: s.exportReveal,
    caption_style: s.captionStyle,
    subtitle_language: s.subtitleLanguage,
    record_silence: s.record.silence,
    record_countdown: s.record.countdown,
    record_mic: s.record.mic,
    record_system: s.record.system,
  };
}

function bool(input: Record<string, unknown>, key: string): boolean | undefined {
  const v = input[key];
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw new VideoToolError(`${key} must be true or false, got ${JSON.stringify(v)}.`);
  return v;
}

function oneOf<T>(input: Record<string, unknown>, key: string, list: readonly T[], read: (v: unknown) => unknown = (v) => v): T | undefined {
  const v = input[key];
  if (v === undefined) return undefined;
  const value = read(v) as T;
  if (!list.includes(value)) throw new VideoToolError(`${key} must be one of ${list.join(", ")}, got ${JSON.stringify(v)}.`);
  return value;
}

const KNOWN = Object.keys(described(DEFAULT_VIDEO_SETTINGS, true));

/** What `settings.set` changes, from what the agent wrote; anything wrong stops the whole change. */
export function settingsPatch(input: Record<string, unknown>): { patch: Partial<VideoSettings>; lightCopies?: boolean } {
  const unknown = Object.keys(input).filter((k) => !KNOWN.includes(k));
  if (unknown.length) throw new VideoToolError(`Unknown settings: ${unknown.join(", ")}. They are ${KNOWN.join(", ")}.`);
  const s = getVideoSettings();
  const patch: Partial<VideoSettings> = {};
  const put = <K extends keyof VideoSettings>(key: K, v: VideoSettings[K] | undefined) => {
    if (v !== undefined) patch[key] = v;
  };
  put("snapping", bool(input, "snapping"));
  put("trackSize", oneOf(input, "track_size", TRACK_SIZES, (v) => String(v).toLowerCase()));
  put("safeAreas", bool(input, "safe_areas"));
  put("exportFormat", oneOf(input, "export_format", EXPORT_FORMATS));
  put("exportQuality", oneOf(input, "export_quality", EXPORT_QUALITIES));
  put("exportScale", oneOf(input, "export_scale", EXPORT_SCALES, Number));
  put("exportAudio", bool(input, "export_audio"));
  put("exportNormalize", bool(input, "export_normalize"));
  if (input.export_folder !== undefined) {
    const f = input.export_folder;
    if (f !== null && (typeof f !== "string" || !/^([a-zA-Z]:[\\/]|\/)/.test(f))) {
      throw new VideoToolError("export_folder must be an absolute folder path, or null for out/ inside the video's folder.");
    }
    patch.exportFolder = f;
  }
  put("exportGpu", bool(input, "export_gpu"));
  put("exportReveal", bool(input, "export_reveal"));
  put("captionStyle", oneOf(input, "caption_style", CAPTION_STYLE_IDS));
  if (input.subtitle_language !== undefined) {
    const l = input.subtitle_language;
    if (l !== null && typeof l !== "string") throw new VideoToolError("subtitle_language must be a language code like \"en\", or null for automatic.");
    patch.subtitleLanguage = l || null;
  }
  const record = { ...s.record };
  let recordChanged = false;
  for (const key of ["silence", "countdown", "mic", "system"] as const) {
    const v = bool(input, `record_${key}`);
    if (v !== undefined) {
      record[key] = v;
      recordChanged = true;
    }
  }
  if (recordChanged) patch.record = record;
  return { patch, lightCopies: bool(input, "light_copies") };
}

export const SETTINGS_COMMANDS: EditorCommand[] = [
  {
    id: "settings.read",
    group: "settings",
    title: "Read Nyxs Video's settings about videos: what the editor, exports, captions and the recorder start with. preferences.read has the app's own (language, theme, privacy).",
    args: "{}",
    readOnly: true,
    run: async () => JSON.stringify(described(getVideoSettings()), null, 2),
  },
  {
    id: "settings.set",
    group: "settings",
    title:
      "Change Nyxs Video's settings, as the user does in Settings: only when the user asks for a default, not for one export (render takes its own options). Fields as settings.read names them.",
    args: "{snapping?, track_size?: \"S\"|\"M\"|\"L\", safe_areas?, light_copies?, export_format?, export_quality?, export_scale?, export_audio?, export_normalize?, export_folder?: string|null, export_gpu?, export_reveal?, caption_style?, subtitle_language?: string|null, record_silence?, record_countdown?, record_mic?, record_system?}",
    readOnly: false,
    run: async (env) => {
      const { patch, lightCopies } = settingsPatch(env.input);
      if (!Object.keys(patch).length && lightCopies === undefined) throw new VideoToolError("Pass at least one setting to change; settings.read lists them.");
      setVideoSettings(patch);
      if (lightCopies !== undefined) setLightCopiesEnabled(lightCopies);
      // As the page does: the magnet of the video open now follows at once.
      if (patch.snapping !== undefined) timelineActions.setSnapping(patch.snapping);
      return `Settings now:\n${JSON.stringify(described(getVideoSettings()), null, 2)}`;
    },
  },
  ...PREFERENCE_COMMANDS,
];
