import { getCurrentUserId, getToken, knownSignedInUser } from "@/lib/auth";
import { CloudError } from "@/lib/cloud/cloudApi";
import type { SseFrame } from "@/lib/cloud/sse";
import { getLanguage } from "@/lib/i18n";
import { LocalizedError } from "@/lib/localizedError";
import { isWindowAwake } from "@/lib/windowInFront";
import { artifactById, artifactsSnapshot, deleteArtifact, ensureArtifactsLoaded, saveArtifact } from "../artifactStore";
import { onArtifactPartWrite, onArtifactRenamed, setArtifactDeleteGuard } from "../artifactWrites";
import { isArtifactType, type Artifact, type ArtifactShare } from "../types";
import { artifactStreamPath, ACCOUNT_STREAM_PATH, sharingApi, sharingError, type RawIncomingInvite, type SharingApi } from "./api";
import { localParts, pagePart, type LocalParts } from "./localParts";
import { reapplyPart } from "./merge";
import type { IncomingInvite, PresenceUser, RemoteDetails, RemotePart, RemoteSummary, ShareDetails, ShareLock } from "./types";

// Keeps shared artifacts in step with the server (docs/artefactos-compartidos-spec.md, "App"):
// publishes a local artifact, pulls the accepted ones as `shared-<uuid>`, pushes every local write
// of a shared one with the version it started from, replays the change on a 409, and writes what
// others change into local storage through the store's own commands, so the panel and the design
// editor refresh as they do after a local write.

let api: SharingApi = sharingApi;
let local: LocalParts = localParts;
let userOverride: number | null | undefined;

/** The design editor saves every 400 ms while someone works: the server gets a push after a pause. */
export const PUSH_DEBOUNCE_MS = 1200;
/** …and at least this often while the work goes on. */
const PUSH_MAX_WAIT_MS = 5000;
const PRESENCE_MS = 20_000;
/** Tries of a write that keeps meeting someone else's (409). */
const MAX_TRIES = 3;

/** The signed-in account's id, or null. */
export function currentUserId(): number | null {
  if (userOverride !== undefined) return userOverride;
  const known = knownSignedInUser()?.id;
  if (known) return known;
  const uid = Number(getCurrentUserId());
  return Number.isFinite(uid) && uid > 0 ? uid : null;
}

export const shareRole = (a: Artifact) => a.share?.role ?? null;
export const isSharedWithMe = (a: Artifact) => !!a.share && a.share.role !== "owner";

// ---- what this computer knows of each part on the server

interface Known {
  version: number;
  /** The server's content at `version`, when this run has seen it. */
  content: string | null;
}

const keyOf = (id: string, part: string) => `${id}\n${part}`;
const known = new Map<string, Known>();
/** What the last local write of each part held: a write that only stores what came from the
 *  server is told apart by it. */
const lastLocal = new Map<string, string>();
/** Parts whose last push failed for another reason than a refusal: pushed again on reconnect. */
const dirty = new Set<string>();
/** The name each shared artifact has on the server, so a rename that came from there isn't sent back. */
const remoteNames = new Map<string, string>();
/** Local deletes the server must not hear about (it told us). */
const silentDeletes = new Set<string>();

function knownOf(a: Artifact, part: string): Known {
  return known.get(keyOf(a.id, part)) ?? { version: a.share?.versions[part] ?? 0, content: null };
}

function setKnown(id: string, part: string, version: number, content: string | null): void {
  known.set(keyOf(id, part), { version, content });
  persistVersions(id);
}

/** A design's `launch` (where its editor opens) is each person's own: it doesn't count as a change. */
function comparable(part: string, text: string): string {
  if (part !== "design") return text;
  try {
    const { launch: _l, ...rest } = JSON.parse(text) as Record<string, unknown>;
    return JSON.stringify(rest);
  } catch {
    return text;
  }
}

const sameContent = (part: string, a: string | null | undefined, b: string | null | undefined) => a != null && b != null && (a === b || comparable(part, a) === comparable(part, b));

// ---- saving `share` in the artifact's details

const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();

function persistVersions(id: string): void {
  if (persistTimers.has(id)) return;
  persistTimers.set(
    id,
    setTimeout(() => {
      persistTimers.delete(id);
      void track(saveShare(id, {}));
    }, 800),
  );
}

/** Saves the artifact's `share` with the versions known now and `patch` on top. */
async function saveShare(id: string, patch: Partial<ArtifactShare>, rest: Partial<Artifact> = {}): Promise<Artifact | null> {
  const a = artifactById(id);
  if (!a?.share) return null;
  const versions = { ...a.share.versions };
  const prefix = `${id}\n`;
  for (const [k, v] of known) if (k.startsWith(prefix)) versions[k.slice(prefix.length)] = v.version;
  const next: Artifact = { ...a, ...rest, share: { ...a.share, versions, ...patch } };
  await saveArtifact(next);
  return next;
}

// ---- errors the UI shows

export interface ShareSyncError {
  localId: string;
  part?: string;
  error: unknown;
}

const errorListeners = new Set<(e: ShareSyncError) => void>();

/** Pushes and pulls happen behind the user's back: what failed is told here. */
export function onShareSyncError(l: (e: ShareSyncError) => void): () => void {
  errorListeners.add(l);
  return () => errorListeners.delete(l);
}

