// The transitions of the catalogue on api.nyxs.dev, as the Transitions tab and the agent see them. The
// pages are read by the app's backend (src-tauri/src/video/transitions.rs); a card's picture and preview
// load straight from the server. Using one puts it into the project's transitions/ first.

import { useSyncExternalStore } from "react";
import { AUTH_BASE } from "@/lib/auth";
import { invoke } from "@/lib/ipc";

export interface CatalogCard {
  id: string;
  name: string;
  durationMs: number;
  pack: string;
  sha256: string;
  bytes: number;
  thumb: string;
  preview: string;
}

export interface CatalogPage {
  items: CatalogCard[];
  total: number;
  nextOffset: number | null;
}

export interface CatalogCategory {
  id: string;
  name: string;
  count: number;
}

/** A page is this long: three rows a screen, ten screens a page. */
export const PAGE = 30;

/** The address of one of the catalogue's files (a card's still or preview). */
export const catalogFileUrl = (path: string) => `${AUTH_BASE}/api/transitions/files/${path}`;

export const catalogCategories = (lang: string) =>
  invoke<{ categories: CatalogCategory[]; total: number }>("video_transition_categories", { lang });

/** Every card seen, by id: what a dropped card or the agent's choice is installed from. */
const known = new Map<string, CatalogCard>();

export async function catalogPage(opts: { category?: string | null; q?: string; offset: number; lang: string }): Promise<CatalogPage> {
  const page = await invoke<CatalogPage>("video_transition_page", { category: opts.category ?? null, q: opts.q?.trim() || null, offset: opts.offset, limit: PAGE, lang: opts.lang });
  for (const c of page.items) known.set(c.id, c);
  return page;
}

export const catalogCard = (id: string): CatalogCard | undefined => known.get(id);

/** Drag ids of catalogue cards, next to the built-in cards' preset ids. */
export const LIBRARY_PREFIX = "lib:";
export const libraryDragId = (id: string) => `${LIBRARY_PREFIX}${id}`;

// What each project already has, and what is on its way: the cards' download marks.
type Installs = { installed: ReadonlySet<string>; busy: ReadonlySet<string> };
let state: Installs = { installed: new Set(), busy: new Set() };
let project = "";
const listeners = new Set<() => void>();
const emit = (next: Installs) => {
  state = next;
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useInstalls = () => useSyncExternalStore(subscribe, () => state);

/** Reads what the open project has; again when another project opens. */
export async function loadInstalled(workspace: string, slug: string): Promise<void> {
  const key = `${workspace}\n${slug}`;
  const ids = await invoke<string[]>("video_transitions_installed", { workspace, slug }).catch(() => [] as string[]);
  if (project !== key) emit({ installed: new Set(ids), busy: new Set() });
  else emit({ ...state, installed: new Set([...state.installed, ...ids]) });
  project = key;
}

/** Puts the transition into the project; resolves once it's there. */
export async function installCard(workspace: string, slug: string, card: CatalogCard): Promise<void> {
  if (state.installed.has(card.id)) return;
  emit({ ...state, busy: new Set([...state.busy, card.id]) });
  try {
    await invoke("video_transition_install", { workspace, slug, id: card.id, pack: card.pack, sha256: card.sha256 });
    emit({ installed: new Set([...state.installed, card.id]), busy: new Set([...state.busy].filter((b) => b !== card.id)) });
  } catch (e) {
    emit({ ...state, busy: new Set([...state.busy].filter((b) => b !== card.id)) });
    throw e;
  }
}

export function resetCatalogForTests(): void {
  known.clear();
  project = "";
  state = { installed: new Set(), busy: new Set() };
}
