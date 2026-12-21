import type { Artifact } from "../types";
import { blockingLock, describeLock, lockIncludes, parseRegionTarget, REGION_ATTR } from "./locks";
import { currentUserId, locksNow } from "./sync";
import type { ShareLock } from "./types";

// What the agent is told about a shared artifact before it writes, with the server's own rules
// (role, then locks). The server checks again; this is so the model knows why and what's left.

const ownerName = (a: Artifact) => a.share?.owner.name?.trim() || a.share?.owner.email || "its owner";

/** One line on how the artifact is shared, for list_artifacts and read_artifact. */
export function shareSummary(a: Artifact): string {
  const s = a.share;
  if (!s) return "";
  const role = s.role === "owner" ? "the user owns it" : s.role === "editor" ? `the user can edit it; owner ${ownerName(a)}` : `read-only for the user; owner ${ownerName(a)}`;
  return `shared (${role}${s.deletedAt ? "; deleted by its owner, read-only" : ""})`;
}

/** The locks that hold for the user, in words. */
export function locksSummary(a: Artifact, locks: ShareLock[]): string {
  const me = currentUserId();
  if (!a.share || a.share.role === "owner" || me === null) {
    if (!locks.length) return "";
    return `Locks the user (the owner) set for others: ${locks.map((l) => l.target).join(", ")}.`;
  }
  const mine = locks.filter((l) => lockIncludes(l, me));
  if (!mine.length) return "";
  return `Locked for the user (only ${ownerName(a)} can change these): ${mine.map((l) => describeLock(l, ownerName(a))).join("; ")}.`;
}

/**
 * Throws, with what to tell the model, when the user (and so their agent) can't write the
 * artifact at all: a viewer, or one its owner deleted. Otherwise resolves with a check of each
 * write of `part` (from `before` to `after`) against the locks as the server has them now, which
 * throws when the write would break one.
 */
export async function agentWriteGuard(a: Artifact, part: string): Promise<(before: string, after: string | null) => void> {
  const s = a.share;
  if (!s) return () => undefined;
  if (s.role === "viewer") {
    throw new Error(`Artifact ${a.id} ("${a.name}") is shared with the user read-only (viewer; its owner is ${ownerName(a)}): it can't be changed. Tell the user; the owner can make them an editor.`);
  }
  if (s.deletedAt) throw new Error(`Artifact ${a.id} ("${a.name}") was deleted by its owner ${ownerName(a)}: it can only be read now.`);
  const me = currentUserId();
  if (s.role === "owner" || me === null) return () => undefined;
  const locks = await locksNow(a.id);
  return (before, after) => {
    const lock = blockingLock(a, locks, part, before, after, me);
    if (lock) throw new Error(lockMessage(a, lock));
  };
}

export function lockMessage(a: Artifact, lock: ShareLock): string {
  const owner = ownerName(a);
  const region = parseRegionTarget(lock.target);
  const rest =
    lock.target === "artifact"
      ? "Nothing in it can be changed."
      : region
        ? `Keep the element with ${REGION_ATTR}="${region.regionId}" exactly as it is (and in place) and change only the rest.`
        : "Leave that part as it is; the rest can be changed.";
  return `Can't make this change to artifact ${a.id} ("${a.name}"): ${describeLock(lock, owner)}. Only ${owner} can change it. ${rest} Tell the user if what they asked needs it.`;
}
