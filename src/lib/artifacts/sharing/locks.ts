import type { PickedElement } from "@/lib/pickedElement";
import type { Artifact } from "../types";
import type { ShareLock } from "./types";

// The owner's locks, read the way the server enforces them (docs/artefactos-compartidos-spec.md,
// "Cómo lo exige el servidor"), so the agent and the UI can say what's locked before the server
// refuses. The server stays the real gate.

export const REGION_ATTR = "data-nyxs-part";
const REGION_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const partTarget = (part: string) => `part:${part}`;
export const regionTarget = (part: string, regionId: string) => `region:${part}#${regionId}`;

/** The part and region a `region:<part>#<id>` target names. */
export function parseRegionTarget(target: string): { part: string; regionId: string } | null {
  const m = /^region:(.+)#([A-Za-z0-9_-]{1,64})$/.exec(target);
  return m ? { part: m[1], regionId: m[2] } : null;
}

export const lockIncludes = (lock: ShareLock, userId: number) => lock.everyone || lock.userIds.includes(userId);

const isOwner = (a: Artifact, userId: number) => a.share?.role === "owner" || a.share?.owner.id === userId;

/** The lock that keeps `userId` from changing `target` (`artifact`, `part:<p>` or
 *  `region:<p>#<id>`), if any: the artifact's own first, then the part's, then the region's. The
 *  owner is never locked out. */
export function lockFor(a: Artifact, locks: ShareLock[], target: string, userId: number): ShareLock | null {
  if (!a.share || isOwner(a, userId)) return null;
  const mine = locks.filter((l) => lockIncludes(l, userId));
  const region = parseRegionTarget(target);
  const part = region ? region.part : target.startsWith("part:") ? target.slice(5) : null;
  return (
    mine.find((l) => l.target === "artifact") ??
    (part !== null ? mine.find((l) => l.target === partTarget(part)) : undefined) ??
    (region ? mine.find((l) => l.target === target) : undefined) ??
    null
  );
}

function parse(html: string): Document | null {
  if (typeof DOMParser === "undefined") return null;
  return new DOMParser().parseFromString(html, "text/html");
}

/** The region's `outerHTML` with its white space collapsed, or null when the page has none. */
export function regionHtml(html: string, regionId: string): string | null {
  if (!REGION_ID.test(regionId)) return null;
  const el = parse(html)?.querySelector(`[${REGION_ATTR}="${regionId}"]`);
  return el ? el.outerHTML.replace(/\s+/g, " ").trim() : null;
}

/** The artboards a design's JSON has, by id (on its pages, as items or boards). */
function boardIds(json: string): Set<string> | null {
  try {
    const doc = JSON.parse(json) as { pages?: { items?: { id?: unknown; kind?: unknown }[]; boards?: { id?: unknown }[] }[] };
    const ids = new Set<string>();
    for (const p of doc.pages ?? []) {
      for (const i of p.items ?? []) if (i.kind === "artboard" && typeof i.id === "string") ids.add(i.id);
      for (const b of p.boards ?? []) if (typeof b.id === "string") ids.add(b.id);
    }
    return ids;
  } catch {
    return null;
  }
}

/**
 * The lock a write of `part` from `before` to `after` would break for `userId`, or null when the
 * server would take it: the artifact or the part locked, a locked region changed or gone, or (in
 * `design`) a locked artboard taken off the canvas.
 */
export function blockingLock(a: Artifact, locks: ShareLock[], part: string, before: string, after: string | null, userId: number): ShareLock | null {
  if (!a.share || isOwner(a, userId)) return null;
  const whole = lockFor(a, locks, partTarget(part), userId);
  if (whole) return whole;
  const mine = locks.filter((l) => lockIncludes(l, userId));
  for (const l of mine) {
    const r = parseRegionTarget(l.target);
    if (!r || r.part !== part) continue;
    const was = regionHtml(before, r.regionId);
    if (was === null) continue;
    if (after === null || regionHtml(after, r.regionId) !== was) return l;
  }
  if (part === "design" && after !== null) {
    const had = boardIds(before);
    const has = boardIds(after);
    if (had && has) {
      for (const l of mine) {
        if (!l.target.startsWith("part:board:")) continue;
        const id = l.target.slice("part:board:".length);
        if (had.has(id) && !has.has(id)) return l;
      }
    }
  }
  return null;
}

