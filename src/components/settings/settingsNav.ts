import { type Translations } from "@/lib/i18n";

export type SectionId =
  | "cuenta" | "providers" | "uso"
  | "apariencia" | "tunyxs" | "capacidades" | "notificaciones" | "privacidad"
  | "extensiones" | "code"
  | "escritorio";

/** The menu, in groups split by a line: account, then
 *  how the assistant behaves, then plugins and code, then the desktop app itself. */
export const NAV: { items: { id: SectionId; badge?: string }[] }[] = [
  { items: [{ id: "cuenta" }, { id: "providers" }, { id: "uso" }] },
  { items: [{ id: "apariencia" }, { id: "tunyxs" }, { id: "capacidades" }, { id: "notificaciones" }, { id: "privacidad" }] },
  { items: [{ id: "extensiones" }, { id: "code" }] },
  { items: [{ id: "escritorio" }] },
];

/** Opens Settings on the field of the cloud's GitHub token. */
export const GITHUB_TOKEN_SETTING = "nube-github";

/** Opens Settings on an agent's page, by its provider id after this. */
export const PROVIDER_PAGE = "provider:";

/** Section ids from before the menu was regrouped, still used by links and saved navigation,
 *  and where their settings live now. */
export const LEGACY_SECTIONS: Record<string, { section: SectionId; anchor?: string }> = {
  general: { section: "apariencia" },
  nube: { section: "code", anchor: "cloud" },
  // Not an old one: the cloud's GitHub token, with its field open.
  [GITHUB_TOKEN_SETTING]: { section: "code", anchor: GITHUB_TOKEN_SETTING },
  musica: { section: "capacidades", anchor: "music" },
  voz: { section: "capacidades", anchor: "voice" },
  acerca: { section: "escritorio" },
  conectores: { section: "capacidades" },
  facturacion: { section: "uso" },
};

export function resolveSection(id: string): { section: SectionId; anchor?: string } {
  if (NAV.some((g) => g.items.some((it) => it.id === id))) return { section: id as SectionId };
  if (id.startsWith(PROVIDER_PAGE)) return { section: "providers", anchor: id };
  return LEGACY_SECTIONS[id] ?? { section: "providers" };
}

export const SECTION_LABEL_KEY: Record<SectionId, keyof Translations["settings"]> = {
  cuenta: "account",
  providers: "providers",
  uso: "usage",
  apariencia: "appearanceNav",
  tunyxs: "yourNyxs",
  capacidades: "capabilities",
  notificaciones: "notificationsNav",
  privacidad: "privacy",
  extensiones: "pluginsNav",
  code: "code",
  escritorio: "desktopApp",
};

/** Lowercase without accents, so the search box finds "Apariencia" from "aparie". */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}
