import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { AUTH_BASE, checkSession, getToken } from "@/lib/auth";
import type { AskAnswer } from "@/lib/agentTools";
import type { CompactWindow } from "@/lib/claudeCodeCompactWindow";
import { answerOf, call, CloudError } from "./cloudApi";
import type { CrossingsApi } from "./crossings";
import type { SessionStatus } from "./sessionEvents";
import { readSse, type SseFrame } from "./sse";

// The server's side of the sessions in the cloud, as the app uses it (docs/nube-spec.md, "Rutas de
// la app"). Everything that asks for something carries an id of the app's, so sending it again
// changes nothing: cloudOutbox.ts does it until there is an answer.

/** A session in the account's list. */
export interface CloudSessionRow {
  id: string;
  title: string;
  status: SessionStatus;
  detail: string | null;
  preview: string | null;
  model: CloudModel | null;
  repo: CloudRepo | null;
  /** The others it works with. Missing from a server of before them. */
  repos?: CloudRepo[];
  branch: string | null;
  /** The folder of its computer it was started in, when it wasn't from a repository. */
  folder?: string | null;
  archived: boolean;
  /** It can be read and deleted, and not gone on with: `wiped`, its computer was deleted;
   *  `moved`, it goes on in a device. */
  readOnly?: string | null;
  /** With `moved`, the device that took it. */
  movedTo?: string | null;
  /** A device is taking it, and nobody else can change it meanwhile. */
  handoff?: { id: string; device: string; ready: boolean } | null;
  /** The session it goes on from: `<session>_<device>` of a PC. */
  handoffFrom?: string | null;
  /** Questions nobody has answered. */
  questions: string[];
  /** The device the last message or answer came from. */
  lastDevice?: string | null;
  /** The number of its last event. */
  lastSeq: number;
  /** Goes up with every change of this row. */
  rev: number;
  createdAt: string;
  updatedAt: string;
}

export interface CloudModel {
  id: string;
  provider: string;
  effort?: string;
}

export interface CloudRepo {
  url: string;
  branch?: string;
}

/** The account's computer, as the streams tell it. */
export interface CloudMachine {
  state: "new" | "waking" | "awake" | "sleeping" | "asleep" | "archiving" | "archived" | "restoring";
  /** Why it isn't awake: `box_full`, `disk_missing`, `disk_full`, `box_disk`, `start_failed`… */
  detail: string | null;
  /** 0 to 100, while an archived disk comes back. */
  progress: number | null;
  /** It was asked to wake up and hasn't yet. */
  waking: boolean;
}

/** A message on its way to the computer, which every device sees. */
export interface CloudQueued {
  id: string;
  device: string | null;
  text: string;
  files: { id: string; name: string; type: string; size: number }[];
  at: string;
  /** Asked back, and the computer hasn't said whether it was in time. */
  withdrawing?: boolean;
}

export interface CloudFile {
  id: string;
  name: string;
  type: string;
  /** Base64. */
  data: string;
}

/** A message as it is sent. */
export interface CloudMessage {
  id: string;
  text: string;
  files?: CloudFile[];
  model?: CloudModel;
  effort?: string;
  mode?: "plan" | "auto";
  /** The size Claude Code compacts at, when the user chose one. */
  compactWindow?: CompactWindow;
}

export interface NewCloudSession {
  id: string;
  title: string;
  repo?: CloudRepo;
  /** The others it works with. */
  repos?: CloudRepo[];
  /** Without any key (cloudSessionSettings.ts). */
  settings: Record<string, unknown>;
}

/** What became of a message: `queued` until the computer takes it. */
export type MessageState = "queued" | "taken" | "withdrawn";

/** What the store asks of the server; swapped in tests. */
export interface CloudSessionsApi {
  create: (session: NewCloudSession, message: CloudMessage, device: string) => Promise<{ session: CloudSessionRow; message: MessageState }>;
  send: (session: string, message: CloudMessage, device: string) => Promise<{ message: MessageState }>;
  /** `ok` false: its computer has to say whether it was in time. */
  withdraw: (session: string, message: string) => Promise<{ ok: boolean }>;
  stop: (session: string, device: string) => Promise<void>;
  answer: (session: string, question: string, answers: AskAnswer[], device: string) => Promise<void>;
  patch: (session: string, patch: { title?: string; archived?: boolean }) => Promise<{ session: CloudSessionRow }>;
  /** Gives it one more repository, which its computer gets with the next message. */
  addRepo: (session: string, repo: CloudRepo) => Promise<{ session: CloudSessionRow }>;
  remove: (session: string) => Promise<void>;
  file: (session: string, file: string) => Promise<Blob>;
  /** One connection: `onFrames` until it ends. Rejects when it can't be opened. */
  stream: (path: string, onFrames: (frames: SseFrame[]) => void, signal: AbortSignal) => Promise<void>;
}

