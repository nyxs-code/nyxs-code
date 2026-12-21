// Nyxs Video's own settings (Settings › Nyxs Video): what the editor, the export dialog, the
// recorder and the captions start with. Kept per account in localStorage, and heard by every
// window of the app through the `storage` event. Light copies keep their own switch
// (lightCopies.ts), which the player already reads.

import { useSyncExternalStore } from "react";
import { accountKey } from "@/lib/accountScope";
import { CAPTION_STYLE_IDS, type CaptionStyleId } from "./captionStyles";
import type { RecordOptions } from "./recorder";
import { TRACK_SIZES, type TrackSize } from "./trackHeights";

export type ExportFormat = "h264" | "h265" | "webm" | "prores" | "gif";
export type ExportQuality = "high" | "medium" | "low";

export const EXPORT_FORMATS: ExportFormat[] = ["h264", "h265", "webm", "prores", "gif"];
export const EXPORT_QUALITIES: ExportQuality[] = ["high", "medium", "low"];
/** The export dialog's sizes, as a share of the video's. */
export const EXPORT_SCALES = [2, 1, 0.75, 0.5, 0.25];

export interface VideoSettings {
  /** The timeline's magnet when a video opens. */
  snapping: boolean;
  /** The tracks' size for a video opened the first time; each video keeps its own after. */
  trackSize: TrackSize;
  /** The player shows the platforms' safe areas when it starts. */
  safeAreas: boolean;
  exportFormat: ExportFormat;
  exportQuality: ExportQuality;
  exportScale: number;
  exportAudio: boolean;
  /** The finished mix brought to -14 LUFS. */
  exportNormalize: boolean;
  /** Where exports go: null is `out/` inside the video's folder. */
  exportFolder: string | null;
  /** The graphics card encodes when it can (automatic); off keeps it on the CPU. */
  exportGpu: boolean;
  /** The file manager shows the export once it's done. */
  exportReveal: boolean;
  /** The style new captions get. */
  captionStyle: CaptionStyleId;
  /** The language subtitles are translated into first; null picks one by the video's. */
  subtitleLanguage: string | null;
  record: RecordOptions;
}

export const DEFAULT_VIDEO_SETTINGS: VideoSettings = {
  snapping: true,
  trackSize: "m",
  safeAreas: false,
  exportFormat: "h264",
  exportQuality: "high",
  exportScale: 1,
  exportAudio: true,
  exportNormalize: false,
  exportFolder: null,
  exportGpu: true,
  exportReveal: false,
  captionStyle: "classic",
  subtitleLanguage: null,
  record: { silence: true, countdown: true, mic: true, system: false },
};

const KEY = "nyxs.video.settings";
/** Where the recorder and the subtitles' language were kept before this page existed. */
const OLD_RECORD_KEY = "nyxs.video.record";
const OLD_LANGUAGE_KEY = "nyxs.video.subtitleLanguage";

const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

/** What a saved copy can be trusted with: it comes from storage, so nothing about it is assumed. */
export function sanitizeVideoSettings(raw: unknown): VideoSettings {
  const d = DEFAULT_VIDEO_SETTINGS;
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rec = (s.record && typeof s.record === "object" ? s.record : {}) as Record<string, unknown>;
  const pick = <T>(v: unknown, list: readonly T[], fallback: T): T => (list.includes(v as T) ? (v as T) : fallback);
  return {
    snapping: bool(s.snapping, d.snapping),
    trackSize: pick(s.trackSize, TRACK_SIZES, d.trackSize),
    safeAreas: bool(s.safeAreas, d.safeAreas),
    exportFormat: pick(s.exportFormat, EXPORT_FORMATS, d.exportFormat),
    exportQuality: pick(s.exportQuality, EXPORT_QUALITIES, d.exportQuality),
    exportScale: pick(s.exportScale, EXPORT_SCALES, d.exportScale),
    exportAudio: bool(s.exportAudio, d.exportAudio),
    exportNormalize: bool(s.exportNormalize, d.exportNormalize),
    exportFolder: typeof s.exportFolder === "string" && s.exportFolder.trim() ? s.exportFolder : null,
    exportGpu: bool(s.exportGpu, d.exportGpu),
    exportReveal: bool(s.exportReveal, d.exportReveal),
    captionStyle: pick(s.captionStyle, CAPTION_STYLE_IDS, d.captionStyle),
    subtitleLanguage: typeof s.subtitleLanguage === "string" && s.subtitleLanguage ? s.subtitleLanguage : null,
    record: {
      silence: bool(rec.silence, d.record.silence),
      countdown: bool(rec.countdown, d.record.countdown),
      mic: bool(rec.mic, d.record.mic),
      system: bool(rec.system, d.record.system),
    },
  };
}

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}

/** The saved settings, or the ones from before kept elsewhere (the recorder's switches, the last
 *  language subtitles were translated into). */
function load(key: string): VideoSettings {
  const saved = readJson(key);
  if (saved !== undefined) return sanitizeVideoSettings(saved);
  let language: string | null = null;
  try {
    language = localStorage.getItem(OLD_LANGUAGE_KEY);
  } catch {
    /* storage unavailable */
  }
  return sanitizeVideoSettings({ record: readJson(OLD_RECORD_KEY), subtitleLanguage: language });
}

let current: VideoSettings | null = null;
/** The account `current` was read for: the window may start before it knows who is signed in. */
let currentKey = "";
const listeners = new Set<() => void>();

export function getVideoSettings(): VideoSettings {
  const key = accountKey(KEY);
  if (!current || key !== currentKey) {
    current = load(key);
    currentKey = key;
  }
  return current;
}

function notify() {
  for (const l of [...listeners]) l();
}

/** Changes some settings and saves them. */
export function setVideoSettings(patch: Partial<VideoSettings>): void {
  const next = sanitizeVideoSettings({ ...getVideoSettings(), ...patch });
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  try {
    localStorage.setItem(accountKey(KEY), JSON.stringify(next));
  } catch {
    /* storage unavailable */
  }
  notify();
}

/** Another window saved them. */
function onStorage(e: StorageEvent) {
  if (e.key !== accountKey(KEY)) return;
  current = null;
  notify();
}

function subscribe(l: () => void): () => void {
  if (!listeners.size && typeof window !== "undefined") window.addEventListener("storage", onStorage);
  listeners.add(l);
  return () => {
    listeners.delete(l);
    if (!listeners.size && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** Calls `l` whenever the settings change, here or in another window. */
export function subscribeVideoSettings(l: () => void): () => void {
  return subscribe(l);
}

export function useVideoSettings(): VideoSettings {
  return useSyncExternalStore(subscribe, getVideoSettings, getVideoSettings);
}

/** Test hook: forgets the copy in memory. */
export function resetVideoSettingsForTests(): void {
  current = null;
}
