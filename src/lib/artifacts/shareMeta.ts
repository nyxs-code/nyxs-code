import type { Artifact } from "./types";

/** What the list and the menus read of `Artifact.share` (the sharing engine writes it; see
 *  docs/artefactos-compartidos-spec.md). Read through here so this code doesn't depend on the
 *  engine's module, and keeps working while that field is still being added to `Artifact`. */
export interface ShareMetaView {
  remoteId: string;
  role: "owner" | "editor" | "viewer";
  owner: { id: number; email: string; name?: string; picture?: string };
  /** Set when its owner deleted it: it stays 7 days, read only. */
  deletedAt?: string | number | null;
}

export function shareMetaOf(a: Artifact): ShareMetaView | undefined {
  const s = (a as Artifact & { share?: ShareMetaView }).share;
  return s && typeof s === "object" && s.role ? s : undefined;
}

/** Someone else shared it with this user (editor or viewer). */
export const isFromOthers = (a: Artifact): boolean => {
  const role = shareMetaOf(a)?.role;
  return role === "editor" || role === "viewer";
};

/** A person's name as the app shows it: their name, else the part of their email before the @. */
export const personName = (u: { name?: string; email?: string } | null | undefined, fallback = ""): string =>
  u?.name?.trim() || u?.email?.split("@")[0] || fallback;

/** The prototypes that make a piece read as locked by sharing, one per reason. */
const lockProtos = new Map<string, object>();

/**
 * A copy of a canvas piece that reads `locked: true` (so the design editor blocks editing, moving
 * and deleting it) with the reason to give, both on its prototype: spreads, `structuredClone` and
 * `JSON.stringify` only take own properties, so the share lock never reaches design.json, a
 * duplicate or the clipboard. A lock the user set themselves is an own property and stays.
 */
export function shareLockedCopy<T extends object>(item: T, reason: string): T {
  let proto = lockProtos.get(reason);
  if (!proto) {
    // Not frozen: a read-only `locked` up the chain would make assigning the piece's own `locked`
    // (a lock the user set, or `locked: false`) throw instead of making an own property.
    proto = { locked: true, shareLockReason: reason };
    lockProtos.set(reason, proto);
  }
  const copy = Object.assign(Object.create(proto) as T, item);
  // An own `locked: false` would hide the prototype's.
  if ((copy as { locked?: boolean }).locked === false) delete (copy as { locked?: boolean }).locked;
  return copy;
}

/** Why a locked piece can't be changed: its share lock's reason, else the editor's own words. */
export function lockedWhy(item: unknown, fallback: string): string {
  const why = (item as { shareLockReason?: unknown } | null | undefined)?.shareLockReason;
  return typeof why === "string" ? why : fallback;
}
