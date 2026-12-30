import type { ChatMessage } from "@/components/Message";
import type { AskAnswer } from "@/lib/agentTools";
import { blobToBase64 } from "@/lib/base64";
import { messageLine } from "@/lib/messageLine";
import type { ImageAttachment } from "@/lib/turnInput";
import { CloudError } from "./cloudApi";
import { orderedCopies, type CloudCopies } from "./cloudCopies";
import {
  ACCOUNT_STREAM_PATH,
  sessionStreamPath,
  type CloudFile,
  type CloudMachine,
  type CloudMessage,
  type CloudQueued,
  type CloudRepo,
  type CloudSessionRow,
  type CloudSessionsApi,
  type NewCloudSession,
} from "./cloudSessionsApi";
import { applyDelta, applyEvent, emptyView, type CloudAttachment, type SessionDelta, type SessionQuestion, type SessionView, type StoredEvent } from "./sessionEvents";
import type { SseFrame } from "./sse";

// The account's sessions in the cloud as this PC has them: the list and the open ones, followed live,
// and what the user does in them on its way to the server. They are never in the chats' store
// (useChatStore): what saves, resumes, compacts or wakes the local ones goes through that list, so it
// can't reach these.
//
// - The server has the truth. This keeps a copy to show them at once and without a connection.
// - Nothing is lost or done twice: the streams go on after the last event this PC has, and each thing
//   sent has an id of its own and goes again until there is an answer, also after closing the app.
// - Looking never wakes the computer; only what the user sends does, and that the server sees to.

export type CloudAccess = "unknown" | "yes" | "no";

/** The account's sessions, newest first. */
export interface CloudList {
  access: CloudAccess;
  /** The list has been read, from this PC's copy or the server. */
  loaded: boolean;
  /** It came from the server in this run. */
  fresh: boolean;
  rows: readonly CloudSessionRow[];
  machine: CloudMachine | null;
}

/** A message that isn't in the conversation yet. */
export interface CloudWaiting {
  id: string;
  text: string;
  files: { id: string; name: string; type: string; size?: number; preview?: string }[];
  at: number;
  /** The device it was written from, when it isn't this one. */
  device?: string;
  /** The server doesn't have it yet. */
  unsent?: boolean;
  /** The user's changes go first. */
  preparing?: boolean;
  /** Why the server didn't take it. */
  refused?: string;
}

/** An open session as it is shown. */
export interface CloudOpenSession {
  id: string;
  /** Its conversation, with what is being written right now. */
  view: SessionView;
  row: CloudSessionRow | undefined;
  /** There is something to show: this PC's copy, or all the server has. */
  ready: boolean;
  /** A turn is running. */
  working: boolean;
  waiting: readonly CloudWaiting[];
  /** The other devices that have it open. */
  others: readonly string[];
  /** Cut off for longer than a blink. */
  offline: boolean;
  /** The question that waits for an answer, unless this PC or another gave one. */
  question: SessionQuestion | null;
  machine: CloudMachine | null;
}

export interface CloudTimes {
  retryMin: number;
  retryMax: number;
  /** How long a cut lasts before it is said. */
  grace: number;
  /** How often an account without the cloud looks again. */
  denied: number;
  /** How long a stop or an answer is tried: later it would surprise. */
  insist: number;
  /** How long the chat box waits to know whether a message was taken. */
  answer: number;
}

const TIMES: CloudTimes = { retryMin: 500, retryMax: 30_000, grace: 4000, denied: 30 * 60_000, insist: 30_000, answer: 10_000 };

export interface CloudSessionsDeps {
  api: CloudSessionsApi;
  copies: CloudCopies;
  /** This PC's name, as the others see it. */
  device: () => string;
  /** Whether the account could use the cloud last time, and where to keep it. */
  known?: { read: () => CloudAccess; write: (access: CloudAccess) => void };
  times?: Partial<CloudTimes>;
  /** `FILES_KEPT`, for the tests. */
  filesKept?: number;
  /** Takes what Nyxs was closed with before its session was made, in the order it was written. */
  unmade?: (messages: UnmadeMessage[]) => void;
}

interface Outgoing {
  session: string;
  /** With the session's first message. */
  create?: NewCloudSession;
  message: CloudMessage;
  at: number;
  refused?: string;
}
/** Where a session that isn't made yet comes from: its folder, and the branch its changes go in. */
export interface UnmadeFrom {
  workspace: string;
  branch?: string;
  /** The same of its other repositories. */
  more?: { workspace: string; branch: string }[];
}
/** What is only known once everything is ready to go: where each repository starts. */
export type StartRepos = Pick<NewCloudSession, "repo" | "repos">;
/** A message for a session that was never made. */
export interface UnmadeMessage {
  from: UnmadeFrom;
  message: CloudMessage;
}

/** With what is only known while this run lasts. */
interface Sending extends Outgoing {
  from?: UnmadeFrom;
  /** What has to be done before it is sent, which says where the session starts. Until then it is kept
   *  on disk as unmade, to go back to its box: sent without it, it would be another session. */
  prepare?: () => Promise<StartRepos | undefined>;
  inFlight?: boolean;
  /** Taken back while it was on its way. */
  withdrawn?: boolean;
  /** When the server took it: it stays until it shows in what the server says. */
  accepted?: number;
  settle?: { resolve: () => void; reject: (e: unknown) => void; timer?: ReturnType<typeof setTimeout> };
}

interface RowPatch {
  title?: string;
  archived?: boolean;
}

interface Open {
  id: string;
  users: number;
  /** What the events add up to. */
  base: SessionView;
  /** And what is being written right now. */
  shown: SessionView;
  /** What was being written got lost in a cut: the next event says it whole. */
  cut: boolean;
  ready: boolean;
  /** The event that asked the question that is open. */
  questionSeq: number;
  queue: CloudQueued[];
  devices: string[];
  offline: boolean;
  controller: AbortController;
  graceTimer?: ReturnType<typeof setTimeout>;
  closeTimer?: ReturnType<typeof setTimeout>;
  saveTimer?: ReturnType<typeof setTimeout>;
  saved: SessionView | null;
  snapshot: CloudOpenSession | null;
  last: CloudOpenSession | null;
}

