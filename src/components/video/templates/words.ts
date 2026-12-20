import { getLanguage } from "@/lib/i18n";

/** What files weigh, in the user's language: "18 MB", "0,4 MB". */
export function sizeText(bytes: number): string {
  const lang = getLanguage();
  const mb = bytes / 1_000_000;
  if (mb >= 1000) return `${(mb / 1000).toLocaleString(lang, { maximumFractionDigits: 1 })} GB`;
  if (mb < 0.1) return `${Math.max(1, Math.round(bytes / 1000)).toLocaleString(lang)} KB`;
  return `${mb.toLocaleString(lang, { maximumFractionDigits: mb < 10 ? 1 : 0 })} MB`;
}

/** The first names of a list, and how many more there are: "Horizonte, Voz en off y 3 más". */
export function listText(names: string[], most: number): string {
  const lang = getLanguage();
  const shown = names.length > most ? [...names.slice(0, most - 1), `+${names.length - most + 1}`] : names;
  return new Intl.ListFormat(lang, { type: "unit", style: "short" }).format(shown);
}