function report(localId: string, part: string | undefined, e: unknown): void {
  console.warn(`[sharing] ${localId}${part ? ` ${part}` : ""}:`, e);
  const error = sharingError(e);
  errorListeners.forEach((l) => l({ localId, part, error }));
}

const conflictError = () => new LocalizedError("sharedArtifactConflict", {}, "Someone changed this at the same time and your change couldn't be merged. Their version is shown; yours is in the history.");
const readOnlyError = () => new LocalizedError("sharedArtifactReadOnly", {}, "You can only view this artifact.");
const notOwnerError = () => new LocalizedError("sharedArtifactNotOwner", {}, "Only the artifact's owner can do that.");
const goneError = () => new LocalizedError("sharedArtifactGone", {}, "This artifact isn't shared with you any more.");

const isCode = (e: unknown, ...codes: string[]) => e instanceof CloudError && !!e.code && codes.includes(e.code);
const isStatus = (e: unknown, ...statuses: number[]) => e instanceof CloudError && statuses.includes(e.status);

// ---- work in flight, so tests (and nothing else) can wait for it

const inflight = new Set<Promise<unknown>>();

function track<T>(p: Promise<T>): Promise<T> {
  inflight.add(p);
  void p.then(
    () => inflight.delete(p),
    () => inflight.delete(p),
  );
  return p;
}

// ---- pushing local writes

interface Pending {
  content: string;
  timer: ReturnType<typeof setTimeout> | null;
  since: number;
}

const pending = new Map<string, Pending>();
const chains = new Map<string, Promise<unknown>>();

/** One push at a time per part, in order. */
function chained<T>(key: string, run: () => Promise<T>): Promise<T> {
  const next = (chains.get(key) ?? Promise.resolve()).then(run, run);
  const tail = next.catch(() => undefined);
  chains.set(key, tail);
  void tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  return track(next);
}

function schedulePush(id: string, part: string, content: string, delay: number): void {
  const key = keyOf(id, part);
  const now = Date.now();
  const was = pending.get(key);
  if (was?.timer) clearTimeout(was.timer);
  const since = was?.since ?? now;
  const wait = Math.max(0, Math.min(delay, since + PUSH_MAX_WAIT_MS - now));
  const p: Pending = { content, timer: null, since };
  pending.set(key, p);
  const fire = () => {
    p.timer = null;
    void chained(key, () => pushNow(id, part)).catch((e) => report(id, part, e));
  };
  if (wait === 0) fire();
  else p.timer = setTimeout(fire, wait);
}

/** Sends now every push still waiting for its pause. */
export async function flushSharingPushes(): Promise<void> {
  for (const [key, p] of pending) {
    if (!p.timer) continue;
    clearTimeout(p.timer);
    p.timer = null;
    const [id, part] = key.split("\n");
    void chained(key, () => pushNow(id, part)).catch((e) => report(id, part, e));
  }
  await sharingSettled();
}

/** Waits until no push, pull or stream frame is being handled. */
export async function sharingSettled(): Promise<void> {
  while (inflight.size) await Promise.allSettled([...inflight]);
}

/** The change replayed on `theirs`; `base` is null when this run never saw what it started from. */
type Reapply = (base: string | null, mine: string, theirs: string) => string | null;

/**
 * PUTs `content` over the version this computer knows, replaying it on whatever someone else wrote
 * meanwhile (409) up to `tries` times. Resolves with what the server now holds. A change that can't
 * be replayed leaves the server's content in `known` and throws `sharedArtifactConflict`.
 */
async function putWithRetry(a: Artifact, part: string, content: string, reapply: Reapply, tries = MAX_TRIES): Promise<string> {
  const remoteId = a.share!.remoteId;
  let k = knownOf(a, part);
  let base = k.content;
  let mine = content;
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await api.putPart(remoteId, part, k.version, mine);
      setKnown(a.id, part, r.version, mine);
      dirty.delete(keyOf(a.id, part));
      return mine;
    } catch (e) {
      if (!(e instanceof CloudError && e.status === 409)) throw e;
      const version = Number(e.data?.version) || 0;
      const theirs = typeof e.data?.content === "string" ? e.data.content : "";
      setKnown(a.id, part, version, theirs);
      const next = attempt < tries ? reapply(base, mine, theirs) : null;
      if (next === null) throw conflictError();
      k = { version, content: theirs };
      base = theirs;
      mine = next;
    }
  }
}

/** Writes the server's content of a part here, without pushing it back. */
async function writeLocal(a: Artifact, part: string, content: string): Promise<void> {
  lastLocal.set(keyOf(a.id, part), content);
  await local.write(a, part, content);
}

