import type { Translations } from "@/lib/i18n";

export type FormatId = "landscape" | "landscape4k" | "vertical" | "square" | "portrait";

/** The sizes a video starts with or changes to. */
export const FORMATS: { id: FormatId; width: number; height: number; ratio: string }[] = [
  { id: "landscape", width: 1920, height: 1080, ratio: "16:9" },
  { id: "landscape4k", width: 3840, height: 2160, ratio: "16:9" },
  { id: "vertical", width: 1080, height: 1920, ratio: "9:16" },
  { id: "square", width: 1080, height: 1080, ratio: "1:1" },
  { id: "portrait", width: 1080, height: 1350, ratio: "4:5" },
];

export const formatOf = (size: { width: number; height: number }) => FORMATS.find((f) => f.width === size.width && f.height === size.height);

export const formatLabels = (t: Translations["videoPanel"]): Record<FormatId, string> => ({
  landscape: t.presetLandscape,
  landscape4k: t.presetLandscape4k,
  vertical: t.presetVertical,
  square: t.presetSquare,
  portrait: t.presetPortrait,
});
