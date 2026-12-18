import type { ProviderId } from "@/lib/models";
import { providerCloudKey } from "./cloudCredentials";

// What this computer knows of each provider key it shares with the account's cloud and its other
// computers (docs/nube-spec.md, "Sincronizar"): which version it has, where that came from, and the
// user's changes the server hasn't got yet. Never a key itself, only a digest to tell whether the
// one in use is still the one that was shared.
//
// A key that isn't here is the user's own, and nothing that arrives may replace or delete it. So an
// empty or damaged ledger is safe: it only stops things from happening.

/** `devices`: kept the same on every computer. `cloud`: this computer's key, also in the cloud.
 *  `none`: a copy that stopped being kept up to date when it was turned off on another computer. */
export type Follows = "devices" | "cloud" | "none";

export interface KeyEntry {
  /** The server's `updatedAt` of the key this computer has. */
  version: string;
  digest: string;
  follows: Follows;
  /** It arrived from the account, not from the user's hands here. */
  received: boolean;
  /** GitHub's token: the connector that has it. */
  connector?: string;
  /** The computers left with a copy that isn't updated, when it stopped going to all of them. */
  keptIn?: string[];
}

/** Something the user did that the server hasn't confirmed. */
export interface PendingChange {
  op: "put" | "delete";
  /** When, by this computer's clock. */
  at: string;
  /** The server's version the user was looking at, if they chose over one. */
  over?: string;
  /** For a `put`: whether it goes to every computer. Missing leaves it as it is. */
  devices?: boolean;
}

export interface Ledger {
  /** This computer, as the account has it. `removed` once it knows it was taken out. */
  device: { id: string; publicKey: string; removed?: boolean } | null;
  entries: Record<string, KeyEntry>;
  pending: Record<string, PendingChange>;
  /** Keys every computer gets and that the user took off this one: they don't come back alone. */
  declined: string[];
  /** The keys that went to every computer the last time the server was asked. */
  shared: string[];
  /** New computers the user was already asked about. */
  asked: string[];
}

const PREFIX = "nyxs.cloud.keys.v1::";

export const emptyLedger = (): Ledger => ({ device: null, entries: {}, pending: {}, declined: [], shared: [], asked: [] });

const record = <T>(v: unknown): Record<string, T> => (v && typeof v === "object" && !Array.isArray(v) ? { ...(v as Record<string, T>) } : {});
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export function readLedger(uid: string): Ledger {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFIX + uid) ?? "null") as Partial<Ledger> | null;
    if (!raw || typeof raw !== "object") return emptyLedger();
    const device = raw.device && typeof raw.device.id === "string" && typeof raw.device.publicKey === "string" ? raw.device : null;
    return { device, entries: record(raw.entries), pending: record(raw.pending), declined: list(raw.declined), shared: list(raw.shared), asked: list(raw.asked) };
  } catch {
    return emptyLedger();
  }
}

const listeners = new Set<(uid: string, byUser: boolean) => void>();

/** Told of every change; `byUser` when it's one to send. Answers how to stop. */
export function onLedgerChange(cb: (uid: string, byUser: boolean) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Changes the ledger in one go, from what is stored at that moment. */
export function updateLedger(uid: string, change: (l: Ledger) => unknown, byUser = false): Ledger {
  const next = readLedger(uid);
  const before = JSON.stringify(next);
  change(next);
  const after = JSON.stringify(next);
  if (after === before) return next;
  try {
    localStorage.setItem(PREFIX + uid, after);
  } catch {
    // Storage is full: what was stored stays, and nothing is lost but this note.
    return readLedger(uid);
  }
  for (const l of [...listeners]) l(uid, byUser);
  return next;
}

/** The accounts that have a ledger on this computer. */
export function ledgerAccounts(): string[] {
  const out: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(PREFIX)) out.push(k.slice(PREFIX.length));
  }
  return out;
}

/** Enough of a key's hash to tell it from another. */
export async function keyDigest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`nyxs-key:${value}`));
  return [...new Uint8Array(hash)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** What the sync is about to put in the settings, by cloud key: the same change seen when they are
 *  saved is the sync's, and any other is the user's. */
const arriving = new Map<string, { value: string; entry: KeyEntry | null }>();

export function expectArrival(key: string, value: string, entry: KeyEntry | null): void {
  arriving.set(key, { value, entry });
}

export const forgetArrivals = (): void => arriving.clear();

const without = (keys: string[], key: string) => keys.filter((k) => k !== key);

/** A provider's key has just changed on this computer (`saveSettings`): `next` is the new one, or
 *  empty once disconnected. */
export function noteKeyChange(uid: string, id: ProviderId, next: string): void {
  noteChange(uid, providerCloudKey(id), next);
}

/** The same for any key, by its name in the cloud. */
export function noteChange(uid: string, key: string, next: string, byUser = true): void {
  const expected = arriving.get(key);
  arriving.delete(key);
  if (expected?.value === next) {
    updateLedger(uid, (l) => {
      if (expected.entry) {
        l.entries[key] = expected.entry;
        l.declined = without(l.declined, key);
      } else delete l.entries[key];
    });
    return;
  }
  const now = readLedger(uid);
  if (!now.entries[key] && !now.pending[key] && !now.shared.includes(key)) return;
  updateLedger(
    uid,
    (l) => {
      const entry = l.entries[key];
      const pending = l.pending[key];
      if (!next) {
        // Taken off this computer only: the others, and the cloud, keep theirs.
        if (entry?.follows === "devices" || l.shared.includes(key)) l.declined = [...without(l.declined, key), key];
        delete l.entries[key];
        if (pending?.op === "put") delete l.pending[key];
        return;
      }
      if (pending?.op === "delete") return;
      if (entry?.follows === "devices" || entry?.follows === "cloud" || pending) {
        const devices = pending?.devices ?? (entry?.follows === "devices" ? true : undefined);
        l.pending[key] = { ...pending, op: "put", at: new Date().toISOString(), ...(devices === undefined ? {} : { devices }) };
        return;
      }
      delete l.entries[key];
    },
    byUser,
  );
}