async function pushNow(id: string, part: string): Promise<void> {
  const key = keyOf(id, part);
  const p = pending.get(key);
  if (!p || p.timer) return;
  pending.delete(key);
  const a = artifactById(id);
  if (!a?.share || a.share.role === "viewer" || a.share.deletedAt) return;
  const k = knownOf(a, part);
  if (sameContent(part, p.content, k.content)) return;
  try {
    const sent = await putWithRetry(a, part, p.content, (base, mine, theirs) => (base === null ? null : reapplyPart(part, base, mine, theirs)));
    if (sent !== p.content) await afterMerge(a, part, p.content, sent);
  } catch (e) {
    if (e instanceof LocalizedError && e.key === "sharedArtifactConflict") {
      // Theirs is shown; the user's version stays in the artifact's history.
      const theirs = knownOf(a, part).content;
      if (theirs !== null && !pending.has(key)) await writeLocal(a, part, theirs);
      throw e;
    }
    if (isCode(e, "locked", "read_only")) {
      // The server kept its content: show it again instead of what it refused.
      await pullPart(a, part, undefined, true).catch(() => undefined);
      throw e;
    }
    if (isStatus(e, 404)) throw e;
    dirty.add(key);
    throw e;
  }
}

/** The merged content went up: it replaces the local one, unless the user wrote again meanwhile,
 *  whose write is then replayed on it and sent next. */
async function afterMerge(a: Artifact, part: string, sentMine: string, merged: string): Promise<void> {
  const key = keyOf(a.id, part);
  const later = pending.get(key);
  if (later) {
    const again = reapplyPart(part, sentMine, later.content, merged);
    if (again !== null) later.content = again;
    return;
  }
  await writeLocal(a, part, merged);
}

function onLocalWrite(w: { id: string; part: string; content: string; frequent?: boolean }): void {
  const a = artifactById(w.id);
  if (!a?.share) return;
  const part = w.part === "page" ? pagePart(a) : w.part;
  const key = keyOf(a.id, part);
  const was = lastLocal.get(key);
  lastLocal.set(key, w.content);
  if (a.share.role === "viewer" || a.share.deletedAt) return;
  // What the sync itself just stored (the server's content) isn't a change of the user's.
  if (sameContent(part, w.content, knownOf(a, part).content) && !pending.has(key)) return;
  if (was === w.content && pending.has(key)) return;
  // The editor saves a design's own page (its main artboard) as often as the rest.
  const frequent = !!w.frequent || (a.type === "design" && part === pagePart(a));
  schedulePush(a.id, part, w.content, frequent ? PUSH_DEBOUNCE_MS : 0);
}

// ---- pulling what others wrote

/**
 * Brings a part from the server into local storage. A local change not yet on the server is
 * replayed on top (and pushed); one that can't be is lost here (it stays in the page's history)
 * and told as a conflict. With `force`, writes the server's content even at the same version.
 */
async function pullPart(a: Artifact, part: string, remote?: RemotePart, force = false): Promise<void> {
  const key = keyOf(a.id, part);
  // A push of this part is waiting: its 409 merges what came.
  if (!force && pending.has(key)) return;
  // One is under way: look again once it's done (it may have gone up before theirs).
  const running = chains.get(key);
  if (!force && running) {
    void track(running.then(() => pullPart(artifactById(a.id) ?? a, part))).catch((e) => report(a.id, part, e));
    return;
  }
  const r = remote ?? (await api.part(a.share!.remoteId, part));
  const k = knownOf(a, part);
  if (!force && r.version <= k.version && k.content !== null) return;
  const mine = force ? null : await local.read(a, part);
  setKnown(a.id, part, r.version, r.content);
  if (mine !== null && k.content !== null && !sameContent(part, mine, k.content) && !sameContent(part, mine, r.content)) {
    const merged = reapplyPart(part, k.content, mine, r.content);
    if (merged === null) {
      await writeLocal(a, part, r.content);
      report(a.id, part, conflictError());
      return;
    }
    await writeLocal(a, part, merged);
    if (!sameContent(part, merged, r.content) && a.share?.role !== "viewer") schedulePush(a.id, part, merged, 0);
    return;
  }
  if (mine !== null && sameContent(part, mine, r.content)) {
    lastLocal.set(key, mine);
    return;
  }
  await writeLocal(a, part, r.content);
}

const PART_ORDER = (part: string) => (part === "page" || part === "board:main" ? 0 : part.startsWith("asset:") ? 1 : part.startsWith("board:") ? 2 : 3);
const byOrder = (x: { part: string }, y: { part: string }) => PART_ORDER(x.part) - PART_ORDER(y.part) || x.part.localeCompare(y.part);

/** Fetches what changed on the server since this computer last synced the artifact. */
async function catchUp(localId: string, details?: RemoteDetails): Promise<void> {
  let a = artifactById(localId);
  if (!a?.share) return;
  const d = details ?? (await api.get(a.share.remoteId));
  cacheDetails(localId, d);
  a = (await applySummary(a, d.artifact)) ?? a;
  for (const p of [...d.parts].sort(byOrder)) {
    const k = knownOf(a, p.part);
    if (p.version > k.version) await pullPart(a, p.part);
    else if (k.content === null && p.version === k.version) {
      // This run hasn't seen it: what's stored here is that version (pushes go out as they're made).
      const here = await local.read(a, p.part);
      if (here !== null) known.set(keyOf(a.id, p.part), { version: p.version, content: here });
    }
  }
  for (const key of [...dirty]) {
    if (!key.startsWith(`${localId}\n`)) continue;
    const part = key.slice(localId.length + 1);
    const content = lastLocal.get(key);
    if (content !== undefined) schedulePush(localId, part, content, 0);
  }
}

