import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { AUTH_BASE, checkSession, getToken } from "@/lib/auth";
import { answerOf, CloudError } from "@/lib/cloud/cloudApi";
import { readSse, type SseFrame } from "@/lib/cloud/sse";
import { LocalizedError } from "@/lib/localizedError";
import type { ArtifactType, ShareRole } from "../types";
import type { InvitePreview, RemoteDetails, RemotePart, RemoteSummary, ShareInvite, ShareLock, ShareUser } from "./types";

// The server's side of shared artifacts (docs/artefactos-compartidos-spec.md, "API"), the same way
// cloud/cloudSessionsApi.ts talks to `/api/cloud`: tauriFetch, the account's session, answerOf.

const BASE = "/api/artifacts";
const http = tauriFetch as unknown as typeof fetch;

/** The invitations to the user as the server lists them. */
export interface RawIncomingInvite {
  id: string;
  artifact: { id: string; name: string; kind: ArtifactType };
  from: Partial<ShareUser> & { email?: string };
  role: Exclude<ShareRole, "owner">;
  message?: string | null;
  preview: boolean;
  lockedForYou?: number;
  createdAt: string;
  expiresAt: string;
}

/** What the sync asks of the server; swapped in tests (like `CloudSessionsApi`). */
export interface SharingApi {
  create: (input: { name: string; kind: ArtifactType; parts: { part: string; content: string }[] }) => Promise<{ artifact: RemoteSummary }>;
  list: () => Promise<{ artifacts: RemoteSummary[] }>;
  get: (id: string) => Promise<RemoteDetails>;
  content: (id: string) => Promise<{ parts: RemotePart[] }>;
  part: (id: string, part: string) => Promise<RemotePart>;
  /** baseVersion 0 creates the part. A 409 is a `CloudError` with `data.version` and `data.content`. */
  putPart: (id: string, part: string, baseVersion: number, content: string) => Promise<{ version: number }>;
  deletePart: (id: string, part: string, baseVersion: number) => Promise<unknown>;
  rename: (id: string, name: string) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>;
  leave: (id: string) => Promise<unknown>;
  setRole: (id: string, userId: number, role: Exclude<ShareRole, "owner">) => Promise<unknown>;
  removeMember: (id: string, userId: number) => Promise<unknown>;
  invite: (id: string, input: { emails: string[]; role: Exclude<ShareRole, "owner">; message?: string; preview: boolean; lang: string }) => Promise<{ invites: ShareInvite[]; mailed: boolean }>;
  resendInvite: (id: string, inviteId: string) => Promise<unknown>;
  revokeInvite: (id: string, inviteId: string) => Promise<unknown>;
  incoming: () => Promise<{ invites: RawIncomingInvite[] }>;
  preview: (inviteId: string) => Promise<InvitePreview>;
  accept: (inviteId: string) => Promise<{ artifact: RemoteSummary }>;
  decline: (inviteId: string) => Promise<unknown>;
  setLock: (id: string, lock: ShareLock) => Promise<unknown>;
  removeLock: (id: string, target: string) => Promise<unknown>;
  presence: (id: string, input: { where?: string; agent?: boolean }) => Promise<unknown>;
  /** One connection to a stream (`artifactStreamPath` or `ACCOUNT_STREAM_PATH`): `onFrames` until
   *  it ends. Rejects when it can't be opened. */
  stream: (path: string, onFrames: (frames: SseFrame[]) => void, signal: AbortSignal) => Promise<void>;
}

const at = (id: string) => `/${encodeURIComponent(id)}`;
export const artifactStreamPath = (id: string) => `${at(id)}/stream`;
export const ACCOUNT_STREAM_PATH = "/stream";

/** The server writes something every 20 s, if only a comment. */
export const STREAM_IDLE_MS = 50_000;
const OPEN_TIMEOUT_MS = 30_000;

async function token(): Promise<string> {
  const t = await getToken();
  if (!t) throw new CloudError("Sign in to Nyxs to share artifacts.", 401, "not_signed_in");
  return t;
}

async function call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await http(`${AUTH_BASE}${BASE}${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${await token()}`, ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  return answerOf<T>(res.status, await res.text(), res.headers?.get("date"));
}