const COPY_VERSION = 1;
const INDEX = "index";
const PENDING = "pending";
const COPY_PREFIX = "s-";
const copyOf = (session: string) => `${COPY_PREFIX}${session}`;
/** Conversations read lately that stay in memory once closed. */
const KEEP_READ = 6;
const SAVE_MS = 1500;
const SAVE_WORKING_MS = 60_000;
/** The list while sessions work: every step of any of them changes it, and the server has it. */
const SAVE_LIST_MS = 15_000;
/** Most of what is sent has its answer by then, and never gets to the disk. */
const SAVE_PENDING_MS = 800;
/** Going from a session to another and back, or drawing the pane again, isn't closing it. */
const CLOSE_MS = 1000;
/** A message the server took and nobody shows: it was taken back from another PC at that moment. */
const UNSEEN_MS = 10_000;
/** A connection that lasted this long was fine: the next try starts over. */
const STEADY_MS = 10_000;
/** Pictures of the conversations kept in memory, as `data:` text. */
const FILES_KEPT = 60_000_000;

/** The session isn't there. A proxy's own 404 (a deploy) says nothing about it. */
export const isGone = (e: unknown) => e instanceof CloudError && ((e.status === 404 && e.code === "not_found") || e.status === 410);
/** This account, or this server, has no cloud. */
const isDenied = (e: unknown) => e instanceof CloudError && (e.code === "not_allowed" || e.code === "cloud_disabled");
/** The server said no, and would say it again. */
export function isRefusal(e: unknown): e is CloudError {
  if (!(e instanceof CloudError)) return false;
  if (isDenied(e) || isGone(e)) return true;
  // Too much at once only asks to wait; the rest are the account's limits.
  if (e.status === 429) return !!e.code && e.code !== "too_many_requests";
  return e.status >= 400 && e.status < 500 && ![401, 404, 408, 425].includes(e.status);
}

const deleted = () => new CloudError("The session was deleted.", 410, "deleted");

