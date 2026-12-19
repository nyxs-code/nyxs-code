import { getAuthSnapshot, getCurrentUserId } from "@/lib/auth";
import type { ProviderId } from "@/lib/models";
import { providerSecretAccount, readSecret, removeSecret } from "@/lib/secureStore";
import type { ProviderSettings, Settings } from "@/lib/settings";
import { call, CloudError, inServerTime, putCloudSecrets } from "./cloudApi";
import { canShareKey, cloudSupport, GITHUB_CLOUD_KEY, providerCloudKey, providerOfCloudKey } from "./cloudCredentials";
import { askIfRemoved, callAsDevice, cloudUnavailable, devicePublicKey, forgetGrant, listDevices, openSealed, registerDevice, renewDeviceKey, withPass, type CloudDevice } from "./devices";
import { deviceName, loadDeviceName, setDeviceName } from "./deviceName";
import { canTakeKept, CLAUDE_CLOUD_KEY, dropKept, isKept, KEPT_KEYS, keptHere, sendKept, takeKept, type KeptHere, type KeptKey } from "./keptKeys";
import { emptyLedger, expectArrival, forgetArrivals, keyDigest, ledgerAccounts, noteChange, onLedgerChange, readLedger, updateLedger, type KeyEntry, type Ledger, type PendingChange } from "./keyLedger";

// Keeps the provider keys the user chose the same on all their computers (docs/nube-spec.md,
// "Sincronizar"): when Nyxs opens, every five minutes and after a change. What the user did here
// goes first, then comes what the others have.
//
// The rule behind all of it: a key on this computer is only replaced or deleted when it is, for
// certain, the one that was shared. Any doubt leaves it as it is.

/** A credential the account has in the cloud, without its value. */
export interface CloudKeyInfo {
  key: string;
  updatedAt: string;
  /** It goes to every approved computer, not only to the cloud. */
  devices: boolean;
}

/** Where the user wants a provider's key. */
export type KeyPlace = "here" | "cloud" | "devices";

/** The app's settings, as React has them. A key arrives by changing these, and `saveSettings` puts
 *  it in the keychain: written straight there, the next save would put the old one back. */
export interface SettingsBinding {
  get: () => Settings;
  set: (change: (prev: Settings) => Settings) => void;
}

export interface CloudSyncState {
  /** Whether the account has the cloud at all; null until it's known. */
  available: boolean | null;
  /** This computer, as the account has it. */
  device: CloudDevice | null;
  devices: CloudDevice[];
  items: CloudKeyInfo[] | null;
  ledger: Ledger;
  /** Shared keys of which this computer has another of its own. */
  different: string[];
  /** What this computer has of the tokens kept in Rust, once looked at. */
  kept: Partial<Record<KeptKey, KeptHere>>;
  /** A new computer to ask the user about. */
  asking: CloudDevice | null;
  /** The server has no mail, so there's no code to send. */
  mailDisabled: boolean;
  /** Why the last sync didn't finish. */
  error: unknown;
}

const EVERY_MS = 5 * 60_000;
/** Coming back to the window syncs if the last time was longer ago than this. */
const FOCUS_MS = 60_000;
/** How often an account without the cloud asks again on its own. */
const UNAVAILABLE_MS = 60 * 60_000;

const AVAILABLE = "nyxs.cloud.available.v1::";

const initial = (): CloudSyncState => ({
  available: null,
  device: null,
  devices: [],
  items: null,
  ledger: emptyLedger(),
  different: [],
  kept: {},
  asking: null,
  mailDisabled: false,
  error: null,
});

let state = initial();
let loadedFor: string | null = null;
const listeners = new Set<() => void>();

function patch(change: Partial<CloudSyncState>): void {
  state = { ...cloudSyncState(), ...change };
  for (const l of [...listeners]) l();
}

/** The state for the account in use. Before the server answers, what was known the last time. */
export function cloudSyncState(): CloudSyncState {
  const uid = getCurrentUserId();
  if (uid !== loadedFor) {
    loadedFor = uid;
    const known = uid ? localStorage.getItem(AVAILABLE + uid) : null;
    state = { ...initial(), available: known === null ? null : known === "1", ledger: uid ? readLedger(uid) : emptyLedger() };
  }
  return state;
}