async function stream(path: string, onFrames: (frames: SseFrame[]) => void, signal: AbortSignal): Promise<void> {
  const own = new AbortController();
  const abort = () => own.abort();
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(abort, OPEN_TIMEOUT_MS);
  try {
    const res = await http(`${AUTH_BASE}${BASE}${path}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${await token()}`, Accept: "text/event-stream" },
      signal: own.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      if (res.status === 401) void checkSession();
      const said = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new CloudError(said?.error || `The server answered ${res.status}.`, res.status, said?.error);
    }
    if (!res.body) throw new CloudError("The stream came without a body.", 502);
    await readSse(res.body, onFrames, own.signal, STREAM_IDLE_MS);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    own.abort();
  }
}

const q = encodeURIComponent;

export const sharingApi: SharingApi = {
  create: (input) => call("", { method: "POST", body: input }),
  list: () => call(""),
  get: (id) => call(at(id)),
  content: (id) => call(`${at(id)}/content`),
  part: (id, part) => call(`${at(id)}/parts/${q(part)}`),
  putPart: (id, part, baseVersion, content) => call(`${at(id)}/parts/${q(part)}`, { method: "PUT", body: { baseVersion, content } }),
  deletePart: (id, part, baseVersion) => call(`${at(id)}/parts/${q(part)}?baseVersion=${baseVersion}`, { method: "DELETE" }),
  rename: (id, name) => call(at(id), { method: "PATCH", body: { name } }),
  remove: (id) => call(at(id), { method: "DELETE" }),
  leave: (id) => call(`${at(id)}/leave`, { method: "POST" }),
  setRole: (id, userId, role) => call(`${at(id)}/members/${userId}`, { method: "PATCH", body: { role } }),
  removeMember: (id, userId) => call(`${at(id)}/members/${userId}`, { method: "DELETE" }),
  invite: (id, input) => call(`${at(id)}/invites`, { method: "POST", body: input }),
  resendInvite: (id, inviteId) => call(`${at(id)}/invites/${q(inviteId)}/resend`, { method: "POST" }),
  revokeInvite: (id, inviteId) => call(`${at(id)}/invites/${q(inviteId)}`, { method: "DELETE" }),
  incoming: () => call("/invites"),
  preview: (inviteId) => call(`/invites/${q(inviteId)}/preview`),
  accept: (inviteId) => call(`/invites/${q(inviteId)}/accept`, { method: "POST" }),
  decline: (inviteId) => call(`/invites/${q(inviteId)}/decline`, { method: "POST" }),
  setLock: (id, lock) => call(`${at(id)}/locks`, { method: "PUT", body: lock }),
  removeLock: (id, target) => call(`${at(id)}/locks?target=${q(target)}`, { method: "DELETE" }),
  presence: (id, input) => call(`${at(id)}/presence`, { method: "POST", body: input }),
  stream,
};

/** The server's codes that the user is told in words (`pluginErrors.sharedArtifact*`). */
const CODE_KEYS = {
  not_signed_in: "sharedArtifactSignIn",
  not_found: "sharedArtifactGone",
  invite_gone: "sharedArtifactInviteGone",
  not_owner: "sharedArtifactNotOwner",
  read_only: "sharedArtifactReadOnly",
  locked: "sharedArtifactLocked",
  conflict: "sharedArtifactConflict",
  too_large: "sharedArtifactTooLarge",
  too_many: "sharedArtifactTooMany",
  already_member: "sharedArtifactAlreadyMember",
} as const;

const ENGLISH: Record<keyof typeof CODE_KEYS, string> = {
  not_signed_in: "Sign in to Nyxs to share artifacts.",
  not_found: "This artifact isn't shared with you any more.",
  invite_gone: "This invitation is no longer valid.",
  not_owner: "Only the artifact's owner can do that.",
  read_only: "You can only view this artifact.",
  locked: "This part is locked by the artifact's owner.",
  conflict: "Someone changed this at the same time and your change couldn't be merged. Their version is shown; yours is in the history.",
  too_large: "The artifact is too large to share.",
  too_many: "You've reached the limit of shared artifacts or invitations.",
  already_member: "That person already has access.",
};

/** A refusal of the server as an error the user can read; anything else as it came. */
export function sharingError(e: unknown): unknown {
  if (e instanceof LocalizedError) return e;
  if (!(e instanceof CloudError)) return e;
  const code = e.code as keyof typeof CODE_KEYS | undefined;
  if (code && code in CODE_KEYS) return new LocalizedError(CODE_KEYS[code], {}, ENGLISH[code], { cause: e });
  return new LocalizedError("sharedArtifactFailed", {}, "Couldn't reach the server for the shared artifact.", { cause: e, detail: e.message });
}

/** Runs a request of the UI's, its refusals in words. */
export async function said<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    throw sharingError(e);
  }
}