/** Takes the server's name, role, owner and deletion into the local details. */
async function applySummary(a: Artifact, s: RemoteSummary): Promise<Artifact | null> {
  if (!a.share) return null;
  remoteNames.set(s.id, s.name);
  const owner = s.owner ? { ...s.owner } : a.share.owner;
  const changed = a.name !== s.name || a.share.role !== s.role || a.share.owner.id !== owner.id || (a.share.deletedAt ?? null) !== (s.deletedAt ?? null) || a.share.rev !== s.rev;
  if (!changed) return a;
  return saveShare(a.id, { role: s.role, owner, deletedAt: s.deletedAt ?? null, rev: s.rev }, { name: s.name || a.name });
}

/** Stores a shared artifact the user has access to as `shared-<uuid>`, with all its parts. */
async function pullArtifact(s: RemoteSummary): Promise<Artifact> {
  const id = `shared-${s.id}`;
  const existing = artifactById(id) ?? byRemote(s.id);
  if (existing) {
    await catchUp(existing.id);
    return artifactById(existing.id) ?? existing;
  }
  const { parts } = await api.content(s.id);
  const now = Date.now();
  const a: Artifact = {
    id,
    name: s.name,
    type: isArtifactType(s.kind) ? s.kind : "other",
    createdAt: Date.parse(s.createdAt) || now,
    updatedAt: Date.parse(s.updatedAt) || now,
    openedAt: now,
    version: 0,
    share: { remoteId: s.id, role: s.role, owner: { ...s.owner }, versions: {}, ...(s.deletedAt ? { deletedAt: s.deletedAt } : {}), rev: s.rev },
  };
  remoteNames.set(s.id, s.name);
  await saveArtifact(a);
  for (const p of [...parts].sort(byOrder)) {
    known.set(keyOf(id, p.part), { version: p.version, content: p.content });
    await writeLocal(artifactById(id) ?? a, p.part, p.content);
  }
  return (await saveShare(id, {})) ?? a;
}

const byRemote = (remoteId: string) => artifactsSnapshot().find((a) => a.share?.remoteId === remoteId);

/** Removes the local copy without telling the server (it told us). */
async function dropLocal(localId: string): Promise<void> {
  stopStream(localId);
  silentDeletes.add(localId);
  try {
    await deleteArtifact(localId);
  } finally {
    silentDeletes.delete(localId);
  }
  forget(localId);
}

function forget(localId: string): void {
  const prefix = `${localId}\n`;
  for (const m of [known, lastLocal, pending] as Map<string, unknown>[]) for (const k of [...m.keys()]) if (k.startsWith(prefix)) m.delete(k);
  for (const k of [...dirty]) if (k.startsWith(prefix)) dirty.delete(k);
  details.delete(localId);
  presence.delete(localId);
  emit();
}

/** Brings the account's list into local storage: new ones pulled, gone ones removed. */
export async function pullSharedList(): Promise<void> {
  await ensureArtifactsLoaded();
  const { artifacts } = await api.list();
  const seen = new Set(artifacts.map((s) => s.id));
  for (const s of artifacts) {
    const a = byRemote(s.id);
    try {
      if (!a) {
        if (!s.deletedAt) await pullArtifact(s);
      } else if (a.share?.rev !== s.rev) {
        await catchUp(a.id);
      } else {
        await applySummary(a, s);
      }
    } catch (e) {
      report(a?.id ?? `shared-${s.id}`, undefined, e);
    }
  }
  for (const a of artifactsSnapshot()) {
    if (!a.share || seen.has(a.share.remoteId)) continue;
    if (a.share.role === "owner") {
      // Gone from the server (deleted past its days there): it's a local artifact again.
      const { share: _s, ...rest } = a;
      await saveArtifact(rest);
    } else {
      await dropLocal(a.id);
    }
  }
}

// ---- publishing and the agent's writes

const publishing = new Map<string, Promise<string>>();

/** Uploads a local artifact with all its parts (once); its server id. */
export function publishArtifact(localId: string): Promise<string> {
  const a = artifactById(localId);
  if (!a) return Promise.reject(new Error(`No artifact ${localId}.`));
  if (a.share) return Promise.resolve(a.share.remoteId);
  let run = publishing.get(localId);
  if (!run) {
    run = track(publish(a)).finally(() => publishing.delete(localId));
    publishing.set(localId, run);
  }
  return run;
}

async function publish(a: Artifact): Promise<string> {
  const names = await local.list(a);
  const parts: { part: string; content: string }[] = [];
  for (const part of names) {
    const content = await local.read(a, part);
    if (content !== null) parts.push({ part, content });
  }
  const { artifact } = await api.create({ name: a.name, kind: a.type, parts });
  const d = await api.get(artifact.id).catch(() => null);
  const versions: Record<string, number> = {};
  for (const p of parts) {
    const v = d?.parts.find((x) => x.part === p.part)?.version ?? 1;
    versions[p.part] = v;
    known.set(keyOf(a.id, p.part), { version: v, content: p.content });
    lastLocal.set(keyOf(a.id, p.part), p.content);
  }
  remoteNames.set(artifact.id, artifact.name);
  const me = currentUserId();
  const owner = artifact.owner ?? { id: me ?? 0, email: "" };
  const current = artifactById(a.id) ?? a;
  await saveArtifact({ ...current, share: { remoteId: artifact.id, role: "owner", owner, versions, rev: artifact.rev } });
  if (d) cacheDetails(a.id, d);
  return artifact.id;
}

