import { useEffect, useState, useSyncExternalStore } from "react";
import { getLanguage, type Translations } from "@/lib/i18n";
import { isLangCode, DEFAULT_LANG } from "@/lib/i18nLocales";
import { pickLang } from "@/lib/updateCard";
import behind from "./pictures/behind.jpg";
import cover from "./pictures/cover.jpg";
import dibujar from "./pictures/dibujar.jpg";
import mover from "./pictures/mover.jpg";
import shorts from "./pictures/shorts.jpg";
import transiciones from "./pictures/transiciones.jpg";
import wave from "./pictures/wave.jpg";

/**
 * The start's banners: slides of Nyxs Video's update card (changelog.ts; Nyxs Code's in the versions
 * from before it had one) of the running version, for a week after that version first ran on this computer, or until each is closed.
 */

interface Banner {
  /** The slide it stands for, by its place in the version's card: the title comes from there. */
  slide: number;
  /** The slide's own text is longer than a banner's two lines. */
  line: keyof Translations["videoApp"];
  picture: string;
  position: string;
}

/** Each version's, written with its update card. A version that isn't here shows none. */
const BANNERS: Record<string, Banner[]> = {
  "0.9.25": [{ slide: 0, line: "newsOwnApp", picture: cover, position: "center" }],
  "0.9.22": [{ slide: 0, line: "newsTransitions", picture: transiciones, position: "center" }],
  "0.9.21": [
    { slide: 1, line: "newsMove", picture: mover, position: "center" },
    { slide: 2, line: "newsDraw", picture: dibujar, position: "70% center" },
  ],
  "0.9.20": [
    { slide: 0, line: "newsShorts", picture: shorts, position: "center" },
    { slide: 1, line: "newsBackground", picture: behind, position: "70% center" },
    { slide: 2, line: "newsRecord", picture: wave, position: "35% center" },
  ],
};

export interface NewsItem extends Banner {
  title: string;
}

const WEEK_MS = 7 * 86_400_000;
const KEY = "nyxs.video.news";

interface Kept {
  version: string;
  /** When this version first ran here. */
  since: number;
  /** The slides closed. */
  closed: number[];
}

function read(): Kept | null {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Kept | null;
    return kept && typeof kept.version === "string" && typeof kept.since === "number" && Array.isArray(kept.closed) ? kept : null;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
function write(kept: Kept): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    /* storage full: they show again next time */
  }
  for (const l of [...listeners]) l();
}

/** The slides of `version` still to show, by their place in its card; it starts the version's week. */
export function bannersOf(version: string, now = Date.now()): Banner[] {
  let kept = read();
  if (kept?.version !== version) write((kept = { version, since: now, closed: [] }));
  if (now - kept.since >= WEEK_MS) return [];
  const { closed } = kept;
  return (BANNERS[version] ?? []).filter((b) => !closed.includes(b.slide));
}

export function closeBanner(version: string, slide: number): void {
  const kept = read();
  if (kept?.version === version && !kept.closed.includes(slide)) write({ ...kept, closed: [...kept.closed, slide] });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The banners to draw now; empty while there are none, so the row takes no room. */
export function useNews(version: string | null): NewsItem[] {
  const closed = useSyncExternalStore(subscribe, () => localStorage.getItem(KEY));
  const [items, setItems] = useState<NewsItem[]>([]);
  useEffect(() => {
    if (!version) return;
    let live = true;
    const banners = bannersOf(version);
    // The changelog is half a megabyte: read only when there is something of it to show.
    const slides = banners.length
      ? import("@/lib/changelog").then((m) => {
          const entry = m.CHANGELOG.find((e) => e.version === version);
          return (entry?.videoCard ?? entry?.card)?.slides ?? [];
        })
      : Promise.resolve([]);
    const lang = getLanguage();
    void slides.then(
      (all) => {
        if (live) setItems(banners.flatMap((b) => (all[b.slide] ? [{ ...b, title: pickLang(all[b.slide].title, isLangCode(lang) ? lang : DEFAULT_LANG) }] : [])));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [version, closed]);
  return items;
}
