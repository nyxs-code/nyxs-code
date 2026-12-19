import { accountKey } from "@/lib/accountScope";

/** The chat's visuals the user left collapsed, so they are still collapsed when their chat is
 *  shown again, also after a restart. Known by their content: a block has no id of its own. */
const KEY = "nyxs.collapsedVisuals.v1";
/** The oldest are forgotten past this many (they show open again). */
const MAX_KEPT = 500;

/** FNV-1a and the length: short to keep, and enough to tell two visuals apart. */
function keyOf(html: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < html.length; i++) {
    h ^= html.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(36)}-${html.length.toString(36)}`;
}

function read(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(accountKey(KEY)) || "[]");
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

export function isVisualCollapsed(html: string): boolean {
  const kept = read();
  return kept.length > 0 && kept.includes(keyOf(html));
}

export function setVisualCollapsed(html: string, collapsed: boolean): void {
  const key = keyOf(html);
  const rest = read().filter((k) => k !== key);
  try {
    localStorage.setItem(accountKey(KEY), JSON.stringify(collapsed ? [...rest, key].slice(-MAX_KEPT) : rest));
  } catch {
    // Storage full: it just isn't kept.
  }
}