export function onCloudSync(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function setAvailable(uid: string, available: boolean): void {
  localStorage.setItem(AVAILABLE + uid, available ? "1" : "0");
  if (cloudSyncState().available !== available) patch({ available });
}

let binding: SettingsBinding | null = null;

const localKey = (settings: Settings, id: ProviderId): string => settings[id]?.apiKey?.trim() ?? "";

/** A provider with its key taken off, as disconnecting it does. */
const disconnected = (cfg: ProviderSettings): ProviderSettings => ({ ...cfg, apiKey: "", models: [], enabled: [] });

const wasShared = (entry: KeyEntry): boolean => entry.follows === "devices" || entry.received;

const time = (iso: string | undefined): number => Date.parse(iso ?? "") || 0;

// --- one sync ------------------------------------------------------------------

/** What this computer signed up as since Nyxs opened. */
let registered = "";

async function ownDevice(uid: string, devices: CloudDevice[]): Promise<CloudDevice> {
  const publicKey = await devicePublicKey(uid);
  await loadDeviceName();
  const as = `${uid}|${publicKey}|${deviceName()}`;
  const known = readLedger(uid).device;
  const listed = known?.publicKey === publicKey ? devices.find((d) => d.id === known.id) : undefined;
  if (listed && registered === as) return listed;
  const device = await registerDevice(publicKey);
  registered = as;
  if (known?.id !== device.id || known.publicKey !== publicKey)
    updateLedger(uid, (l) => {
      l.device = { id: device.id, publicKey };
    });
  return device;
}

/** Looks at the tokens kept in Rust. One that isn't the one that was shared was changed here by the
 *  user (GitHub connected again, or disconnected). One the keychain doesn't give says nothing. */
async function lookAtKept(uid: string): Promise<void> {
  const kept: CloudSyncState["kept"] = {};
  for (const key of KEPT_KEYS) {
    const mine = await keptHere(uid, key).catch(() => null);
    if (!mine) continue;
    kept[key] = mine;
    const { entries, pending } = readLedger(uid);
    const entry = entries[key];
    if (pending[key]?.op === "delete") continue;
    if (!mine.digest ? entry || pending[key] : entry && entry.digest !== mine.digest && !pending[key]) noteChange(uid, key, mine.digest, false);
  }
  patch({ kept });
}

/** Codes of a 4xx that say nothing of what was sent. */
const NOT_ABOUT_IT = new Set(["device_required", "device_revoked", "not_allowed", "not_found"]);

/** The server turned down what was sent, and will again. */
const refused = (e: unknown): boolean =>
  e instanceof CloudError && (e.status === 400 || e.status === 403 || e.status === 409) && !!e.code && !NOT_ABOUT_IT.has(e.code);

/** When a change was made, in the server's time and always after the version it was made over. */
function changedAt(change: PendingChange, entry: KeyEntry | undefined): string {
  const over = Math.max(time(entry?.version), time(change.over));
  return new Date(Math.max(inServerTime(time(change.at) || Date.now()), over + 1)).toISOString();
}

/** The approved computers that have a key as it was at `updatedAt`, but for one. */
export const holders = (devices: CloudDevice[], updatedAt: string, except?: string): CloudDevice[] =>
  devices.filter((d) => d.id !== except && d.status === "approved" && !!d.syncedAt && time(d.syncedAt) >= time(updatedAt));

/** Sends what the user changed here. A change the server refuses is dropped, and said. */
async function push(uid: string, device: CloudDevice | null, listed: CloudKeyInfo[]): Promise<{ items: CloudKeyInfo[]; failed: unknown }> {
  const send = <T>(path: string, init: { method: string; body?: unknown }): Promise<T> =>
    device ? callAsDevice<T>(uid, device.id, path, init) : call<T>(path, init);
  let items = listed;
  let failed: unknown = null;
  for (const [key, change] of Object.entries(readLedger(uid).pending)) {
    const kept = isKept(key) ? key : null;
    const id = providerOfCloudKey(key);
    const settings = binding?.get();
    if (!settings || (!id && !kept)) continue;
    const entry = readLedger(uid).entries[key];
    const at = changedAt(change, entry);
    /** Done with this change, unless the user made another one meanwhile. */
    const settle = (then?: (l: Ledger) => unknown) =>
      updateLedger(uid, (l) => {
        if (l.pending[key]?.at !== change.at || l.pending[key]?.op !== change.op) return;
        delete l.pending[key];
        then?.(l);
      });
    try {
      if (change.op === "delete") {
        try {
          await send(`/secrets/${encodeURIComponent(key)}?changedAt=${encodeURIComponent(at)}`, { method: "DELETE" });
        } catch (e) {
          if (!(e instanceof CloudError)) throw e;
          // Changed later on another computer: that one wins, and arrives now.
          if (e.code === "changed_since") {
            settle();
            continue;
          }
          // It wasn't there: done. (With a pass refused for a computer the account forgot, the
          // key may still be there, so that isn't an answer about it.)
          if (e.status !== 404 || items.some((i) => i.key === key)) throw e;
        }
        // This computer keeps its copy, now only its own.
        settle((l) => {
          delete l.entries[key];
          l.declined = l.declined.filter((k) => k !== key);
        });
        items = items.filter((i) => i.key !== key);
        continue;
      }
      const value = id ? localKey(settings, id) : "";
      // The keychain didn't give it this time: it goes when it does.
      if (kept ? !state.kept[kept]?.digest : !value) continue;
      const there = items.find((i) => i.key === key);
      const everywhere = change.devices ?? (entry?.follows === "devices" ? true : undefined);
      // Its address changed here: the key is of another server now.
      if (id && (everywhere ? !canShareKey(id, settings) : !cloudSupport(id, settings).ok)) {
        settle((l) => delete l.entries[key]);
        continue;
      }
      type Answer = { items?: CloudKeyInfo[] };
      const how = { changedAt: at, ...(everywhere === undefined ? {} : { devices: everywhere }) };
      let out: Answer;
      let digest: string;
      if (kept) {
        const put = (pass?: string) => sendKept<Answer>(uid, kept, how, pass);
        ({ answer: out, digest } = await (device ? withPass(uid, device.id, put) : put()));
      } else {
        out = await send<Answer>("/secrets", { method: "PUT", body: { items: [{ key, value, ...how }] } });
        digest = await keyDigest(value);
      }
      items = out.items ?? items;
      const now = items.find((i) => i.key === key);
      const left = there?.devices && now && !now.devices ? holders(state.devices, there.updatedAt, device?.id).map((d) => d.name) : [];
      settle((l) => {
        // Not in the answer: deleted on another computer after this change, and `deleted` will say it.
        if (!now) return;
        l.entries[key] = { version: now.updatedAt, digest, follows: now.devices ? "devices" : "cloud", received: false, ...(kept && state.kept[kept]?.connector ? { connector: state.kept[kept].connector } : {}), ...(left.length ? { keptIn: left } : {}) };
        l.declined = l.declined.filter((k) => k !== key);
      });
    } catch (e) {
      if (!refused(e)) throw e;
      failed = e;
      settle();
    }
  }
  return { items, failed };
}

interface Arrived {
  items: { key: string; value: string; updatedAt: string }[];
  /** The tokens that stay in Rust, which gives their digest instead. */
  kept: { key: KeptKey; digest: string; updatedAt: string }[];
  deleted: { key: string; deletedAt: string }[];
}

function parseArrived(raw: string): Arrived {
  const data = JSON.parse(raw) as { items?: (Arrived["items"][number] & { digest?: string })[]; deleted?: Arrived["deleted"] } | null;
  const items = (Array.isArray(data?.items) ? data.items : []).filter((i) => typeof i?.key === "string" && !!time(i.updatedAt));
  return {
    items: items.filter((i) => !isKept(i.key) && typeof i.value === "string" && !!i.value.trim()),
    kept: items.flatMap(({ key, digest, updatedAt }) => (isKept(key) && digest ? [{ key, digest, updatedAt }] : [])),
    deleted: (Array.isArray(data?.deleted) ? data.deleted : []).filter((d) => typeof d?.key === "string" && !!time(d.deletedAt)),
  };
}

/** Puts a key in the settings, or takes it off with an empty one, if it's still `from`. */
function place(id: ProviderId, from: string, to: string, entry: KeyEntry | null): void {
  expectArrival(providerCloudKey(id), to, entry);
  binding?.set((prev) => {
    if (localKey(prev, id) !== from) return prev;
    return { ...prev, [id]: to ? { ...prev[id], apiKey: to } : disconnected(prev[id]) };
  });
}

/** Whether a provider with no key in the app has none in the keychain either: it may not have
 *  answered when Nyxs opened. One that is the shared key, old or new, doesn't count. */
async function reallyEmpty(uid: string, id: ProviderId, value: string, entry: KeyEntry | undefined): Promise<boolean> {
  try {
    const kept = (await readSecret(providerSecretAccount(id, uid)))?.trim();
    return !kept || kept === value || (await keyDigest(kept)) === entry?.digest;
  } catch {
    return false;
  }
}

/** The same as `pull` does with the providers' keys, for the tokens kept in Rust. Answers the ones of
 *  which this computer has another of its own. */
async function pullKept(uid: string, device: string, sealed: string, arrived: Arrived): Promise<string[]> {
  const different: string[] = [];
  let changed = false;
  for (const { key, digest, updatedAt } of arrived.kept) {
    // The keychain didn't say what's here: nothing is put over it.
    const mine = await keptHere(uid, key).catch(() => null);
    const { entries, pending, declined } = readLedger(uid);
    const entry = entries[key];
    if (!mine || pending[key]) continue;
    const follow = (received: boolean, connector = mine.connector) =>
      updateLedger(uid, (l) => {
        l.entries[key] = { version: updatedAt, digest, follows: "devices", received, ...(connector ? { connector } : {}) };
        l.declined = l.declined.filter((k) => k !== key);
      });
    const ours = !!entry && wasShared(entry) && entry.digest === mine.digest && time(updatedAt) >= time(entry.version);
    if (mine.digest === digest) follow(entry?.received ?? false);
    else if (mine.renews || (mine.digest && !ours)) different.push(key);
    else if ((mine.digest || !declined.includes(key)) && (await canTakeKept(key))) {
      follow(true, await takeKept(uid, key, device, sealed));
      changed = true;
      if (key === CLAUDE_CLOUD_KEY && !mine.digest && binding) {
        const to = binding;
        // Without its CLI here there's nothing to connect, and it can still be done by hand.
        void import("./receivedAgent").then((m) => m.connectReceivedClaude(to)).catch(() => undefined);
      }
    }
  }
  for (const { key, deletedAt } of arrived.deleted) {
    if (!isKept(key) || arrived.kept.some((i) => i.key === key)) continue;
    const { entries, pending } = readLedger(uid);
    const entry = entries[key];
    if (!entry || !wasShared(entry) || pending[key] || time(deletedAt) < time(entry.version)) continue;
    await dropKept(uid, key, entry.digest, entry.connector);
    updateLedger(uid, (l) => delete l.entries[key]);
    changed = true;
  }
  if (changed) await lookAtKept(uid);
  return different;
}

/** Brings what the other computers have. */
async function pull(uid: string, device: CloudDevice): Promise<void> {
  const out = await callAsDevice<{ sealed: string }>(uid, device.id, "/secrets/values");
  const arrived = parseArrived(await openSealed(uid, device.id, "secrets", out.sealed));
  forgetArrivals();
  const different: string[] = [];
  const read = async (id: ProviderId) => {
    const local = binding ? localKey(binding.get(), id) : "";
    return { local, localDigest: local ? await keyDigest(local) : "" };
  };
  for (const item of arrived.items) {
    const id = providerOfCloudKey(item.key);
    if (!id || !binding) continue;
    const value = item.value.trim();
    const digest = await keyDigest(value);
    const empty = !localKey(binding.get(), id) && (await reallyEmpty(uid, id, value, readLedger(uid).entries[item.key]));
    const { local, localDigest } = await read(id);
    const l = readLedger(uid);
    const entry = l.entries[item.key];
    if (l.pending[item.key]) continue;
    if (!canShareKey(id, binding.get())) {
      if (local) different.push(item.key);
      continue;
    }
    const follow: KeyEntry = { version: item.updatedAt, digest, follows: "devices", received: true };
    if (local === value) {
      if (entry?.version !== item.updatedAt || entry.follows !== "devices" || entry.digest !== digest)
        updateLedger(uid, (x) => {
          x.entries[item.key] = { ...follow, received: entry?.received ?? false };
          x.declined = x.declined.filter((k) => k !== item.key);
        });
    } else if (!local) {
      if (empty && !l.declined.includes(item.key)) place(id, "", value, follow);
    } else if (!entry || !wasShared(entry) || entry.digest !== localDigest) different.push(item.key);
    else if (time(item.updatedAt) >= time(entry.version)) place(id, local, value, follow);
  }
  for (const gone of arrived.deleted) {
    const id = providerOfCloudKey(gone.key);
    if (!id || !binding) continue;
    const { local, localDigest } = await read(id);
    const l = readLedger(uid);
    const entry = l.entries[gone.key];
    if (!entry || !wasShared(entry) || l.pending[gone.key]) continue;
    if (time(gone.deletedAt) < time(entry.version) || arrived.items.some((i) => i.key === gone.key)) continue;
    if (local && localDigest === entry.digest) place(id, local, "", null);
    // Not the one that was shared: it's the user's, and from now on only theirs.
    else if (local) updateLedger(uid, (x) => delete x.entries[gone.key]);
  }
  patch({ different: [...different, ...(await pullKept(uid, device.id, out.sealed, arrived))] });
}

/** What the list says of the keys this computer follows. */
function reconcile(uid: string, items: CloudKeyInfo[]): void {
  const shared = items.filter((i) => i.devices).map((i) => i.key);
  updateLedger(uid, (l) => {
    l.shared = shared;
    l.declined = l.declined.filter((k) => shared.includes(k));
    for (const [key, entry] of Object.entries(l.entries)) {
      if (l.pending[key]) continue;
      const there = items.find((i) => i.key === key);
      if (entry.follows === "devices" && there && !there.devices) l.entries[key] = { ...entry, follows: "none" };
      if (entry.follows === "cloud" && !there) delete l.entries[key];
    }
  });
}

async function readItems(): Promise<CloudKeyInfo[]> {
  const out = await call<{ items?: CloudKeyInfo[] }>("/secrets");
  return Array.isArray(out?.items) ? out.items : [];
}

async function syncOnce(uid: string): Promise<void> {
  let listed: CloudDevice[];
  try {
    listed = await listDevices();
  } catch (e) {
    // A proxy answers 404 while the server is replaced: it only means there is no cloud for an account
    // that wasn't known to have it.
    const told = e instanceof CloudError && (e.code === "cloud_disabled" || e.code === "not_allowed");
    if (!cloudUnavailable(e) || (cloudSyncState().available && !told)) throw e;
    return setAvailable(uid, false);
  }
  setAvailable(uid, true);
  let device: CloudDevice | null = null;
  let unregistered: unknown = null;
  try {
    device = await ownDevice(uid, listed);
  } catch (e) {
    // Without a place among the account's computers (too many, a keychain that doesn't answer) the
    // rest can still be shown.
    if (e instanceof CloudError && !refused(e)) throw e;
    unregistered = e;
  }
  const others = listed.filter((d) => d.id !== device?.id);
  if (device?.status === "revoked") {
    await dropShared(uid);
    patch({ device, devices: others, items: await readItems(), different: [], asking: null });
    return;
  }
  patch({ device, devices: device ? [...others, device] : others });
  await lookAtKept(uid);
  const sent = await push(uid, device, await readItems());
  reconcile(uid, sent.items);
  patch({ items: sent.items });
  let asking: CloudDevice | null = null;
  if (device?.status === "approved") {
    await pull(uid, device);
    const { asked } = readLedger(uid);
    asking = others.find((d) => d.status === "pending" && !asked.includes(d.id)) ?? null;
  }
  patch({ asking });
  const failed = sent.failed ?? unregistered;
  if (failed) throw failed;
}

// --- a computer that was removed -------------------------------------------------

/** Takes off this computer the keys it shared with the account it was removed from. */
async function dropShared(uid: string): Promise<void> {
  forgetGrant();
  const mine = uid === getCurrentUserId() ? binding : null;
  let all = true;
  for (const [key, entry] of Object.entries(readLedger(uid).entries)) {
    const id = providerOfCloudKey(key);
    if (isKept(key) && wasShared(entry)) {
      try {
        await dropKept(uid, key, entry.digest, entry.connector);
      } catch {
        all = false;
        continue;
      }
    }
    if (id && wasShared(entry)) {
      const account = providerSecretAccount(id, uid);
      try {
        const value = (mine && localKey(mine.get(), id)) || (await readSecret(account))?.trim() || "";
        if (value && (await keyDigest(value)) === entry.digest) {
          await removeSecret(account);
          if (mine) place(id, value, "", null);
        }
      } catch {
        // A keychain that doesn't answer: its entry stays, and it's tried again.
        all = false;
        continue;
      }
    }
    updateLedger(uid, (l) => delete l.entries[key]);
  }
  updateLedger(uid, (l) => {
    if (l.device && all) l.device.removed = true;
    l.pending = {};
    l.declined = [];
    l.shared = [];
  });
}

/** For accounts whose session is no longer good: asks whether this computer was removed from them,
 *  and only then takes off the keys they shared. */
export async function checkRemoved(accounts: string[] = ledgerAccounts()): Promise<void> {
  for (const uid of accounts) {
    const { device, entries } = readLedger(uid);
    if (!device || device.removed || !Object.values(entries).some(wasShared)) continue;
    if (await askIfRemoved(device).catch(() => false)) await dropShared(uid);
  }
}

// --- when ------------------------------------------------------------------------

let last = 0;

async function sync(): Promise<void> {
  const uid = getCurrentUserId();
  if (!uid || !binding) return;
  if (!getAuthSnapshot()) return checkRemoved([uid]);
  last = Date.now();
  try {
    await syncOnce(uid);
    if (state.error) patch({ error: null });
  } catch (e) {
    const code = e instanceof CloudError ? e.code : undefined;
    if (code === "cloud_disabled" || code === "not_allowed") return setAvailable(uid, false);
    if (code === "device_revoked") {
      registered = "";
      await dropShared(uid);
      patch({ device: state.device && { ...state.device, status: "revoked" }, devices: state.devices.filter((d) => d.id !== state.device?.id), different: [], asking: null, error: null });
      return;
    }
    // The account forgot this computer (too many were waiting): it signs up again the next time.
    if (code === "not_found") registered = "";
    if (e instanceof CloudError && e.status === 401) await checkRemoved([uid]);
    patch({ error: e });
  }
}

let running: Promise<void> = Promise.resolve();
let waiting: Promise<void> | null = null;

/** Syncs, one at a time. The answer is of a sync that began after this was called. */
export function syncNow(): Promise<void> {
  if (waiting) return waiting;
  running = running.then(() => {
    waiting = null;
    return sync().catch((e: unknown) => console.warn("cloud: the sync stopped", e));
  });
  waiting = running;
  return running;
}

/** Starts keeping the keys up to date, against the app's settings. Answers how to stop. */
export function startKeySync(settings: SettingsBinding): () => void {
  binding = settings;
  const stopLedger = onLedgerChange((uid, byUser) => {
    if (uid !== getCurrentUserId()) return;
    patch({ ledger: readLedger(uid) });
    if (byUser) void syncNow();
  });
  const look = (every: number) => {
    if (Date.now() - last >= (cloudSyncState().available === false ? UNAVAILABLE_MS : every)) void syncNow();
  };
  const onFocus = () => look(FOCUS_MS);
  const timer = setInterval(() => look(0), EVERY_MS);
  window.addEventListener("focus", onFocus);
  window.addEventListener("online", onFocus);
  void syncNow();
  return () => {
    stopLedger();
    clearInterval(timer);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("online", onFocus);
    if (binding === settings) binding = null;
  };
}

// --- what the user does -----------------------------------------------------------

function me(): { uid: string; id: string } {
  const uid = getCurrentUserId();
  if (!uid || !state.device) throw new CloudError("This computer isn't in the account yet.", 403, "device_required");
  return { uid, id: state.device.id };
}

/** Puts a provider's key where the user chose. Without a connection it's noted, and goes later. */
export const shareKey = (id: ProviderId, where: KeyPlace): Promise<void> => shareCloudKey(providerCloudKey(id), where);

/** The same by the key's name in the cloud, for GitHub's token and Claude Code's too. */
export async function shareCloudKey(key: string, where: KeyPlace): Promise<void> {
  const uid = getCurrentUserId();
  if (!uid) return;
  const at = new Date().toISOString();
  const over = cloudSyncState().items?.find((i) => i.key === key)?.updatedAt;
  updateLedger(uid, (l) => {
    l.pending[key] = where === "here" ? { op: "delete", at, over } : { op: "put", at, over, devices: where === "devices" };
  });
  await syncNow();
}

/** Puts in the cloud, and nowhere else, a token the user pasted, in place of the one it had. */
export async function pasteToCloud(key: KeptKey, token: string): Promise<void> {
  await putCloudSecrets([{ key, value: token.trim() }]);
  const uid = getCurrentUserId();
  // The cloud's is no longer this computer's.
  if (uid)
    updateLedger(uid, (l) => {
      delete l.entries[key];
      delete l.pending[key];
    });
  await syncNow();
}

/** Takes again a shared key the user had taken off this computer. */
export async function takeKeyHere(key: string): Promise<void> {
  const uid = getCurrentUserId();
  if (!uid) return;
  updateLedger(uid, (l) => {
    l.declined = l.declined.filter((k) => k !== key);
  });
  await syncNow();
}

/** The user was asked about a new computer: they aren't again. */
export function answered(device: string): void {
  const uid = getCurrentUserId();
  if (uid)
    updateLedger(uid, (l) => {
      l.asked = [...l.asked.filter((d) => d !== device), device].slice(-50);
    });
  patch({ asking: null });
}

export async function approveDevice(device: string): Promise<void> {
  const { uid, id } = me();
  await callAsDevice(uid, id, `/devices/${device}/approve`, { method: "POST" });
  await syncNow();
}

/** Removes a computer, which signs it out too. `sameSession`: it uses the very session of this one,
 *  so that was copied, and only signing out everywhere ends it. */
export async function removeDevice(device: string): Promise<{ sameSession: boolean }> {
  const { uid, id } = me();
  const out = await callAsDevice<{ sameSession?: boolean }>(uid, id, `/devices/${device}`, { method: "DELETE" });
  await syncNow();
  return { sameSession: out?.sameSession === true };
}

export async function renameDevice(name: string): Promise<void> {
  setDeviceName(name);
  await syncNow();
}

/** How long a code works when the server doesn't say. */
const CODE_SECONDS = 600;

/** Emails a code to approve this computer with, in the language `lang`. Answers how many seconds it
 *  has left: asked again within a minute, the server sends nothing and it's still the one before. */
export async function sendDeviceCode(lang: string): Promise<number> {
  const { uid, id } = me();
  try {
    const out = await callAsDevice<{ expiresIn?: number }>(uid, id, `/devices/${id}/code`, { method: "POST", body: { lang } });
    return typeof out?.expiresIn === "number" ? out.expiresIn : CODE_SECONDS;
  } catch (e) {
    if (e instanceof CloudError && e.code === "mail_disabled") patch({ mailDisabled: true });
    if (e instanceof CloudError && e.code === "already_approved") await syncNow();
    throw e;
  }
}

export async function confirmDeviceCode(code: string): Promise<void> {
  const { uid, id } = me();
  try {
    await callAsDevice(uid, id, `/devices/${id}/confirm`, { method: "POST", body: { code } });
  } catch (e) {
    if (!(e instanceof CloudError) || e.code !== "already_approved") throw e;
  }
  await syncNow();
}

/** Signs up again a computer that was removed. For the account it's a new one, and waits. */
export async function addDeviceAgain(): Promise<void> {
  const uid = getCurrentUserId();
  if (!uid) return;
  await renewDeviceKey(uid);
  forgetGrant();
  registered = "";
  await syncNow();
}

/** Where a provider's key is, as Settings shows it: the user's choice, also before it's sent. */
export function keyPlace(s: CloudSyncState, key: string): KeyPlace {
  const pending = s.ledger.pending[key];
  if (pending?.op === "delete") return "here";
  if (pending?.devices !== undefined) return pending.devices ? "devices" : "cloud";
  const item = s.items?.find((i) => i.key === key);
  if (!item || s.different.includes(key)) return "here";
  return item.devices ? "devices" : "cloud";
}

/** Whether the cloud has a token the user didn't share from here: pasted, or another computer's. */
export function isAnothers(s: CloudSyncState, key: string): boolean {
  const item = s.items?.find((i) => i.key === key);
  return !!item && !item.devices && !s.ledger.entries[key] && !s.ledger.pending[key];
}

/** Whether the sessions in the cloud can sign in to GitHub, to clone, push and open pull requests
 *  in the user's name. Null until the cloud says what it has. */
export function cloudHasGithub(s: CloudSyncState = cloudSyncState()): boolean | null {
  if (!s.items) return null;
  return s.ledger.pending[GITHUB_CLOUD_KEY]?.op !== "delete" && s.items.some((i) => i.key === GITHUB_CLOUD_KEY);
}

/** For tests: as if Nyxs had just opened. */
export function resetKeySync(): void {
  state = initial();
  loadedFor = null;
  registered = "";
  binding = null;
  running = Promise.resolve();
  waiting = null;
  last = 0;
  forgetGrant();
  forgetArrivals();
}
