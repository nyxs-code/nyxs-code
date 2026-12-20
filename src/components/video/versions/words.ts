import { getLanguage, type Translations } from "@/lib/i18n";
import type { VersionChanges, VideoVersion } from "@/lib/video/videoHistory";
import { listText } from "../templates/words";

type Words = Translations["videoPanel"];

const DAY = 86_400_000;
const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

export const timeText = (ms: number) => new Intl.DateTimeFormat(getLanguage(), { hour: "2-digit", minute: "2-digit" }).format(ms);

/** "hoy", "ayer", or the date, with the year when it's another. */
export function dayText(ms: number, now: number): string {
  const lang = getLanguage();
  const days = Math.round((midnight(now) - midnight(ms)) / DAY);
  if (days === 0 || days === 1) return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(-days, "day");
  const year = new Date(ms).getFullYear() === new Date(now).getFullYear() ? {} : ({ year: "numeric" } as const);
  return new Intl.DateTimeFormat(lang, { weekday: "long", day: "numeric", month: "long", ...year }).format(ms);
}

export const capital = (text: string) => text.charAt(0).toLocaleUpperCase(getLanguage()) + text.slice(1);

export function titleOf(v: VideoVersion, t: Words): string {
  switch (v.reason) {
    case "named":
      return v.name ?? t.verYours;
    case "agent":
      return t.verAgent;
    case "close":
      return t.verClose;
    case "restore":
      return t.verBeforeRestore;
    default:
      return t.verAuto;
  }
}

const MOST_PARTS = 3;

/** What changed since the version before: "3 clips más, 1 texto cambiado". */
export function changesText(c: VersionChanges, t: Words): string {
  if (c.first) return t.verFirst;
  const count = (n: number, many: string, one: string) => (n > 0 ? [(n === 1 ? one : many).replace("{n}", String(n))] : []);
  const parts = [
    ...count(c.added, t.verAdded, t.verAddedOne),
    ...count(c.removed, t.verRemoved, t.verRemovedOne),
    ...count(c.texts, t.verTexts, t.verTextsOne),
    ...count(c.scenes, t.verScenes, t.verScenesOne),
    ...count(c.changed, t.verChanged, t.verChangedOne),
    ...(c.format ? [t.verFormat] : []),
  ].slice(0, MOST_PARTS);
  if (!parts.length) return t.verSmall;
  return capital(parts.join(getLanguage() === "ja-JP" ? "、" : ", "));
}

export const missingText = (names: string[], t: Words) =>
  (names.length === 1 ? t.verMissingOne : t.verMissing).replace("{n}", String(names.length)).replace("{names}", listText(names, 3));
