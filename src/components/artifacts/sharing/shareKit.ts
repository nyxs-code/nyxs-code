import type { ShareLock, ShareMember, ShareRole } from "@/lib/artifacts/sharing";
import type { Translations } from "@/locales/types";

type T = Translations["artifacts"];

export const roleLabel = (t: T, role: ShareRole): string => (role === "owner" ? t.roleOwner : role === "editor" ? t.roleEditor : t.roleViewer);

/** An ISO date from the server as milliseconds, or now when it can't be read. */
export const isoMs = (iso: string | number | null | undefined): number => {
  const ms = typeof iso === "number" ? iso : Date.parse(iso ?? "");
  return Number.isFinite(ms) ? ms : Date.now();
};

/** A lock's target for an artboard of a design: its own part, `board:<id>` (the artifact's own
 *  page is the artboard `main`). */
export const boardTarget = (boardId: string): string => `part:board:${boardId}`;

/** Who a lock holds back, in a few words: "Everyone but you" or "Locked for 2 people". */
export function lockWho(t: T, lock: Pick<ShareLock, "everyone" | "userIds">): string {
  return lock.everyone ? t.lockedForEveryone : t.lockedForN.replace("{n}", String(lock.userIds.length));
}

/** What a lock covers, for the Locks list: the whole artifact, an artboard by its title, a part
 *  of a page by its id, or another part by its name. */
export function lockTargetLabel(t: T, target: string, boardTitle?: (id: string) => string | undefined): string {
  if (target === "artifact") return t.partWhole;
  const board = /^part:board:(.+)$/.exec(target);
  if (board) return boardTitle?.(board[1]) ?? board[1];
  const region = /^region:[^#]+#(.+)$/.exec(target);
  if (region) return t.partRegion.replace("{id}", region[1]);
  return target.replace(/^part:/, "");
}

/** The people a lock can name: everyone with access but the owner. */
export const lockablePeople = (members: ShareMember[]): ShareMember[] => members.filter((m) => m.role !== "owner");

/** The lock after the user picks a row of the "Lock for" menu: "Everyone but you" alone, or the
 *  people ticked (none left takes it off). */
export function nextLock(current: Pick<ShareLock, "everyone" | "userIds"> | null, pick: "everyone" | number): { everyone: boolean; userIds: number[] } | null {
  if (pick === "everyone") return current?.everyone ? null : { everyone: true, userIds: [] };
  const ids = current && !current.everyone ? current.userIds : [];
  const userIds = ids.includes(pick) ? ids.filter((x) => x !== pick) : [...ids, pick];
  return userIds.length ? { everyone: false, userIds } : null;
}

/** Splits pasted or typed text into the addresses in it (commas, semicolons, spaces, new lines). */
export const splitEmails = (text: string): string[] => text.split(/[\s,;]+/).map((x) => x.trim().replace(/^<|>$/g, "")).filter(Boolean);

export const isEmail = (s: string): boolean => /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/.test(s);

/** The panel header's "Lock a part" (detail: the artifact's id): the page's panel starts its
 *  element picker to lock what is picked. */
export const LOCK_PART_EVENT = "nyxs:artifact-lock-part";
