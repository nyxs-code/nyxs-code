import { getLanguage } from "@/lib/i18n";

/** A moment of a long video, to the tenth: "14:08.4", "1:02:03.0". */
export const clockText = (ms: number) => {
  const tenths = Math.round(ms / 100);
  const s = Math.floor(tenths / 10);
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const separator = (1.1).toLocaleString(getLanguage()).replace(/[\d\u0660-\u0669\u0966-\u096f]/g, "") || ".";
  return `${h ? `${h}:${two(Math.floor(s / 60) % 60)}` : Math.floor(s / 60)}:${two(s % 60)}${separator}${tenths % 10}`;
};

/** "14:08,4" or "14:08" or "848.4" in ms; null for anything else. */
export function readClock(text: string): number | null {
  const m = /^\s*(?:(?:(\d+):)?(\d+):)?(\d+)(?:[.,](\d+))?\s*$/.exec(text);
  if (!m) return null;
  return (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3])) * 1000 + Math.round(Number(`0.${m[4] ?? 0}`) * 1000);
}