const at = (session: string) => `/sessions/${encodeURIComponent(session)}`;

export const sessionStreamPath = (session: string, after: number, device: string) =>
  `${at(session)}/stream?after=${after}&device=${encodeURIComponent(device)}`;
export const ACCOUNT_STREAM_PATH = "/sessions/stream";

/** The server writes something every 20 s, if only a comment. */
export const STREAM_IDLE_MS = 50_000;
const OPEN_TIMEOUT_MS = 30_000;

const http = tauriFetch as unknown as typeof fetch;

/** A request whose answer isn't JSON. */
async function raw(path: string, signal: AbortSignal, headers: Record<string, string> = {}): Promise<Response> {
  const token = await getToken();
  if (!token) throw new CloudError("Sign in to Nyxs to use the cloud.", 401, "not_signed_in");
  const res = await http(`${AUTH_BASE}/api/cloud${path}`, { method: "GET", headers: { Authorization: `Bearer ${token}`, ...headers }, signal });
  if (res.ok) return res;
  if (res.status === 401) void checkSession();
  const said = (await res.json().catch(() => null)) as { error?: string } | null;
  throw new CloudError(said?.error || `The cloud answered ${res.status}.`, res.status, said?.error);
}

async function stream(path: string, onFrames: (frames: SseFrame[]) => void, signal: AbortSignal): Promise<void> {
  const own = new AbortController();
  const abort = () => own.abort();
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(abort, OPEN_TIMEOUT_MS);
  try {
    const res = await raw(path, own.signal, { Accept: "text/event-stream" });
    clearTimeout(timer);
    if (!res.body) throw new CloudError("The stream came without a body.", 502);
    await readSse(res.body, onFrames, own.signal, STREAM_IDLE_MS);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    // Also the request itself, which a reader that stopped leaves open.
    own.abort();
  }
}

/** The whole conversation goes behind a first line of JSON, as it is: up to 50 MB that nobody
 *  has to take apart. */
async function importSession(head: object, history: string, signal: AbortSignal): Promise<{ session: CloudSessionRow }> {
  const token = await getToken();
  if (!token) throw new CloudError("Sign in to Nyxs to use the cloud.", 401, "not_signed_in");
  const res = await http(`${AUTH_BASE}/api/cloud/sessions/import`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
    body: new TextEncoder().encode(`${JSON.stringify(head)}\n${history}`),
    signal,
  });
  return answerOf(res.status, await res.text(), res.headers?.get("date"));
}

export const cloudSessionsApi: CloudSessionsApi = {
  create: (session, message, device) => call("/sessions", { method: "POST", body: { ...session, message: { ...message, device } } }),
  send: (session, message, device) => call(`${at(session)}/messages`, { method: "POST", body: { ...message, device } }),
  withdraw: (session, message) => call(`${at(session)}/messages/${encodeURIComponent(message)}`, { method: "DELETE" }),
  stop: (session, device) => call(`${at(session)}/stop`, { method: "POST", body: { device } }),
  answer: (session, question, answers, device) => call(`${at(session)}/answer`, { method: "POST", body: { question, answers, device } }),
  patch: (session, patch) => call(at(session), { method: "PATCH", body: patch }),
  addRepo: (session, repo) => call(`${at(session)}/repos`, { method: "POST", body: { ...repo } }),
  remove: (session) => call(at(session), { method: "DELETE" }),
  file: async (session, file) => (await raw(`${at(session)}/files/${encodeURIComponent(file)}`, new AbortController().signal)).blob(),
  stream,
};

/** What crossings.ts asks of the server. */
export const crossingsApi: CrossingsApi = {
  importSession,
  handoff: (session, id, device, allowSecrets) => call(`${at(session)}/handoff`, { method: "POST", body: { id, device, ...(allowSecrets ? { allowSecrets } : {}) } }),
  handoffDone: (session, id) => call(`${at(session)}/handoff/done`, { method: "POST", body: { id } }),
  handoffCancel: (session, id) => call(`${at(session)}/handoff/${encodeURIComponent(id)}`, { method: "DELETE" }),
  remove: (session) => call(at(session), { method: "DELETE" }),
  file: cloudSessionsApi.file,
  events: (session, after, onFrames, signal) => stream(`${at(session)}/stream?after=${after}`, onFrames, signal),
};