/** The part's content as the server last had it, read here when this run hasn't seen it. */
export async function sharedPartNow(localId: string, part: string): Promise<string> {
  const a = artifactById(localId);
  if (!a) throw new Error(`No artifact ${localId}.`);
  const k = knownOf(a, part);
  if (k.content !== null) return k.content;
  return (await local.read(a, part)) ?? "";
}

/**
 * Writes a part of a shared artifact on the server first (the agent's writes, which should know
 * at once whether they went through). `change` gets the current content and returns the new one;
 * on a 409 it runs again on the latest (the agent's edits re-applied). A whole rewrite (`whole`)
 * is replayed once as a three-way merge, and is a conflict when that fails. Resolves with the
 * content written; the caller stores it locally (its write isn't pushed again).
 */
export async function writeSharedPart(localId: string, part: string, change: (current: string) => string, opts: { whole?: boolean } = {}): Promise<string> {
  const a = artifactById(localId);
  if (!a?.share) throw new Error(`${localId} isn't shared.`);
  if (a.share.role === "viewer") throw readOnlyError();
  if (a.share.deletedAt) throw goneError();
  const key = keyOf(localId, part);
  return chained(key, async () => {
    const current = await sharedPartNow(localId, part);
    const next = change(current);
    if (!known.get(key)) known.set(key, { version: knownOf(a, part).version, content: current });
    const reapply: Reapply = opts.whole ? (base, mine, theirs) => (base === null ? null : reapplyPart(part, base, mine, theirs)) : (_b, _m, theirs) => change(theirs);
    try {
      const sent = await putWithRetry(a, part, next, reapply, opts.whole ? 2 : MAX_TRIES);
      lastLocal.set(key, sent);
      return sent;
    } catch (e) {
      // Whatever the server holds now is what the agent should read next.
      const theirs = knownOf(a, part).content;
      if (theirs !== null && theirs !== current) await writeLocal(a, part, theirs).catch(() => undefined);
      throw sharingError(e);
    }
  });
}

/** Stores a part's content here as the server has it now (after `writeSharedPart`). */
export async function storeLocalPart(localId: string, part: string, content: string): Promise<void> {
  const a = artifactById(localId);
  if (a) await writeLocal(a, part, content);
}

/** Deletes on the server (the owner) or leaves (anyone else) before the local copy goes. */
async function deleteGuard(a: Artifact): Promise<void> {
  if (!a.share || silentDeletes.has(a.id)) return;
  stopStream(a.id);
  if (!a.share.deletedAt) {
    try {
      if (a.share.role === "owner") await api.remove(a.share.remoteId);
      else await api.leave(a.share.remoteId);
    } catch (e) {
      if (!isStatus(e, 404)) throw sharingError(e);
    }
  }
  forget(a.id);
}

/** Leaves an artifact someone shared with the user, and removes it from this computer. */
export async function leaveArtifact(localId: string): Promise<void> {
  const a = artifactById(localId);
  if (!a?.share) throw new Error(`${localId} isn't shared.`);
  if (a.share.role === "owner") throw notOwnerError();
  try {
    await api.leave(a.share.remoteId);
  } catch (e) {
    if (!isStatus(e, 404)) throw sharingError(e);
  }
  await dropLocal(localId);
}

function onRenamed(a: Artifact): void {
  if (!a.share || a.share.role !== "owner" || remoteNames.get(a.share.remoteId) === a.name) return;
  const remoteId = a.share.remoteId;
  remoteNames.set(remoteId, a.name);
  void track(api.rename(remoteId, a.name)).catch((e) => report(a.id, undefined, e));
}

// ---- details, presence, invites: small stores the hooks read

export interface DetailsEntry {
  details: ShareDetails | null;
  loading: boolean;
  /** What the last refresh failed with (a `LocalizedError` for the server's refusals). */
  error: unknown;
}

const details = new Map<string, DetailsEntry>();
const presence = new Map<string, PresenceUser[]>();
let incoming: { invites: IncomingInvite[]; loading: boolean; loaded: boolean } = { invites: [], loading: false, loaded: false };
const storeListeners = new Set<() => void>();
function emit(): void {
  storeListeners.forEach((l) => l());
}

export function subscribeSharing(l: () => void): () => void {
  storeListeners.add(l);
  return () => storeListeners.delete(l);
}

export const detailsOf = (localId: string): DetailsEntry | undefined => details.get(localId);
export const presenceOf = (localId: string): PresenceUser[] | undefined => presence.get(localId);
export const incomingSnapshot = () => incoming;

function toDetails(d: RemoteDetails): ShareDetails {
  return {
    remoteId: d.artifact.id,
    name: d.artifact.name,
    role: d.artifact.role,
    owner: { ...d.artifact.owner },
    members: [...d.members].map((m) => ({ id: m.userId, email: m.email, ...(m.name ? { name: m.name } : {}), ...(m.picture ? { picture: m.picture } : {}), role: m.role })),
    invites: d.invites ?? [],
    locks: d.locks ?? [],
  };
}

