import { useSyncExternalStore } from "react";
import { accountKey } from "@/lib/accountScope";
import type { ProviderId } from "@/lib/models";
import type { Settings } from "@/lib/settings";
import { cloudSupport, CLI_CLOUD_KEYS, providerCloudKey } from "./cloudCredentials";
import { keyPlace, type CloudSyncState } from "./keySync";

// Where each provider works, as Settings › Providers says it: this computer, the cloud and the
// projects that run there. A provider is connected once, and what the cloud needs goes with it
// (docs/nube-spec.md, "Conectar una vez").

/** What this computer remembers for that, per account. */
export interface PlaceNotes {
  /** The agents the user wants only here: their missing cloud isn't pointed out. */
  onlyHere: ProviderId[];
  /** Codex's own sign-in inside the cloud computer, as it was last seen; null when it never was. */
  codex: "in" | "out" | null;
  /** When Claude Code's token was made, and which one it is: it lasts a year. */
  claude: { digest: string; at: number } | null;
}

const KEY = "nyxs.cloud.places.v1";
const NONE: PlaceNotes = { onlyHere: [], codex: null, claude: null };

let raw: string | null = null;
let notes = NONE;
const listeners = new Set<() => void>();

export function placeNotes(): PlaceNotes {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(accountKey(KEY));
  } catch {
    // What is in memory serves.
    return notes;
  }
  if (stored === raw) return notes;
  raw = stored;
  try {
    const v = JSON.parse(stored ?? "null") as Partial<PlaceNotes> | null;
    notes = {
      onlyHere: Array.isArray(v?.onlyHere) ? v.onlyHere : [],
      codex: v?.codex === "in" || v?.codex === "out" ? v.codex : null,
      claude: typeof v?.claude?.digest === "string" && typeof v.claude.at === "number" ? v.claude : null,
    };
  } catch {
    notes = NONE;
  }
  return notes;
}

export function notePlaces(change: Partial<PlaceNotes>): void {
  const next = { ...placeNotes(), ...change };
  raw = JSON.stringify(next);
  notes = next;
  try {
    localStorage.setItem(accountKey(KEY), raw);
  } catch {
    // Known for this run.
  }
  for (const l of [...listeners]) l();
}

/** Whether the user keeps an agent to this computer. */
export function keepOnlyHere(id: ProviderId, only: boolean): void {
  const rest = placeNotes().onlyHere.filter((x) => x !== id);
  notePlaces({ onlyHere: only ? [...rest, id] : rest });
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};
export const usePlaceNotes = (): PlaceNotes => useSyncExternalStore(subscribe, placeNotes);

const DAY_MS = 24 * 60 * 60_000;
const CLAUDE_LASTS_MS = 365 * DAY_MS;
/** From here on, its end is said where it can be renewed. */
const SOON_MS = 30 * DAY_MS;

/** When the cloud's access to Claude Code ends, if its token was made on this computer. */
export function claudeEnds(sync: CloudSyncState, { claude }: PlaceNotes): number | null {
  const key = CLI_CLOUD_KEYS["claude-code"];
  if (!claude || !sync.items?.some((i) => i.key === key) || sync.ledger.entries[key]?.digest !== claude.digest) return null;
  return claude.at + CLAUDE_LASTS_MS;
}

export const endsSoon = (ends: number | null, now = Date.now()): boolean => ends !== null && ends - now < SOON_MS;

/**
 * `all`: this computer, the cloud and its projects. `cloud`: the projects in the cloud can't use it
 * yet. `cloudOnly`: connected there and not here. `missing`: an agent the cloud could have too.
 * `expiring`: the cloud's access ends soon. `here`: only this computer. Null when there's nothing to
 * tell: no cloud, or it hasn't said.
 */
export type Reach = "all" | "cloud" | "cloudOnly" | "missing" | "expiring" | "here";

export function reachOf(id: ProviderId, on: boolean, settings: Settings, sync: CloudSyncState, notes: PlaceNotes): Reach | null {
  // The Nyxs model comes with the account: there is nothing to connect anywhere.
  if (id === "nyxs" || sync.available !== true || !sync.items) return null;
  const support = cloudSupport(id, settings);
  if (!support.ok) return on ? "here" : null;
  const stored = sync.items.some((i) => i.key === support.key);
  const missing = notes.onlyHere.includes(id) ? "here" : "missing";
  if (id === "codex-cli") {
    if (!on) return null;
    if (notes.codex === "in") return "cloud";
    if (stored) return "all";
    return notes.codex === "out" ? missing : null;
  }
  if (id === "claude-code") {
    if (!stored) return on ? missing : null;
    if (!on) return "cloudOnly";
    return endsSoon(claudeEnds(sync, notes)) ? "expiring" : "all";
  }
  if (!on) return stored ? "cloudOnly" : null;
  // Another key than this computer's is there all the same.
  return stored || keyPlace(sync, support.key) !== "here" ? "all" : "here";
}

/** Whether what would run there has nothing to sign in to `provider` with. False while the cloud
 *  hasn't said what it has. `thread`: a project's, which runs apart from the cloud computer and
 *  doesn't see the sign-in there. */
export function lacksCredential(provider: ProviderId, settings: Settings, sync: CloudSyncState, notes: PlaceNotes, thread = false): boolean {
  const support = cloudSupport(provider, settings);
  if (!support.ok || !sync.items) return false;
  const has = (key: string) => sync.items!.some((i) => i.key === key);
  if (has(support.key)) return false;
  if (provider === "codex-cli") return thread || notes.codex === "out";
  // There Claude Code can also run on the user's Anthropic key.
  return !(thread && provider === "claude-code" && has(providerCloudKey("anthropic")));
}
