import type { Translations } from "@/lib/i18n";

/** Seconds as the user reads them: to the nearest five, and minutes from a minute and a half on. */
export function lasting(secs: number, t: Translations["videoPanel"]): string {
  const s = Math.max(5, Math.ceil(secs / 5) * 5);
  return s < 90 ? t.cutoutSecs.replace("{n}", String(s)) : t.cutoutMins.replace("{n}", String(Math.ceil(s / 60)));
}

/** How long a clip will take: between two times when other programs are using the computer. */
export function taking({ secs, freeSecs }: { secs: number; freeSecs: number }, t: Translations["videoPanel"]): string {
  const [from, to] = [lasting(freeSecs, t), lasting(secs, t)];
  return from === to ? t.cutoutTakes.replace("{time}", to) : t.cutoutTakesBusy.replace("{from}", from).replace("{to}", to);
}