function cacheDetails(localId: string, d: RemoteDetails): void {
  details.set(localId, { details: toDetails(d), loading: false, error: null });
  emit();
}

const detailRuns = new Map<string, Promise<ShareDetails | null>>();

/** Asks the server for who has access, the invitations and the locks (and syncs the name and role). */
export function refreshDetails(localId: string): Promise<ShareDetails | null> {
  let run = detailRuns.get(localId);
  if (run) return run;
  run = track(
    (async () => {
      const a = artifactById(localId);
      if (!a?.share) {
        details.delete(localId);
        emit();
        return null;
      }
      const was = details.get(localId);
      details.set(localId, { details: was?.details ?? null, loading: true, error: null });
      emit();
      try {
        const d = await api.get(a.share.remoteId);
        cacheDetails(localId, d);
        await applySummary(a, d.artifact);
        return details.get(localId)?.details ?? null;
      } catch (e) {
        details.set(localId, { details: was?.details ?? null, loading: false, error: sharingError(e) });
        emit();
        if (isStatus(e, 404)) await handleRemoved(localId);
        return null;
      }
    })().finally(() => detailRuns.delete(localId)),
  );
  detailRuns.set(localId, run);
  return run;
}

/** The locks of a shared artifact, fresh from the server (the agent's tools). */
export async function locksNow(localId: string): Promise<ShareLock[]> {
  const d = (await refreshDetails(localId)) ?? details.get(localId)?.details ?? null;
  return d?.locks ?? [];
}

export const cachedLocks = (localId: string): ShareLock[] => details.get(localId)?.details?.locks ?? [];

function mapInvite(r: RawIncomingInvite): IncomingInvite {
  return {
    id: r.id,
    artifact: { id: r.artifact.id, name: r.artifact.name, kind: isArtifactType(r.artifact.kind) ? r.artifact.kind : "other" },
    from: { id: Number(r.from?.id) || 0, email: r.from?.email ?? "", ...(r.from?.name ? { name: r.from.name } : {}), ...(r.from?.picture ? { picture: r.from.picture } : {}) },
    role: r.role,
    ...(r.message ? { message: r.message } : {}),
    preview: !!r.preview,
    lockedForYou: Number(r.lockedForYou) || 0,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
  };
}

let incomingRun: Promise<void> | null = null;

export function refreshIncoming(): Promise<void> {
  incomingRun ??= track(
    (async () => {
      incoming = { ...incoming, loading: true };
      emit();
      try {
        const { invites } = await api.incoming();
        incoming = { invites: invites.map(mapInvite).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)), loading: false, loaded: true };
      } catch (e) {
        if (!isCode(e, "not_signed_in")) console.warn("[sharing] couldn't list the invitations:", e);
        incoming = { ...incoming, loading: false, loaded: true };
      }
      emit();
    })().finally(() => (incomingRun = null)),
  );
  return incomingRun;
}

// ---- the artifact's stream, while something shows it

interface Watch {
  count: number;
  ctl: AbortController;
}

const watches = new Map<string, Watch>();
const frameChains = new Map<string, Promise<unknown>>();

/** Follows a shared artifact's changes while the returned function isn't called; several callers
 *  share one stream. Does nothing for one that isn't shared. */
export function watchSharedArtifact(localId: string): () => void {
  const w = watches.get(localId);
  if (w) w.count++;
  else {
    const ctl = new AbortController();
    watches.set(localId, { count: 1, ctl });
    void runStream(localId, ctl.signal);
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const cur = watches.get(localId);
    if (!cur) return;
    if (--cur.count <= 0) stopStream(localId);
  };
}

