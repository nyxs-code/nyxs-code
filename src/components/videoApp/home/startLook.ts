import { FORMATS, formatLabels, type FormatId } from "@/components/video/formats";
import { useTranslations } from "@/lib/i18n";

/** The format and length the composer's chips are at, which an empty video starts with too. */
export interface StartLook {
  format: FormatId;
  /** In seconds. */
  duration: number;
}

/** How a video in this format and length reads: "Vertical 9:16 · 30 s". */
export function useLookText({ format, duration }: StartLook): string {
  const t = useTranslations().videoApp;
  const names = formatLabels(useTranslations().videoPanel);
  const length = duration < 60 ? t.seconds.replace("{n}", String(duration)) : t.minutes.replace("{n}", String(duration / 60));
  return `${names[format]} ${FORMATS.find((f) => f.id === format)?.ratio ?? ""} · ${length}`;
}
