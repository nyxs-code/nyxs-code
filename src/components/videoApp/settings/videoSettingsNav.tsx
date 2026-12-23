import type { ReactNode } from "react";
import { AudioLines, CaseSensitive, ImageUp, Pencil, Video } from "@/components/artifacts/design/claudeIcons";
import type { SettingsNavGroup } from "@/components/settings/SettingsShell";
import { SECTION_LABEL_KEY, type SectionId } from "@/components/settings/settingsNav";
import { SettingsNavIcon } from "@/components/settings/settingsNavIcons";
import { SETTINGS_SEARCH_INDEX, type SettingsSearchEntry, type SettingsSearchSource } from "@/components/settings/settingsSearchIndex";
import { ClaudeIcon } from "@/components/ui/ClaudeIcon";
import type { Translations } from "@/lib/i18n";

/** Nyxs Video's own pages. */
export type VideoPageId = "editor" | "export" | "audio" | "subtitles" | "record" | "storage";
/** The pages every app has: the same components as Nyxs Code's, over this app's own account and data. */
export type AppPageId = Extract<SectionId, "cuenta" | "providers" | "uso" | "apariencia" | "tunyxs" | "notificaciones" | "privacidad" | "escritorio">;
export type VideoSettingsPage = VideoPageId | AppPageId;

export const VIDEO_PAGES: VideoPageId[] = ["editor", "export", "audio", "subtitles", "record", "storage"];
export const APP_PAGES: AppPageId[] = ["cuenta", "providers", "uso", "apariencia", "tunyxs", "notificaciones", "privacidad", "escritorio"];

const isAppPage = (id: string): id is AppPageId => (APP_PAGES as string[]).includes(id);

const VIDEO_LABEL: Record<VideoPageId, keyof Translations["videoSettings"]> = {
  editor: "editor",
  export: "export",
  audio: "audioVoice",
  subtitles: "subtitles",
  record: "record",
  storage: "storage",
};

export function pageName(id: VideoSettingsPage, t: Translations): string {
  return isAppPage(id) ? (t.settings[SECTION_LABEL_KEY[id]] as string) : (t.videoSettings[VIDEO_LABEL[id]] as string);
}

const ICON = "size-5 shrink-0";

export function pageIcon(id: VideoSettingsPage): ReactNode {
  switch (id) {
    case "editor":
      return <Pencil className={ICON} />;
    case "export":
      return <ImageUp className={ICON} />;
    case "audio":
      return <AudioLines className={ICON} />;
    case "subtitles":
      return <CaseSensitive className={ICON} />;
    case "record":
      return <Video className={ICON} />;
    case "storage":
      return <ClaudeIcon name="Folder" className={ICON} />;
    default:
      return <SettingsNavIcon section={id} className={ICON} />;
  }
}

/** The menu: what a video starts with, then the app itself. */
export function videoSettingsNav(t: Translations): SettingsNavGroup<VideoSettingsPage>[] {
  const item = (id: VideoSettingsPage) => ({ id, label: pageName(id, t), icon: pageIcon(id) });
  return [
    { items: VIDEO_PAGES.map(item) },
    { items: APP_PAGES.map(item) },
  ];
}

type Entry = SettingsSearchEntry<VideoSettingsPage>;
const row = (section: VideoPageId, label: (t: Translations) => string, hints?: (t: Translations) => (string | undefined)[], terms?: string[]): Entry => ({
  section,
  label,
  hints,
  terms,
});