function stopStream(localId: string): void {
  const w = watches.get(localId);
  if (!w) return;
  w.ctl.abort();
  watches.delete(localId);
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

let retryMs = 1000;

async function runStream(localId: string, signal: AbortSignal): Promise<void> {
  let delay = retryMs;
  while (!signal.aborted) {
    const a = artifactById(localId);
    if (!a?.share || a.share.deletedAt) return;
    try {
      await api.stream(artifactStreamPath(a.share.remoteId), (frames) => onArtifactFrames(localId, frames, signal), signal);
      delay = retryMs;
    } catch (e) {
      if (signal.aborted) return;
      if (isStatus(e, 404)) return void track(handleRemoved(localId));
      if (isStatus(e, 401, 403)) return;
    }
    if (signal.aborted) return;
    await sleep(delay, signal);
    delay = Math.min(delay * 2, 30_000);
  }
}

function onArtifactFrames(localId: string, frames: SseFrame[], signal: AbortSignal): void {
  const prev = frameChains.get(localId) ?? Promise.resolve();
  const next = prev.then(async () => {
    for (const f of frames) {
      if (signal.aborted) return;
      try {
        await onArtifactEvent(localId, f, signal);
      } catch (e) {
        report(localId, undefined, e);
      }
    }
  });
  frameChains.set(localId, next);
  track(next);
}

function readData(f: SseFrame): Record<string, unknown> {
  try {
    const v = JSON.parse(f.data) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function toPresence(raw: unknown): PresenceUser[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((u) => (u && typeof u === "object" ? (u as Record<string, unknown>) : {}))
    .filter((u) => Number(u.userId) > 0)
    .map((u) => ({
      userId: Number(u.userId),
      ...(typeof u.name === "string" && u.name ? { name: u.name } : {}),
      ...(typeof u.picture === "string" && u.picture ? { picture: u.picture } : {}),
      ...(typeof u.where === "string" && u.where ? { where: u.where } : {}),
      ...(u.agent === true ? { agent: true } : {}),
    }))
    .sort((a, b) => a.userId - b.userId);
}

async function onArtifactEvent(localId: string, f: SseFrame, signal: AbortSignal): Promise<void> {
  const d = readData(f);
  const a = artifactById(localId);
  if (!a?.share) return;
  switch (f.event) {
    case "hello":
      presence.set(localId, toPresence(d.presence));
      emit();
      await catchUp(localId);
      return;
    case "part": {
      const part = String(d.part ?? "");
      const v = Number(d.version) || 0;
      if (part && v > knownOf(a, part).version) await pullPart(a, part);
      return;
    }
    case "part-deleted": {
      const part = String(d.part ?? "");
      if (!part) return;
      setKnown(localId, part, Number(d.version) || 0, null);
      await local.remove(a, part);
      return;
    }
    case "meta":
      await refreshDetails(localId);
      return;
    case "presence":
      presence.set(localId, toPresence(d.users));
      emit();
      return;
    case "deleted":
      stopStream(localId);
      await saveShare(localId, { deletedAt: new Date().toISOString() });
      return;
    case "removed":
      if (!signal.aborted) await handleRemoved(localId);
      return;
  }
}

/** The user lost access: the local copy goes (the owner's own artifact stays, unshared). */
async function handleRemoved(localId: string): Promise<void> {
  const a = artifactById(localId);
  if (!a?.share) return;
  if (a.share.role === "owner") {
    stopStream(localId);
    const { share: _s, ...rest } = a;
    await saveArtifact(rest);
    forget(localId);
    return;
  }
  await dropLocal(localId);
}

// ---- presence heartbeat

const where = new Map<string, string | undefined>();
const beats = new Map<string, { count: number; timer: ReturnType<typeof setInterval> }>();

function beat(localId: string, extra: { agent?: boolean; where?: string } = {}): void {
  const a = artifactById(localId);
  if (!a?.share || a.share.deletedAt) return;
  const w = extra.where ?? where.get(localId);
  void track(api.presence(a.share.remoteId, { ...(w ? { where: w } : {}), ...(extra.agent ? { agent: true } : {}) })).catch(() => undefined);
}

/** Says where in the artifact the user is (a part or an artboard), with the next heartbeat. */
export function setPresenceWhere(localId: string, at: string | undefined): void {
  if (where.get(localId) === at) return;
  where.set(localId, at);
  if (beats.has(localId)) beat(localId);
}

/** Tells the others the agent is at work on a part (once; it lasts until the presence expires). */
export const noteAgentPresence = (localId: string, part: string) => beat(localId, { agent: true, where: part });

/** Sends the presence every 20 s while the window is in use, until the returned function runs. */
export function startPresence(localId: string): () => void {
  const b = beats.get(localId);
  if (b) b.count++;
  else {
    beat(localId);
    beats.set(localId, {
      count: 1,
      timer: setInterval(() => {
        // Away from the window, the others see the user leave once the presence expires.
        if (isWindowAwake()) beat(localId);
      }, PRESENCE_MS),
    });
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const cur = beats.get(localId);
    if (cur && --cur.count <= 0) {
      clearInterval(cur.timer);
      beats.delete(localId);
    }
  };
}

// ---- the account's stream, while signed in

let account: AbortController | null = null;

/** Follows the account's list and invitations while signed in; the returned function stops it. */
export function startAccountSync(): () => void {
  account?.abort();
  const ctl = new AbortController();
  account = ctl;
  void runAccount(ctl.signal);
  return () => {
    ctl.abort();
    if (account === ctl) account = null;
  };
}

async function runAccount(signal: AbortSignal): Promise<void> {
  let delay = retryMs;
  if (userOverride === undefined && !(await getToken().catch(() => null))) return;
  while (!signal.aborted) {
    if (currentUserId() === null) return;
    let opened = false;
    try {
      await api.stream(
        ACCOUNT_STREAM_PATH,
        (frames) => {
          if (!opened) {
            opened = true;
            // Connected: catch up on what changed while it wasn't.
            void track(pullSharedList()).catch((e) => console.warn("[sharing] couldn't pull the list:", e));
            void refreshIncoming();
          }
          for (const f of frames) {
            if (f.event === "invites") void refreshIncoming();
            else if (f.event === "list") void track(pullSharedList()).catch((e) => console.warn("[sharing] couldn't pull the list:", e));
          }
        },
        signal,
      );
      delay = retryMs;
    } catch (e) {
      if (signal.aborted) return;
      if (isStatus(e, 401, 403)) return;
    }
    if (signal.aborted) return;
    await sleep(delay, signal);
    delay = Math.min(delay * 2, 60_000);
  }
}

// ---- the UI's requests

export async function shareArtifact(localId: string, input: { emails: string[]; role: "editor" | "viewer"; message?: string; preview: boolean }): Promise<{ mailed: boolean }> {
  let mailed = false;
  try {
    const remoteId = await publishArtifact(localId);
    const emails = [...new Set(input.emails.map((e) => e.trim()).filter(Boolean))];
    const out = await api.invite(remoteId, { emails, role: input.role, ...(input.message?.trim() ? { message: input.message.trim() } : {}), preview: input.preview, lang: getLanguage() });
    mailed = !!out.mailed;
  } catch (e) {
    // No mail server: the invitations were made and show in the app.
    if (!isCode(e, "mail_off")) throw sharingError(e);
  }
  await refreshDetails(localId);
  return { mailed };
}

function remoteOf(localId: string): string {
  const a = artifactById(localId);
  if (!a?.share) throw new Error(`${localId} isn't shared.`);
  return a.share.remoteId;
}

async function ownerRequest(localId: string, run: (remoteId: string) => Promise<unknown>): Promise<void> {
  try {
    await run(remoteOf(localId));
  } catch (e) {
    throw sharingError(e);
  }
  await refreshDetails(localId);
}

export const setMemberRole = (localId: string, userId: number, role: "editor" | "viewer") => ownerRequest(localId, (r) => api.setRole(r, userId, role));
export const removeMember = (localId: string, userId: number) => ownerRequest(localId, (r) => api.removeMember(r, userId));
export const revokeInvite = (localId: string, inviteId: string) => ownerRequest(localId, (r) => api.revokeInvite(r, inviteId));
export const resendInvite = (localId: string, inviteId: string) => ownerRequest(localId, (r) => api.resendInvite(r, inviteId));

function patchLocks(localId: string, change: (locks: ShareLock[]) => ShareLock[]): void {
  const e = details.get(localId);
  if (!e?.details) return;
  details.set(localId, { ...e, details: { ...e.details, locks: change(e.details.locks) } });
  emit();
}

export async function setLock(localId: string, lock: ShareLock): Promise<void> {
  await publishArtifact(localId).catch((e) => {
    throw sharingError(e);
  });
  const clean: ShareLock = { target: lock.target, everyone: !!lock.everyone, userIds: [...new Set(lock.userIds)].sort((a, b) => a - b) };
  patchLocks(localId, (locks) => [...locks.filter((l) => l.target !== clean.target), clean]);
  await ownerRequest(localId, (r) => api.setLock(r, clean));
}

export async function removeLock(localId: string, target: string): Promise<void> {
  patchLocks(localId, (locks) => locks.filter((l) => l.target !== target));
  await ownerRequest(localId, (r) => api.removeLock(r, target));
}

export async function fetchInvitePreview(inviteId: string) {
  try {
    return await api.preview(inviteId);
  } catch (e) {
    throw sharingError(e);
  }
}

export async function acceptInvite(inviteId: string): Promise<Artifact> {
  await ensureArtifactsLoaded();
  let summary: RemoteSummary;
  try {
    summary = (await api.accept(inviteId)).artifact;
  } catch (e) {
    throw sharingError(e);
  }
  incoming = { ...incoming, invites: incoming.invites.filter((i) => i.id !== inviteId) };
  emit();
  const a = await track(pullArtifact(summary));
  void refreshIncoming();
  return a;
}

export async function declineInvite(inviteId: string): Promise<void> {
  try {
    await api.decline(inviteId);
  } catch (e) {
    if (!isCode(e, "invite_gone")) throw sharingError(e);
  }
  incoming = { ...incoming, invites: incoming.invites.filter((i) => i.id !== inviteId) };
  emit();
  void refreshIncoming();
}

// ---- wiring

let wired: (() => void) | null = null;

/** Listens to the stores' writes, renames and deletes (once). */
export function wireSharing(): void {
  if (wired) return;
  const offWrite = onArtifactPartWrite(onLocalWrite);
  const offRename = onArtifactRenamed((a) => onRenamed(a));
  setArtifactDeleteGuard(deleteGuard);
  wired = () => {
    offWrite();
    offRename();
    setArtifactDeleteGuard(null);
  };
}

wireSharing();

/** Swaps the server, the local storage and who is signed in (tests). */
export function setSharingForTests(opts: { api?: SharingApi; local?: LocalParts; userId?: number | null; retryMs?: number }): void {
  if (opts.api) api = opts.api;
  if (opts.local) local = opts.local;
  if ("userId" in opts) userOverride = opts.userId;
  if (opts.retryMs !== undefined) retryMs = opts.retryMs;
}

export function resetSharingForTests(): void {
  for (const p of pending.values()) if (p.timer) clearTimeout(p.timer);
  for (const t of persistTimers.values()) clearTimeout(t);
  for (const w of watches.values()) w.ctl.abort();
  for (const b of beats.values()) clearInterval(b.timer);
  account?.abort();
  account = null;
  [known, lastLocal, pending, chains, remoteNames, persistTimers, watches, frameChains, details, presence, where, beats, publishing, detailRuns].forEach((m) => m.clear());
  dirty.clear();
  silentDeletes.clear();
  inflight.clear();
  incoming = { invites: [], loading: false, loaded: false };
  incomingRun = null;
  api = sharingApi;
  local = localParts;
  userOverride = undefined;
  retryMs = 1000;
  emit();
}