/** What an element of the panel is, as the picker describes it (agent/preview_agent.js `pickSel`). */
function selOf(el: Element): string {
  const t = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : "";
  const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 3).join(".")}` : "";
  return t + id + cls;
}

function pathOf(el: Element): string {
  const p: string[] = [];
  let c: Element | null = el;
  while (c && c.tagName && c.tagName.toLowerCase() !== "body" && p.length < 6) {
    p.unshift(selOf(c));
    c = c.parentElement;
  }
  return p.join(" > ");
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** The element of `doc` the picker described: same path, then the closest html and text. */
function findPicked(doc: Document, picked: PickedElement): Element | null {
  const own = /data-nyxs-part="([A-Za-z0-9_-]{1,64})"/.exec(picked.html)?.[1];
  if (own) {
    const el = doc.querySelector(`[${REGION_ATTR}="${own}"]`);
    if (el) return el;
  }
  const all = Array.from(doc.body?.querySelectorAll("*") ?? []);
  const byPath = all.filter((el) => pathOf(el) === picked.path);
  const pool = byPath.length ? byPath : all.filter((el) => selOf(el) === picked.selector);
  if (pool.length <= 1) return pool[0] ?? null;
  // The picker cuts its html at 700 characters, and scripts may have changed the page since.
  const html = squash(picked.html).replace(/…$/, "");
  const text = squash(picked.text);
  const score = (el: Element) => (squash(el.outerHTML).startsWith(html) ? 2 : 0) + (squash(el.textContent ?? "").slice(0, 140) === text ? 1 : 0);
  const best = Math.max(...pool.map(score));
  const top = pool.filter((el) => score(el) === best);
  return best > 0 && top.length === 1 ? top[0] : null;
}

/** A short id for a new region, not used in `doc`. */
function freshRegionId(doc: Document): string {
  for (;;) {
    const id = `r${Math.random().toString(36).slice(2, 8)}`;
    if (!doc.querySelector(`[${REGION_ATTR}="${id}"]`)) return id;
  }
}

/** The start tags of `tag` in `html`, in order, skipping comments and the text of raw-text
 *  elements (where a `<div` is only text). */
function startTags(html: string, tag: string): number[] {
  const out: number[] = [];
  const re = /<!--[\s\S]*?-->|<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>|<([A-Za-z][\w-]*)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const name = (m[2] ?? m[1] ?? "").toLowerCase();
    if (m[0].startsWith("<!--")) continue;
    if (name === tag) out.push(m.index);
  }
  return out;
}

/**
 * The page with the picked element marked `data-nyxs-part="<id>"`, and the id; the page as it was
 * when the element already had one. The attribute goes into the page's own text, so nothing else
 * in it changes; when its text can't be matched to the element it's written out from the parsed
 * page instead. Null when the element isn't in the page.
 */
export function markRegion(html: string, picked: PickedElement, wanted?: string): { html: string; regionId: string } | null {
  const doc = parse(html);
  if (!doc) return null;
  const el = findPicked(doc, picked);
  if (!el) return null;
  const had = el.getAttribute(REGION_ATTR);
  if (had && REGION_ID.test(had)) return { html, regionId: had };
  const regionId = wanted && REGION_ID.test(wanted) && !doc.querySelector(`[${REGION_ATTR}="${wanted}"]`) ? wanted : freshRegionId(doc);
  const tag = el.tagName.toLowerCase();
  const nth = Array.from(doc.getElementsByTagName(tag)).indexOf(el);
  const starts = startTags(html, tag);
  if (starts.length === doc.getElementsByTagName(tag).length && nth >= 0) {
    const at = starts[nth] + 1 + tag.length;
    const next = `${html.slice(0, at)} ${REGION_ATTR}="${regionId}"${html.slice(at)}`;
    // Only if the attribute landed on the same element (implied tags, odd markup would move it).
    const check = parse(next)?.querySelector(`[${REGION_ATTR}="${regionId}"]`);
    if (check && pathOf(check) === pathOf(el) && Array.from(check.ownerDocument.getElementsByTagName(tag)).indexOf(check) === nth) return { html: next, regionId };
  }
  el.setAttribute(REGION_ATTR, regionId);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0];
  return { html: `${doctype ? `${doctype.trim()}\n` : ""}${doc.documentElement.outerHTML}`, regionId };
}

/** What to tell the model about a lock. */
export function describeLock(lock: ShareLock, ownerName: string): string {
  const r = parseRegionTarget(lock.target);
  const what =
    lock.target === "artifact"
      ? "the whole artifact"
      : r
        ? `the element marked ${REGION_ATTR}="${r.regionId}" in ${r.part === "page" ? "the page" : r.part}`
        : lock.target.startsWith("part:board:")
          ? `artboard ${lock.target.slice("part:board:".length)}`
          : `the part ${lock.target.slice(5)}`;
  return `${what} is locked by its owner ${ownerName}${lock.everyone ? " for everyone" : " for you"}`;
}