/** Every row of Nyxs Video's pages, in the order they show them, then the pages every app has. */
export const VIDEO_SETTINGS_SEARCH_INDEX: Entry[] = [
  row("editor", (t) => t.videoSettings.timeline),
  row("editor", (t) => t.videoSettings.snapping, (t) => [t.videoSettings.snappingDesc], ["magnet", "imán", "snap"]),
  row("editor", (t) => t.videoSettings.trackSize, (t) => [t.videoSettings.trackSizeDesc]),
  row("editor", (t) => t.videoSettings.player),
  row("editor", (t) => t.videoSettings.safeAreas, (t) => [t.videoSettings.safeAreasDesc], ["tiktok", "reels", "shorts"]),
  row("editor", (t) => t.videoSettings.lightCopies, (t) => [t.videoSettings.lightCopiesDesc], ["proxy"]),
  row("editor", (t) => t.settings.generalPage.enterNewlineTitle, (t) => [t.settings.generalPage.enterNewlineDesc]),
  row("editor", (t) => t.videoSettings.permissions),
  row("editor", (t) => t.codeSettings.defaultModeTitle, (t) => [t.chatInput.modeSkip, t.chatInput.modeAsk, t.chatInput.modeAuto, t.chatInput.modeAcceptEdits, t.chatInput.modePlan]),
  row("editor", (t) => t.settings.codePane.bypass, (t) => [t.chatInput.modeSkip]),
  row("export", (t) => t.videoSettings.formatQuality),
  row("export", (t) => t.videoSettings.format, undefined, ["mp4", "h264", "h265", "webm", "prores", "gif"]),
  row("export", (t) => t.videoSettings.quality),
  row("export", (t) => t.videoSettings.resolution, (t) => [t.videoSettings.resolutionDesc]),
  row("export", (t) => t.videoSettings.sound),
  row("export", (t) => t.videoPanel.includeAudio),
  row("export", (t) => t.videoPanel.normalizeAudio, (t) => [t.videoPanel.normalizeHint], ["lufs"]),
  row("export", (t) => t.videoSettings.whenExporting),
  row("export", (t) => t.videoSettings.whereSaved, undefined, ["out"]),
  row("export", (t) => t.videoSettings.gpu, (t) => [t.videoSettings.gpuDesc], ["gpu", "nvenc", "cpu"]),
  row("export", (t) => t.videoSettings.reveal),
  row("audio", (t) => t.videoSettings.narrationVoices, undefined, ["Cartesia", "ElevenLabs"]),
  row("audio", (t) => t.settings.capabilitiesPane.microphone, (t) => [t.chatInput.voiceDictate]),
  row("audio", (t) => t.settings.capabilitiesPane.dictationLanguage, (t) => [t.chatInput.voiceDictate]),
  row("audio", (t) => t.videoSettings.models3d, (t) => [t.videoSettings.sketchfabDesc], ["Sketchfab", "3d", "token"]),
  row("subtitles", (t) => t.videoSettings.newCaptions),
  row("subtitles", (t) => t.videoSettings.captionStyle, (t) => [t.videoSettings.captionStyleDesc]),
  row("subtitles", (t) => t.videoSettings.translation),
  row("subtitles", (t) => t.videoSettings.translateTo, (t) => [t.videoSettings.translateToDesc]),
  row("record", (t) => t.videoSettings.voice),
  row("record", (t) => t.videoRecord.silence),
  row("record", (t) => t.videoRecord.countdown),
  row("record", (t) => t.videoSettings.screenCamera),
  row("record", (t) => t.videoSettings.withMic),
  row("record", (t) => t.videoRecord.system),
  row("storage", (t) => t.videoSettings.mediaFiles),
  row("storage", (t) => t.videoSettings.history, (t) => [t.videoSettings.historyDesc]),
  row("storage", (t) => t.videoSettings.cache, (t) => [t.videoSettings.cacheDesc]),
  row("storage", (t) => t.videoSettings.freeSpace, (t) => [t.videoSettings.unused]),
  ...SETTINGS_SEARCH_INDEX.filter((e): e is SettingsSearchEntry<AppPageId> => isAppPage(e.section)),
];

export const VIDEO_SETTINGS_SEARCH: SettingsSearchSource<VideoSettingsPage> = {
  pages: [...VIDEO_PAGES, ...APP_PAGES],
  pageName,
  index: VIDEO_SETTINGS_SEARCH_INDEX,
};