function parse<T>(text: string): T | null {
  try {
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}

const sameWaiting = (a: readonly CloudWaiting[], b: readonly CloudWaiting[]) =>
  a.length === b.length &&
  a.every((x, i) => {
    const y = b[i];
    const files = x.files.length === y.files.length && x.files.every((f, j) => f.id === y.files[j].id && f.preview === y.files[j].preview);
    return files && x.id === y.id && x.unsent === y.unsent && x.preparing === y.preparing && x.refused === y.refused && x.device === y.device;
  });

const isImage = (type: string) => type.startsWith("image/");
const dataUrl = (type: string, base64: string) => `data:${type};base64,${base64}`;

export class CloudSessions {
  private api: CloudSessionsApi;
  private copies: ReturnType<typeof orderedCopies>;
  private device: () => string;
  private known: NonNullable<CloudSessionsDeps["known"]>;
  private times: CloudTimes;
  private giveBack: (messages: UnmadeMessage[]) => void;

  private access: CloudAccess;
  private loaded = false;
  private machine: CloudMachine | null = null;
  private rows = new Map<string, CloudSessionRow>();
  /** Deleted, here or elsewhere: nothing that arrives late brings them back. */
  private gone = new Set<string>();
  /** Made from here, by the connection there was then: its list may be from before. */
  private made = new Map<string, number>();
  private connection = 0;
  private open = new Map<string, Open>();
  private read = new Map<string, { base: SessionView; questionSeq: number }>();

  private sends: Sending[] = [];
  private patches = new Map<string, RowPatch>();
  /** Deleted here, and the server hasn't said it knows. */
  private removals = new Set<string>();
  private answered = new Set<string>();
  private takenBack = new Set<string>();
  /** What is being sent now, so each thing has one loop. */
  private running = new Set<string>();

  /** By session and file: its `data:` text, or null while it is on its way. */
  private files = new Map<string, string | null>();
  private filesSize = 0;
  private filled = new WeakMap<ChatMessage, ChatMessage>();

  private list: CloudList | null = null;
  private listListeners = new Set<() => void>();
  private listeners = new Map<string, Set<() => void>>();
  private kicks = new Set<() => void>();
  /** The waits of an account without the cloud, which looking at the window doesn't cut short. */
  private denials = new Set<() => void>();
  private all: AbortController | null = null;
  private reading: Promise<void> | null = null;
  private swept = false;
  private pendingTimer: ReturnType<typeof setTimeout> | undefined;
  private indexTimer: ReturnType<typeof setTimeout> | undefined;
  /** When `indexTimer` goes off. */
  private indexAt = 0;
  /** The file is there and couldn't be read: it isn't saved over. */
  private pendingUnread = false;

  private readonly filesKept: number;

  constructor({ api, copies, device, known, times, unmade, filesKept }: CloudSessionsDeps) {
    this.filesKept = filesKept ?? FILES_KEPT;
    this.api = api;
    this.copies = orderedCopies(copies);
    this.device = device;
    this.known = known ?? { read: () => "unknown", write: () => {} };
    this.times = { ...TIMES, ...times };
    this.giveBack = unmade ?? (() => {});
    this.access = this.known.read();
  }

  // --- what is shown ------------------------------------------------------------------------

  getList = (): CloudList => {
    this.list ??= {
      access: this.access,
      loaded: this.loaded,
      fresh: this.swept,
      rows: this.access === "no" ? [] : this.shownRows(),
      machine: this.machine,
    };
    return this.list;
  };

  subscribeList = (fn: () => void): (() => void) => {
    this.listListeners.add(fn);
    return () => void this.listListeners.delete(fn);
  };

  getSession = (id: string): CloudOpenSession | null => {
    const o = this.open.get(id);
    return o ? (o.snapshot ??= this.snapshot(o)) : null;
  };

  subscribe = (id: string, fn: () => void): (() => void) => {
    let set = this.listeners.get(id);
    if (!set) this.listeners.set(id, (set = new Set()));
    set.add(fn);
    const mine = set;
    return () => {
      mine.delete(fn);
      if (!mine.size && this.listeners.get(id) === mine) this.listeners.delete(id);
    };
  };

  /** Whether `id` is a session in the cloud, also one just deleted: nothing local runs for it. */
  has = (id: string | null | undefined): boolean =>
    !!id && (this.rows.has(id) || this.gone.has(id) || this.open.has(id) || this.sends.some((s) => s.session === id));

  /** Whether it can be opened: one just deleted can't. */
  exists = (id: string): boolean => !this.gone.has(id) && this.has(id);

  private shownRows(): CloudSessionRow[] {
    // The same object while nothing in it changes, so what is drawn from one row stays as it is.
    const out = [...this.rows.values()].map((row) => (this.patches.has(row.id) ? { ...row, ...this.patches.get(row.id) } : row));
    for (const { session, create, message, at } of this.sends) {
      if (!create || this.rows.has(session) || this.gone.has(session)) continue;
      const when = new Date(at).toISOString();
      out.push({
        id: session,
        title: create.title,
        status: "queued",
        detail: null,
        preview: null,
        model: message.model ?? null,
        repo: create.repo ?? null,
        repos: create.repos ?? [],
        branch: null,
        folder: typeof create.settings.folder === "string" ? create.settings.folder : null,
        archived: false,
        questions: [],
        lastSeq: 0,
        rev: 0,
        createdAt: when,
        updatedAt: when,
        ...this.patches.get(session),
      });
    }
    return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? -1 : 1));
  }

  private snapshot(o: Open): CloudOpenSession {
    const row = this.getList().rows.find((r) => r.id === o.id);
    const messages = this.withFiles(o);
    const { question } = o.shown;
    // Answered from another device: the list knows before the computer says so, which may be asleep.
    const elsewhere = !!question && !!row && row.lastSeq >= o.questionSeq && !row.questions.includes(question.id);
    const own = this.device();
    const last = o.last;
    const waiting = this.waitingOf(o, new Set(messages.map((m) => m.id)));
    const others = o.devices.filter((d) => d !== own);
    return (o.last = {
      id: o.id,
      view: messages === o.shown.messages ? o.shown : { ...o.shown, messages },
      row,
      ready: o.ready,
      working: o.shown.status === "working" || (o.shown.status === "needs_input" && messages.at(-1)?.streaming === true),
      // The same lists while they say the same: what only changes in a word being written is told
      // by the rest being as it was (cloudPane.ts).
      waiting: last && sameWaiting(last.waiting, waiting) ? last.waiting : waiting,
      others: last && last.others.join("\n") === others.join("\n") ? last.others : others,
      offline: o.offline,
      question: question && !elsewhere && !this.answered.has(question.id) ? question : null,
      machine: this.machine,
    });
  }

  /** The messages on their way, the server's first: it has their order. */
  private waitingOf(o: Open, here: ReadonlySet<string>): CloudWaiting[] {
    const own = this.device();
    const queued = new Set(o.queue.map((q) => q.id));
    const files = (list: { id: string; name: string; type: string; size?: number; data?: string }[] = []) =>
      list.map(({ id, name, type, size, data }) => {
        const preview = isImage(type) ? this.fileUrl(o.id, id) : undefined;
        return { id, name, type, size: size ?? Math.floor(((data?.length ?? 0) * 3) / 4), ...(preview ? { preview } : {}) };
      });
    return [
      ...o.queue
        .filter((q) => !here.has(q.id) && !q.withdrawing && !this.takenBack.has(q.id))
        .map((q) => ({ id: q.id, text: q.text, files: files(q.files), at: Date.parse(q.at), ...(q.device && q.device !== own ? { device: q.device } : {}) })),
      ...this.sends
        .filter(({ session, withdrawn, message: m }) => session === o.id && !withdrawn && !here.has(m.id) && !queued.has(m.id) && !this.takenBack.has(m.id))
        .map((s) => ({
          id: s.message.id,
          text: s.message.text,
          files: files(s.message.files),
          at: s.at,
          ...(s.accepted ? {} : { unsent: true }),
          ...(s.prepare ? { preparing: true } : {}),
          ...(s.refused ? { refused: s.refused } : {}),
        })),
    ];
  }

  private changedList(): void {
    this.list = null;
    for (const fn of [...this.listListeners]) fn();
  }

  private changed(id: string): void {
    const o = this.open.get(id);
    if (o) o.snapshot = null;
    for (const fn of [...(this.listeners.get(id) ?? [])]) fn();
  }

  /** The list changed, and with it what the open sessions say. */
  private changedAll(): void {
    this.changedList();
    for (const id of [...this.open.keys()]) this.changed(id);
  }

  // --- the pictures ---------------------------------------------------------------------------

  /** A file of a conversation, as it is in the server. */
  readFile(session: string, file: string): Promise<Blob> {
    return this.insist(() => this.api.file(session, file));
  }

  private fileUrl(session: string, file: string): string | undefined {
    const key = `${session}/${file}`;
    const kept = this.files.get(key);
    if (kept !== undefined) return kept ?? undefined;
    this.files.set(key, null);
    void this.api
      .file(session, file)
      .then(async (blob) => {
        this.keepFile(key, dataUrl(blob.type || "application/octet-stream", await blobToBase64(blob)));
        this.changed(session);
      })
      // Looked for again the next time the session is opened.
      .catch(() => undefined);
    return undefined;
  }

  private keepFile(key: string, url: string): void {
    this.dropFile(key);
    this.files.set(key, url);
    this.filesSize += url.length;
    this.trimFiles(key);
  }

  /** Lets go of the oldest pictures, but not of an open session's, which would be asked for again at
   *  once and push another one out, on and on, nor of the ones on their way. */
  private trimFiles(latest?: string): void {
    for (const [key, url] of [...this.files]) {
      if (this.filesSize <= this.filesKept) return;
      if (key === latest || url === null || this.open.has(key.slice(0, key.lastIndexOf("/")))) continue;
      this.dropFile(key);
    }
  }

  private dropFile(key: string): void {
    this.filesSize -= this.files.get(key)?.length ?? 0;
    this.files.delete(key);
  }

  /** The messages with their pictures, whose bytes the events leave out. The same objects while
   *  nothing in them changes. */
  private withFiles(o: Open): ChatMessage[] {
    const lacks = (image: ImageAttachment & CloudAttachment) => !!image.fid && !image.dataUrl;
    let out = o.shown.messages;
    o.shown.messages.forEach((m, i) => {
      if (!m.images?.some(lacks)) return;
      const images = m.images.map((image: ImageAttachment & CloudAttachment) => (lacks(image) ? { ...image, dataUrl: this.fileUrl(o.id, image.fid!) ?? "" } : image));
      let full = this.filled.get(m);
      if (!full || full.images!.some((image, j) => image.dataUrl !== images[j].dataUrl)) this.filled.set(m, (full = { ...m, images }));
      if (out === o.shown.messages) out = [...out];
      out[i] = full;
    });
    return out;
  }

  // --- starting and stopping --------------------------------------------------------------------

  /** Reads this PC's copy and follows the account's list until the returned function is called. */
  start(): () => void {
    if (this.all) return () => {};
    const all = new AbortController();
    this.all = all;
    void this.readCopies().then(() => {
      if (all.signal.aborted) return;
      for (const session of new Set(this.sends.map((s) => s.session))) void this.pump(session);
      for (const id of this.patches.keys()) void this.sendPatch(id);
      for (const id of this.removals) void this.sendRemoval(id);
      void this.followAccount(all.signal);
    });
    return () => {
      all.abort();
      if (this.all === all) this.all = null;
      for (const o of [...this.open.values()]) this.close(o);
    };
  }

  /** There may be a connection again, or a sign-in: what waits to try again does it now. */
  kick = (): void => {
    for (const go of [...this.kicks]) go();
  };

  /** Another account, or a new sign-in: whether it has the cloud is asked again too. */
  askAgain = (): void => {
    for (const go of [...this.denials]) go();
    this.kick();
  };

  private pause(ms: number, signal?: AbortSignal, waits = this.kicks): Promise<void> {
    return new Promise((resolve) => {
      const go = () => {
        clearTimeout(timer);
        waits.delete(go);
        signal?.removeEventListener("abort", go);
        resolve();
      };
      const timer = setTimeout(go, ms);
      waits.add(go);
      signal?.addEventListener("abort", go, { once: true });
      if (signal?.aborted) go();
    });
  }

  /** Longer after each failure, and never the same for every PC. */
  private backoff(fails: number): number {
    const { retryMin, retryMax } = this.times;
    return Math.min(retryMax, retryMin * 2 ** Math.min(fails, 10)) * (0.6 + Math.random() * 0.4);
  }

  /** Waits after a failure, for what goes on until it is done. False when the app is leaving. */
  private async again(fails: number, e: unknown): Promise<boolean> {
    await (isDenied(e) ? this.pause(this.times.denied, this.all?.signal, this.denials) : this.pause(this.backoff(fails), this.all?.signal));
    return !!this.all && !this.all.signal.aborted;
  }

  private readCopies(): Promise<void> {
    this.reading ??= (async () => {
      const [index, pending] = await Promise.all([
        this.copies.read(INDEX).catch(() => ""),
        this.copies.read(PENDING).catch((e: unknown) => {
          console.warn("[cloud] what was left to send can't be read", e);
          this.pendingUnread = true;
          return "";
        }),
      ]);
      const left = parse<{ v: number; sends?: Outgoing[]; patches?: [string, RowPatch][]; removals?: string[]; unmade?: UnmadeMessage[] }>(pending);
      if (left?.v === COPY_VERSION) {
        this.sends = [...(left.sends ?? []), ...this.sends];
        for (const [id, patch] of left.patches ?? []) this.patches.set(id, { ...patch, ...this.patches.get(id) });
        for (const id of left.removals ?? []) {
          this.removals.add(id);
          this.gone.add(id);
        }
        if (left.unmade?.length) {
          this.giveBack(left.unmade);
          // In its box from here on.
          this.savePending();
        }
      }
      const kept = parse<{ v: number; rows?: CloudSessionRow[] }>(index);
      if (kept?.v === COPY_VERSION && !this.loaded) {
        for (const row of kept.rows ?? []) if (!this.gone.has(row.id)) this.rows.set(row.id, row);
        this.loaded = true;
      }
      this.changedAll();
    })();
    return this.reading;
  }

  /** `wait`: how long it can wait; a shorter one brings forward what was waiting. */
  private saveIndex(now = false, wait = SAVE_MS): void {
    if (!now) {
      const at = Date.now() + wait;
      if (this.indexTimer && this.indexAt <= at) return;
      clearTimeout(this.indexTimer);
      this.indexAt = at;
      this.indexTimer = setTimeout(() => this.saveIndex(true), wait);
      return;
    }
    clearTimeout(this.indexTimer);
    this.indexTimer = undefined;
    void this.copies.write(INDEX, JSON.stringify({ v: COPY_VERSION, rows: [...this.rows.values()] })).catch(() => undefined);
  }

  /** What the server hasn't answered yet. */
  private savePending(now = false): void {
    clearTimeout(this.pendingTimer);
    this.pendingTimer = undefined;
    if (this.pendingUnread) return;
    if (!now) {
      this.pendingTimer = setTimeout(() => this.savePending(true), SAVE_PENDING_MS);
      return;
    }
    const unmadeFrom = new Map(this.sends.flatMap((s) => (s.prepare && s.from ? [[s.session, s.from] as const] : [])));
    const left = this.sends.filter((s) => !s.accepted && !s.withdrawn);
    const unmade = left.flatMap(({ session, message }): UnmadeMessage[] => {
      const from = unmadeFrom.get(session);
      return from ? [{ from, message }] : [];
    });
    const sends = left
      .filter((s) => !s.prepare && !unmadeFrom.has(s.session))
      .map(({ session, create, message, at, refused }): Outgoing => ({ session, create, message, at, refused }));
    const nothing = !sends.length && !unmade.length && !this.patches.size && !this.removals.size;
    const text = JSON.stringify({ v: COPY_VERSION, sends, patches: [...this.patches], removals: [...this.removals], ...(unmade.length ? { unmade } : {}) });
    void (nothing ? this.copies.remove(PENDING) : this.copies.write(PENDING, text)).catch((e: unknown) =>
      console.warn("[cloud] couldn't keep what is left to send", e),
    );
  }

  /** Puts everything on disk, before the app closes. */
  async flush(): Promise<void> {
    for (const o of this.open.values()) this.saveView(o);
    this.savePending(true);
    if (this.indexTimer) this.saveIndex(true);
    await this.copies.settled();
  }

  // --- the account's list -------------------------------------------------------------------------

  private setAccess(access: CloudAccess): void {
    if (this.access === access) return;
    this.access = access;
    this.known.write(access);
    this.changedAll();
  }

  private async followAccount(signal: AbortSignal): Promise<void> {
    let fails = 0;
    while (!signal.aborted) {
      const began = Date.now();
      this.connection++;
      try {
        await this.api.stream(ACCOUNT_STREAM_PATH, (frames) => this.takeAccount(frames), signal);
      } catch (e) {
        if (signal.aborted) return;
        // A server without this part answers 404 in its own words, and so does a proxy while a deploy
        // goes on: for an account that had the cloud it is a cut like any other.
        const missing = e instanceof CloudError && e.status === 404 && this.access !== "yes";
        if (isDenied(e) || missing) {
          this.setAccess("no");
          await this.pause(this.times.denied, signal, this.denials);
          continue;
        }
      }
      fails = Date.now() - began > STEADY_MS ? 0 : fails + 1;
      await this.pause(this.backoff(fails), signal);
    }
  }

  private takeAccount(frames: SseFrame[]): void {
    let list = false;
    let wait = SAVE_LIST_MS;
    for (const frame of frames) {
      const data = parse<unknown>(frame.data);
      if (!data) continue;
      if (frame.event === "index") {
        this.setAccess("yes");
        this.takeIndex((data as { sessions?: CloudSessionRow[] }).sessions ?? []);
        list = true;
        wait = SAVE_MS;
        // There is a server again: whatever waits for one needn't wait longer.
        this.kick();
      } else if (frame.event === "session") {
        this.made.delete((data as CloudSessionRow).id);
        list = this.takeRow(data as CloudSessionRow) || list;
      }
      else if (frame.event === "deleted") {
        this.forget((data as { id: string }).id);
        list = true;
        wait = SAVE_MS;
      } else if (frame.event === "machine") this.takeMachine(data as CloudMachine);
    }
    if (!list) return;
    this.saveIndex(false, wait);
    this.changedAll();
  }

  private takeIndex(rows: CloudSessionRow[]): void {
    const now = new Set(rows.map((r) => r.id));
    for (const id of now) this.made.delete(id);
    // One made after this list was asked for isn't in it, and wasn't deleted.
    const later = [...this.rows].filter(([id]) => this.made.get(id) === this.connection);
    for (const id of [...this.rows.keys()]) if (!now.has(id) && this.made.get(id) !== this.connection) this.forget(id);
    this.rows = new Map([...later, ...rows.filter((r) => !this.gone.has(r.id)).map((r) => [r.id, r] as const)]);
    this.loaded = true;
    if (this.swept) return;
    this.swept = true;
    // The copies of what was deleted while this PC was off.
    const isLeftover = (name: string) => name.startsWith(COPY_PREFIX) && !this.rows.has(name.slice(COPY_PREFIX.length)) && !this.open.has(name.slice(COPY_PREFIX.length));
    void this.copies
      .list()
      .then((names) => Promise.all(names.filter(isLeftover).map((name) => this.copies.remove(name))))
      .catch(() => undefined);
  }

  /** A session that was just made there, before the list says so. */
  adopt(row: CloudSessionRow): void {
    if (!this.takeRow(row)) return;
    this.made.set(row.id, this.connection);
    this.saveIndex();
    this.changedAll();
  }

  private takeRow(row: CloudSessionRow): boolean {
    if (this.gone.has(row.id) || (this.rows.get(row.id)?.rev ?? -1) >= row.rev) return false;
    this.rows.set(row.id, row);
    return true;
  }

  private takeMachine({ state, detail, progress, waking }: CloudMachine): void {
    const was = this.machine;
    if (was && was.state === state && was.detail === detail && was.progress === progress && was.waking === waking) return;
    this.machine = { state, detail, progress, waking };
    this.changedAll();
  }

  /** Takes a deleted session away from everywhere, for good. */
  private forget(id: string): void {
    this.gone.add(id);
    this.rows.delete(id);
    this.read.delete(id);
    this.patches.delete(id);
    const lost = this.sends.filter((s) => s.session === id);
    // The ones on their way are seen to when they arrive (`pump`).
    this.sends = this.sends.filter((s) => s.session !== id || s.inFlight);
    for (const s of lost) s.settle?.reject(deleted());
    const o = this.open.get(id);
    if (o) this.close(o, false);
    this.changed(id);
    void this.copies.remove(copyOf(id)).catch(() => undefined);
    this.savePending();
  }

  // --- an open session ----------------------------------------------------------------------------

  /** Follows a session while it is on screen, until the returned function is called: the other
   *  devices see it open here for as long. */
  watch(id: string): () => void {
    const o = this.open.get(id) ?? this.opened(id);
    clearTimeout(o.closeTimer);
    o.closeTimer = undefined;
    o.users++;
    let left = false;
    return () => {
      if (left) return;
      left = true;
      if (--o.users > 0) return;
      o.closeTimer = setTimeout(() => {
        if (this.open.get(id) === o) this.close(o);
      }, CLOSE_MS);
    };
  }

  private opened(id: string): Open {
    const read = this.read.get(id);
    const base = read?.base ?? emptyView();
    const o: Open = {
      id,
      users: 0,
      base,
      shown: base,
      cut: true,
      ready: !!read,
      questionSeq: read?.questionSeq ?? 0,
      queue: [],
      devices: [],
      offline: false,
      controller: new AbortController(),
      saved: read ? base : null,
      snapshot: null,
      last: null,
    };
    this.open.set(id, o);
    // A picture that couldn't be brought last time is looked for again.
    for (const [key, url] of [...this.files]) if (url === null && key.startsWith(`${id}/`)) this.files.delete(key);
    void this.follow(o);
    return o;
  }

  private close(o: Open, keep = true): void {
    o.controller.abort();
    clearTimeout(o.graceTimer);
    clearTimeout(o.closeTimer);
    if (this.open.get(o.id) === o) this.open.delete(o.id);
    this.trimFiles();
    if (keep) this.saveView(o);
    clearTimeout(o.saveTimer);
    if (!keep || !o.ready) return;
    this.read.delete(o.id);
    this.read.set(o.id, { base: o.base, questionSeq: o.questionSeq });
    for (const id of [...this.read.keys()].slice(0, Math.max(0, this.read.size - KEEP_READ))) this.read.delete(id);
  }

  private async follow(o: Open): Promise<void> {
    const { signal } = o.controller;
    this.lost(o);
    await this.readCopies();
    if (!o.ready) await this.readView(o);
    let fails = 0;
    while (!signal.aborted) {
      // Not made yet: there is nothing to follow.
      if (this.sends.some((s) => s.session === o.id && s.create && !s.accepted)) {
        if (!o.ready) {
          o.ready = true;
          this.changed(o.id);
        }
        await this.pause(this.times.retryMin, signal);
        continue;
      }
      const began = Date.now();
      try {
        await this.api.stream(sessionStreamPath(o.id, o.base.seq, this.device()), (frames) => void (signal.aborted || this.take(o, frames)), signal);
      } catch (e) {
        if (signal.aborted) return;
        if (isGone(e)) {
          this.forget(o.id);
          this.saveIndex();
          this.changedAll();
          return;
        }
        if (isDenied(e)) this.setAccess("no");
      }
      if (signal.aborted) return;
      this.lost(o);
      fails = Date.now() - began > STEADY_MS ? 0 : fails + 1;
      await this.pause(this.backoff(fails), signal);
    }
  }

  /** The connection is gone, or isn't there yet. Said only if it lasts. */
  private lost(o: Open): void {
    const { side: _side, ...shown } = o.shown;
    if (o.shown.side) o.shown = shown;
    o.cut = true;
    o.devices = [];
    if (!o.offline) {
      o.graceTimer ??= setTimeout(() => {
        o.graceTimer = undefined;
        o.offline = true;
        this.changed(o.id);
      }, this.times.grace);
    }
    this.changed(o.id);
  }

  private take(o: Open, frames: SseFrame[]): void {
    for (const frame of frames) {
      const data = parse<unknown>(frame.data);
      if (data) this.takeOne(o, frame.event, data);
    }
    this.dropSeen(o);
    this.changed(o.id);
  }

  private takeOne(o: Open, name: string, data: unknown): void {
    switch (name) {
      case "event": {
        const event = data as StoredEvent;
        if (event.seq <= o.base.seq) break;
        o.base = applyEvent(o.base, event);
        o.shown = o.cut ? o.base : applyEvent(o.shown, event);
        o.cut = false;
        if (event.kind === "question" && "questions" in (event.data as object)) o.questionSeq = event.seq;
        o.saveTimer ??= setTimeout(() => this.saveView(o), o.base.status === "working" ? SAVE_WORKING_MS : SAVE_MS);
        break;
      }
      case "delta": {
        const { after, data: delta } = data as { after: number; data: SessionDelta };
        o.shown = applyDelta(o.shown, delta, after);
        break;
      }
      case "presence":
        o.devices = (data as { devices?: string[] }).devices ?? [];
        break;
      case "queue":
        o.queue = (data as { messages?: CloudQueued[] }).messages ?? [];
        break;
      case "machine":
        this.takeMachine(data as CloudMachine);
        break;
      case "live":
        if ((data as { seq: number }).seq < o.base.seq) {
          // The server has less than this copy (its database came back from an older one): what is
          // here may not be what happened. From the start.
          o.base = emptyView();
          o.shown = o.base;
          o.questionSeq = 0;
          throw new Error("the server has less of the session than this PC");
        }
        clearTimeout(o.graceTimer);
        o.graceTimer = undefined;
        o.offline = false;
        o.ready = true;
        break;
    }
  }

  /** What was sent from here and shows already in what the server says. */
  private dropSeen(o: Open): void {
    if (!this.sends.some((s) => s.accepted && s.session === o.id)) return;
    const seen = new Set([...o.queue.map((q) => q.id), ...o.base.messages.map((m) => m.id)]);
    const before = Date.now() - UNSEEN_MS;
    this.sends = this.sends.filter((s) => !(s.accepted && s.session === o.id && (seen.has(s.message.id) || s.accepted < before)));
  }

  private async readView(o: Open): Promise<void> {
    const text = await this.copies.read(copyOf(o.id)).catch(() => "");
    const kept = parse<{ v: number; head: Omit<SessionView, "messages">; questionSeq?: number; writing?: string[]; messages: ChatMessage[] }>(text);
    if (o.controller.signal.aborted || kept?.v !== COPY_VERSION || !Array.isArray(kept.messages)) return;
    const writing = new Set(kept.writing);
    o.base = { ...kept.head, messages: kept.messages.map((m) => (writing.has(m.id) ? { ...m, streaming: true } : m)) };
    o.shown = o.base;
    o.questionSeq = kept.questionSeq ?? 0;
    o.saved = o.base;
    o.ready = true;
    this.changed(o.id);
  }

  private saveView(o: Open): void {
    clearTimeout(o.saveTimer);
    o.saveTimer = undefined;
    if (o.saved === o.base || !o.base.seq || this.gone.has(o.id)) return;
    o.saved = o.base;
    const { messages, ...head } = o.base;
    // `messageLine` leaves that out of each one.
    const writing = messages.filter((m) => m.streaming).map((m) => m.id);
    const start = JSON.stringify({ v: COPY_VERSION, head, questionSeq: o.questionSeq, writing });
    void this.copies.write(copyOf(o.id), `${start.slice(0, -1)},"messages":[${messages.map(messageLine).join(",")}]}`).catch(() => {
      o.saved = null;
    });
  }

  // --- what the user does -------------------------------------------------------------------------

  /** Starts a session with its first message. Resolves when the server has it, or when it takes too
   *  long to know; rejects when it refused it, and then there is no such session. */
  create(session: NewCloudSession, message: CloudMessage, prepare?: () => Promise<StartRepos | undefined>, from?: UnmadeFrom): Promise<void> {
    return this.push({ session: session.id, create: session, message, at: Date.now(), prepare, from });
  }

  /** Sends a message. Resolves as `create`; rejects when the server refused it. */
  send(session: string, message: CloudMessage): Promise<void> {
    return this.gone.has(session) ? Promise.reject(deleted()) : this.push({ session, message, at: Date.now() });
  }

  /** Gives a session one more repository. Rejects when the server didn't take it. */
  async addRepo(session: string, repo: CloudRepo): Promise<void> {
    this.takeRow((await this.api.addRepo(session, repo)).session);
    this.changed(session);
  }

  /** Tries again one that was refused. */
  retry(session: string, message: string): void {
    const one = this.sends.find((s) => s.session === session && s.message.id === message);
    if (!one?.refused) return;
    one.refused = undefined;
    this.changed(session);
    void this.pump(session);
  }

  private push(one: Sending): Promise<void> {
    for (const f of one.message.files ?? []) if (isImage(f.type)) this.keepFile(`${one.session}/${f.id}`, dataUrl(f.type, f.data));
    const answer = new Promise<void>((resolve, reject) => {
      const then = (end: () => void) => {
        clearTimeout(one.settle?.timer);
        one.settle = undefined;
        end();
      };
      one.settle = { resolve: () => then(resolve), reject: (e) => then(() => reject(e as Error)) };
      // Behind a session that isn't made yet it isn't on its way: it may have to go back to its box.
      if (!one.prepare && !this.sends.some((s) => s.session === one.session && s.create && !s.accepted)) this.giveUpWaiting(one);
    });
    this.sends = [...this.sends, one];
    if (one.create) this.changedList();
    this.changed(one.session);
    this.savePending();
    void this.readCopies().then(() => this.pump(one.session));
    return answer;
  }

  /** Later than this nobody waits for it: a refusal shows on the message itself. */
  private giveUpWaiting(one: Sending): void {
    if (one.settle && !one.settle.timer) one.settle.timer = setTimeout(() => one.settle?.resolve(), this.times.answer);
  }

  /** The next message of a session to go. Behind a session that wasn't made there is nowhere to go. */
  private nextOf(session: string): Sending | undefined {
    const open = this.sends.filter((s) => s.session === session && !s.accepted);
    return open.some((s) => s.create && s.refused) ? undefined : open.find((s) => !s.refused);
  }

  /** Takes out everything written to a session that wasn't made. What went with `one` goes back to its
   *  box too, the last first: each one is put before the others. */
  private unmake(one: Sending, why: unknown): void {
    const rest = this.sends.filter((s) => s.session === one.session && s !== one);
    this.sends = this.sends.filter((s) => s.session !== one.session);
    for (const s of rest.reverse()) s.settle?.reject(why);
  }

  /** Sends a session's messages in order, each one until there is an answer. */
  private async pump(session: string): Promise<void> {
    if (this.running.has(session)) return;
    this.running.add(session);
    let fails = 0;
    for (let one = this.nextOf(session); one; one = this.nextOf(session)) {
      one.inFlight = true;
      if (one.prepare && !(await this.prepared(one, one.prepare))) continue;
      let failed: unknown = null;
      try {
        if (one.create) this.takeRow((await this.api.create(one.create, one.message, this.device())).session);
        else await this.api.send(session, one.message, this.device());
        one.accepted = Date.now();
      } catch (e) {
        failed = e;
      }
      one.inFlight = false;
      if (this.gone.has(session)) {
        // Deleted while it was on its way, which may have been what made it.
        this.sends = this.sends.filter((s) => s.session !== session);
        if (this.removals.has(session)) void this.sendRemoval(session);
      } else if (failed === null) {
        fails = 0;
        this.taken(one);
      } else if (one.withdrawn && !one.create) {
        // It may have arrived all the same.
        this.sends = this.sends.filter((s) => s !== one);
        void this.withdraw(session, one.message.id).catch(() => undefined);
      } else if (isRefusal(failed)) this.refused(one, failed);
      else if (!(await this.again(++fails, failed))) break;
      this.savePending();
      this.changed(session);
    }
    this.running.delete(session);
  }

  /** False when it couldn't be, or nobody wants it any more: then there is no session. */
  private async prepared(one: Sending, prepare: NonNullable<Sending["prepare"]>): Promise<boolean> {
    const drop = (why: unknown) => {
      this.unmake(one, why);
      this.changedAll();
      this.changed(one.session);
    };
    try {
      const repos = await prepare();
      one.create = { ...one.create!, ...repos };
    } catch (e) {
      const { settle } = one;
      drop(e);
      settle?.reject(e);
      return false;
    }
    if (this.gone.has(one.session) || one.withdrawn) {
      drop(deleted());
      one.settle?.resolve();
      return false;
    }
    one.prepare = undefined;
    this.giveUpWaiting(one);
    this.savePending();
    this.changed(one.session);
    return true;
  }

  private taken(one: Sending): void {
    const { session, message } = one;
    // Shown by the open session until the server's own words do.
    if (one.withdrawn || !this.open.has(session)) this.sends = this.sends.filter((s) => s !== one);
    if (one.withdrawn) void this.withdraw(session, message.id).catch(() => undefined);
    if (one.create) {
      this.made.set(session, this.connection);
      for (const s of this.sends) if (s.session === session && s !== one) this.giveUpWaiting(s);
      this.saveIndex();
      this.changedAll();
      this.kick();
    }
    one.settle?.resolve();
  }

  private refused(one: Sending, e: CloudError): void {
    const { session, create, settle } = one;
    if (isGone(e)) {
      this.forget(session);
      this.saveIndex();
      this.changedAll();
    } else if (settle) {
      // The message goes back to the chat box, and a session that was never made goes away.
      if (create) {
        this.unmake(one, e);
        this.changedList();
      } else this.sends = this.sends.filter((s) => s !== one);
    } else one.refused = e.code ?? "refused";
    settle?.reject(e);
  }

  /** Takes back a message the computer hasn't read. False when it was too late. */
  async withdraw(session: string, message: string): Promise<boolean> {
    const own = this.sends.find((s) => s.session === session && s.message.id === message && !s.accepted);
    if (own) {
      if (own.inFlight) own.withdrawn = true;
      else if (own.create) this.unmake(own, deleted());
      else this.sends = this.sends.filter((s) => s !== own);
      this.savePending();
      if (own.create) this.changedAll();
      this.changed(session);
      return true;
    }
    this.takenBack.add(message);
    this.changed(session);
    try {
      await this.insist(() => this.api.withdraw(session, message));
      return true;
    } catch (e) {
      this.takenBack.delete(message);
      this.changed(session);
      if (e instanceof CloudError && (e.code === "already_taken" || isGone(e))) return false;
      throw e;
    }
  }

  stop(session: string): Promise<void> {
    return this.insist(() => this.api.stop(session, this.device()));
  }

  /** Answers the question; null to leave it without one. Another device may have been first: its
   *  answer is the good one, and arrives as everything else. */
  async answer(session: string, question: string, answers: AskAnswer[] | null): Promise<void> {
    this.answered.add(question);
    this.changed(session);
    try {
      await this.insist(() => this.api.answer(session, question, answers ?? [], this.device()));
    } catch (e) {
      if (e instanceof CloudError && e.status === 409) return;
      this.answered.delete(question);
      this.changed(session);
      throw e;
    }
  }

  /** Tries for a while what can't wait for long. */
  private async insist<T>(ask: () => Promise<T>): Promise<T> {
    const until = Date.now() + this.times.insist;
    for (let fails = 0; ; fails++) {
      try {
        return await ask();
      } catch (e) {
        if (isRefusal(e) || Date.now() >= until) throw e;
      }
      await this.pause(this.backoff(fails));
    }
  }

  rename(session: string, title: string): void {
    this.patch(session, { title });
  }

  archive(session: string, archived: boolean): void {
    this.patch(session, { archived });
  }

  private patch(session: string, patch: RowPatch): void {
    this.patches.set(session, { ...this.patches.get(session), ...patch });
    this.changedAll();
    this.savePending();
    void this.sendPatch(session);
  }

  private async sendPatch(session: string): Promise<void> {
    const key = `patch ${session}`;
    if (this.running.has(key)) return;
    this.running.add(key);
    let fails = 0;
    for (let patch = this.patches.get(session); patch; patch = this.patches.get(session)) {
      try {
        this.takeRow((await this.api.patch(session, patch)).session);
        // Changed again meanwhile: that goes too.
        if (this.patches.get(session) === patch) this.patches.delete(session);
      } catch (e) {
        const unmade = this.sends.some((s) => s.session === session && s.create && !s.accepted);
        if (isRefusal(e) && !isDenied(e) && !unmade) this.patches.delete(session);
        else if (!(await this.again(++fails, e))) break;
      }
    }
    this.running.delete(key);
    this.saveIndex();
    this.changedAll();
    this.savePending();
  }

  /** Deletes a session here and everywhere. It is gone from this PC at once, also without a
   *  connection: the server hears of it when there is one. */
  remove(session: string): void {
    this.removals.add(session);
    for (const s of this.sends) if (s.session === session) s.settle?.resolve();
    this.forget(session);
    this.saveIndex();
    this.changedAll();
    // One still on its way to the server is deleted once it arrives (`pump`).
    if (!this.sends.some((s) => s.session === session)) void this.sendRemoval(session);
  }

  private async sendRemoval(session: string): Promise<void> {
    const key = `delete ${session}`;
    if (this.running.has(key)) return;
    this.running.add(key);
    for (let fails = 0; this.removals.has(session); ) {
      try {
        await this.api.remove(session);
        this.removals.delete(session);
      } catch (e) {
        if (isRefusal(e) && !isDenied(e)) this.removals.delete(session);
        else if (!(await this.again(++fails, e))) break;
      }
    }
    this.running.delete(key);
    this.savePending();
  }

  /** An attached file's bytes, to open it. */
  file(session: string, file: string): Promise<Blob> {
    return this.api.file(session, file);
  }
}

/** A file of a message as it is sent. */
export async function cloudFileOf(file: File, id: string): Promise<CloudFile> {
  return { id, name: file.name || "file", type: file.type || "application/octet-stream", data: await blobToBase64(file) };
}
