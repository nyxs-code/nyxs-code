import { detectReplyLanguage } from "@/lib/replyLanguage";

/** The languages subtitles are translated into, the most spoken online first. */
export const SUBTITLE_LANGUAGES = [
  "en", "es", "pt-BR", "fr", "de", "it", "ja", "ko", "zh-Hans", "zh-Hant", "hi", "id", "ar", "ru", "tr", "vi", "th", "pl", "nl", "uk",
  "ro", "el", "cs", "sv", "da", "fi", "nb", "hu", "he", "ca", "fil", "ms", "bn", "ur", "fa",
] as const;

/** A language's name in the interface's language ("inglés"); its code when nobody knows it. */
export function subtitleLanguageName(code: string, locale: string): string {
  try {
    const name = new Intl.DisplayNames([locale], { type: "language" }).of(code);
    return name ? name.charAt(0).toLocaleUpperCase(locale) + name.slice(1) : code;
  } catch {
    return code;
  }
}

/** The code of what the model or the user wrote ("French", "fr", "PT-br"), or null. */
export function subtitleLanguageCode(value: string): string | null {
  const asked = value.trim().toLowerCase();
  if (!asked) return null;
  const known = SUBTITLE_LANGUAGES.find((c) => c.toLowerCase() === asked || subtitleLanguageName(c, "en").toLowerCase() === asked);
  if (known) return known;
  if (asked === "zh" || asked === "chinese") return "zh-Hans";
  if (asked === "pt" || asked === "portuguese") return "pt-BR";
  try {
    const [code] = Intl.getCanonicalLocales(value.trim());
    return new Intl.DisplayNames(["en"], { type: "language", fallback: "none" }).of(code) ? code : null;
  } catch {
    return null;
  }
}

const SCRIPTS: [RegExp, string][] = [
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, "ja"],
  [/\p{Script=Hangul}/u, "ko"],
  [/\p{Script=Han}/u, "zh-Hans"],
  [/\p{Script=Thai}/u, "th"],
  [/\p{Script=Devanagari}/u, "hi"],
  [/\p{Script=Arabic}/u, "ar"],
  [/\p{Script=Hebrew}/u, "he"],
  [/\p{Script=Greek}/u, "el"],
  [/[іїєґ]/iu, "uk"],
  [/\p{Script=Cyrillic}/u, "ru"],
];

/** The language a text is in, or undefined when it can't be told: it's only a name on screen. */
export function detectSubtitleLanguage(text: string): string | undefined {
  const sample = text.slice(0, 4000);
  const letters = (sample.match(/\p{L}/gu) ?? []).length;
  for (const [script, code] of SCRIPTS) {
    if ((sample.match(new RegExp(script.source, `${script.flags}g`)) ?? []).length > letters * (code === "uk" ? 0.02 : 0.2)) return code;
  }
  const name = detectReplyLanguage(sample);
  return name ? subtitleLanguageCode(name) ?? undefined : undefined;
}
