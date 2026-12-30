// One cloud session inside its computer: its conversation, the messages that wait, its turns and
// what is told about them. The turn is the app's own (`runAssistantTurn`), against a `TurnEnv` that
// keeps the chat here instead of in React.
import type { ChatMessage } from "@/components/Message";
import type { PermissionMode } from "@/components/ui/claude-style-chat-input";
import type { AskAnswer, AskQuestion } from "@/lib/agentTools";
import { missingKeyMessage, type AssistantTurn, type TurnEnv } from "@/lib/assistantTurn";
import type { BackgroundShellEvent } from "@/lib/backgroundWake";
import { chatHistory } from "@/lib/chatHistory";
import { INTERRUPTED_MARK, isEmptyReply, stripToolMarkers } from "@/lib/chatMessages";
import type { Chat, SessionRepo } from "@/lib/chatStore";
import type { CompactWindow } from "@/lib/claudeCodeCompactWindow";
import type { WakeEnv } from "@/lib/chatWake";
import { claudeCodeSessionOf } from "@/lib/claudeCodeUsage";
import {
  applyEvent,
  createSessionWriter,
  emptyView,
  publicView,
  withoutSecrets,
  type HandedRepo,
  type HostSession,
  type Redactor,
  type SessionContext,
  type SessionHandoff,
  type SessionQuestion,
  type SessionStatus,
  type SessionView,
  type SessionWriter,
} from "@/lib/cloud/sessionEvents";
import { importHistory, type SessionHistory } from "@/lib/cloud/sessionHistory";
import type { EffortLevel } from "@/lib/effort";
import { deserializeFileHistory, serializeFileHistory, type FileHistoryState } from "@/lib/fileHistory";
import type { TurnOutcome } from "@/lib/goalMode";
import { localizedError } from "@/lib/i18n";
import { MissingKeyError } from "@/lib/modelBasics";
import type { Settings } from "@/lib/settings";
import { closeOpenTools } from "@/lib/toolMarkers";
import type { InboxMessage, TurnInbox } from "@/lib/turnInbox";
import type { TurnSide } from "@/lib/useStreamingChats";
import type { Channel } from "./channel";
import { BROUGHT_FILE, keepHistory, prepareBrought, readBrought } from "./carry";
import { repoKey } from "./repo";
import { SessionJournal, type Base, type Brought, type Kept, type Place } from "./journal";
import { Pictures, withoutFile } from "./pictures";
import type { HandoffRequest, HostIO, ImportRequest, SessionStart, ToHost, UserMessage } from "./protocol";

const uid = () => Math.random().toString(36).slice(2, 11);

/** A question nobody answers stops keeping the computer awake: its turn ends, and the answer, when
 *  it comes, starts another one. */
export const QUESTION_WAIT_MS = 10 * 60_000;
export const TURN_LIMIT_MS = 120 * 60_000;
/** How often the conversation is saved while a turn runs. */
const SAVE_EVERY_MS = 5000;
/** A conversation nobody writes in leaves memory after this: the computer has 4 GB for all of them. */
const UNLOAD_AFTER_MS = 10 * 60_000;
const PREVIEW_CHARS = 200;
const DETAIL_CHARS = 300;

/** A message of the user as the chat shows it and as the model gets it. */
export interface Prepared {
  message: ChatMessage;
  modelText: string;
  modelImages?: ChatMessage["images"];
}

/** Where the work went, or why it couldn't. */
export type HandedOff =
  | { branch: string; sha: string; left: number }
  | { error: "rejected" | "denied" | "offline" | "failed"; detail: string; url?: string }
  | { error: "secrets_committed"; files: string[]; total: number; url?: string };

type Repos = NonNullable<SessionStart["repos"]>;

/** What a session needs from Nyxs, swapped in tests. */
export interface HostApp {
  /** Makes (or finds) the folder a session works in: its repository, and a worktree of its own. */
  place: (session: string, start: SessionStart, signal: AbortSignal) => Promise<Place>;
  /** The same for its other repositories, with the ones that couldn't be had and why. */
  placeMore: (session: string, wanted: Repos, start: SessionStart, signal: AbortSignal) => Promise<{ repos: SessionRepo[]; failed: { url: string; why: string }[] }>;
  /** The folders its agent may work in besides its own. */
  folders: (session: string, paths: string[]) => void;
  load: (workspace: string, session: string) => Promise<Chat | null>;
  save: (workspace: string, chat: Chat) => Promise<void>;
  remove: (place: Place | null, chat: Chat | null, session: string) => Promise<void>;
  /** Ends what the session left running on its own: its commands and its agents. */
  quiet: (chat: Chat, session: string) => Promise<void>;
  /** Commits what there is in the session's folder and pushes it to `branch`. Can be done again after a cut. */
  handOff: (place: Place, branch: string, message: string, allowSecrets: boolean) => Promise<HandedOff>;
  prepare: (message: UserMessage, workspace: string | null) => Promise<Prepared>;
  /** The settings and the model of a turn. Throws when the account has no key for it. */
  settings: (start: SessionStart, model: string | null | undefined) => Promise<{ settings: Settings; modelId: string }>;
  effort: (value: string | null | undefined) => EffortLevel | undefined;
  gate: (workspace: string | null, mode: PermissionMode, tool: string, input: unknown) => Promise<boolean>;
  runTurn: (turn: AssistantTurn, env: TurnEnv) => Promise<void>;
  title: (text: string, model: string) => Promise<string>;
  /** What fills the conversation's context, with its Claude Code still there to ask. */
  context?: (chat: Chat, folder: string) => Promise<Pick<SessionContext, "details" | "compactWindow"> | null>;
  backgroundShell: (session: string, event: BackgroundShellEvent) => void;
  /** Work that goes on in the background without a turn. */
  backgroundWork: (session: string) => number;
  turnEnded: (session: string) => void;
  /** A message waits for the running turn to take it. */
  messageWaits?: (session: string) => void;
}

export interface SessionDeps {
  io: HostIO;
  channel: Channel;
  app: HostApp;
  /** Asks the server for the account's keys, for a turn that starts. */
  secrets: (signal: AbortSignal) => Promise<void>;
  redactor: () => Redactor;
  /** Something may be able to start, or has ended. */
  changed: () => void;
}

/** Why a turn was stopped by something other than itself. */
type Cut = "user" | "question" | "limit" | "leaving";

interface Turn {
  modelId: string;
  controller: AbortController;
  cut: Cut | null;
  timer: ReturnType<typeof setTimeout>;
  ended: Promise<TurnOutcome>;
  tellEnded: (outcome: TurnOutcome) => void;
  done: Promise<void>;
  /** The question's tool, by its id, and the computer that answered it. */
  answeredFrom: Map<string, string>;
}

interface Waiting {
  message: UserMessage;
  prepared: Promise<Prepared>;
  /** Once it is prepared: a running turn takes it between two steps, and can't wait. */
  ready: Prepared | null;
}

function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

type Told = Partial<Pick<HostSession, "status" | "detail">>;

const modeOf = (value: string | null | undefined): PermissionMode => (value === "plan" ? "plan" : "auto");
const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class CloudSession {
  readonly id: string;
  readonly journal: SessionJournal;
  place: Place | null;
  /** Since when it waits for a turn to be free. */
  waitingSince = 0;
  private deps: SessionDeps;
  private start: SessionStart | null;
  private base: Base;
  private chat: Chat | null = null;
  private loading: Promise<void> | null = null;
  private writer: SessionWriter | null = null;
  private status: SessionStatus;
  private detail: string | undefined;
  private preview: string;
  private question: SessionQuestion | null;
  /** Of the question that closed last. */
  private answered: HostSession["answer"];
  private side: TurnSide | undefined;
  private context: SessionContext | undefined;
  private measuring: Promise<void> = Promise.resolve();
  /** The turn it was already measured in the middle of. */
  private measuredIn: Turn | null = null;
  /** The size to compact at that came with the last message; the session's settings are from when it was made. */
  private compactWindow: CompactWindow | null = null;
  private queue: Waiting[] = [];
  /** Given to the model by the running turn, and not in the chat yet. */
  private delivering: Waiting[] = [];
  /** On their way to the chat: the server hears `taken` right after their event. */
  private arriving = new Set<string>();
  private paused = false;
  private turn: Turn | null = null;
  private answering: ((answers: AskAnswer[] | null) => void) | null = null;
  private mode: PermissionMode = "auto";
  private fileHistory: FileHistoryState = deserializeFileHistory(null);
  private arrived = new Set<() => void>();
  private saving: Promise<void> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private unloadTimer: ReturnType<typeof setTimeout> | null = null;
  private pictures: Pictures;
  private placing: Promise<Place> | null = null;
  private adding: Promise<SessionRepo[]> | null = null;
  /** The other repositories that couldn't be had, by their key, and why. Each turn tries again. */
  private lacking = new Map<string, string>();
  /** Its folder is being made before any turn asks for it. */
  private opening = false;
  /** The session was deleted. */
  private gone = new AbortController();
  private brought: Brought | null;
  private broughtSaved = false;
  private importing: Promise<void> | null = null;
  private handing: { id: string; done: Promise<void> } | null = null;
  private handoff: SessionHandoff | undefined;
  /** Its work went to another computer: nothing starts here by itself, only what the user asks. */
  private moved = false;
  private leaving = false;
  private deleted: boolean;
  private titled: boolean;

  constructor(id: string, kept: Kept, deps: SessionDeps) {
    this.id = id;
    this.deps = deps;
    this.journal = new SessionJournal(id, kept, deps.io, deps.channel);
    this.start = kept.start;
    this.place = kept.place;
    this.base = kept.base;
    this.status = kept.base.status;
    this.detail = kept.base.detail;
    this.preview = kept.base.preview;
    this.question = kept.base.question;
    this.deleted = kept.deleted;
    this.brought = kept.brought;
    this.pictures = new Pictures({
      session: id,
      io: deps.io,
      chat: () => this.chat,
      folder: () => this.place?.worktree?.path ?? this.place?.workspace ?? null,
      change: (fn) => this.change(fn),
    });
    this.titled = kept.events.length > 0 || kept.base.n > 0;
  }

  get running(): boolean {
    return this.turn !== null;
  }

  /** A turn, or work that goes on without one. */
  get busy(): boolean {
    return this.running || !!this.placing || !!this.adding || this.opening || !!this.importing || !!this.handing || this.deps.app.backgroundWork(this.id) > 0;
  }

  get hasWaiting(): boolean {
    return this.queue.length > 0 && !this.paused;
  }

  /** Claude Code's own session, while the conversation is in memory. */
  get claudeSession(): string | undefined {
    return this.chat ? claudeCodeSessionOf(this.chat.messages.map((m) => m.responseMessages)) : undefined;
  }

  // --- what the server asks ----------------------------------------------------------------

  hello(acked: number): void {
    // It has more than this computer, which was wiped: the numbers go on from its own.
    if (this.journal.hello(acked)) {
      this.base = { ...this.base, n: acked };
      this.writer?.skipTo(acked);
    }
  }

  ack(n: number): void {
    this.journal.ack(n);
    this.tidy();
  }

  say(asked: UserMessage): void {
    const message = { ...asked };
    if (this.deleted || this.journal.has(message.id)) {
      this.journal.took(message.id);
      return;
    }
    this.startsFrom(message.start);
    this.compactWindow = message.compactWindow ?? this.compactWindow;
    if ([...this.queue, ...this.delivering].some((w) => w.message.id === message.id)) return;
    const prepared = this.deps.app.prepare(message, this.place?.worktree?.path ?? this.place?.workspace ?? null);
    const waiting: Waiting = { message, prepared, ready: null };
    prepared.then(
      (ready) => {
        waiting.ready = ready;
        message.files = null; // the bytes are in `ready` by now
        for (const tell of [...this.arrived]) tell();
      },
      () => undefined, // the turn that takes it says so
    );
    this.queue.push(waiting);
    this.paused = this.moved = false;
    this.waitingSince ||= Date.now();
    if (this.turn) this.deps.app.messageWaits?.(this.id);
    this.deps.changed();
  }

  private startsFrom(start: SessionStart | null | undefined): void {
    if (!start || JSON.stringify(start) === JSON.stringify(this.start)) return;
    this.start = start;
    this.journal.note({ r: "session", start });
  }

  /** What it was made with, and what changed of it since. */
  private get startNow(): SessionStart {
    const start = this.start ?? {};
    if (this.compactWindow === null) return start;
    const nyxs = { ...(start.settings?.nyxs as object | undefined), claudeCodeCompactWindow: this.compactWindow };
    return { ...start, settings: { ...start.settings, nyxs } };
  }

  /** Takes back a message. Null when it is too late (`taken` says so) or about to be. */
  withdraw(id: string): "withdrawn" | null {
    if (this.journal.has(id)) {
      this.journal.took(id);
      return null;
    }
    if (this.handing?.id === id || this.arriving.has(id) || this.delivering.some((w) => w.message.id === id)) return null;
    this.queue = this.queue.filter((w) => w.message.id !== id);
    if (!this.queue.length) this.waitingSince = 0;
    return "withdrawn";
  }

  stop(id: string | undefined): void {
    if (!id || !this.journal.has(id)) {
      this.paused = this.queue.length > 0;
      this.cut("user");
    }
    this.journal.took(id);
  }

  async answer({ id, question, answers, device }: Extract<ToHost, { type: "answer" }>): Promise<void> {
    // Another device may have been first.
    if ((id && this.journal.has(id)) || this.question?.id !== question) {
      this.journal.took(id);
      return;
    }
    this.answered = { answers, ...(device ? { device } : {}) };
    if (this.answering) {
      if (device) this.noteAnsweredFrom(device);
      this.answering(answers);
      this.journal.took(id);
      return;
    }
    // Its turn ended long ago: the answer is the user's next message.
    if (answers?.length) {
      const text = answers.map((a) => `${a.question}\n${a.answer}`).join("\n\n");
      this.say({ type: "message", session: this.id, id: id ?? uid(), text, device });
      return;
    }
    await this.load();
    this.question = null;
    this.tell({ status: "stopped", detail: undefined });
    this.writer?.flush();
    this.journal.took(id);
    this.unloadLater();
  }

  async remove(id: string | undefined): Promise<void> {
    if (!this.deleted) {
      this.deleted = true;
      this.gone.abort();
      this.queue = [];
      this.waitingSince = 0;
      this.cut("user");
      await this.turn?.done;
      await this.handing?.done;
      await this.importing;
      const chat = this.chat ?? (this.place ? await this.deps.app.load(this.place.workspace, this.id).catch(() => null) : null);
      this.drop();
      await this.saving;
      await this.deps.app.remove(this.place, chat, this.id).catch((err) => this.deps.io.log(`${this.id}: not all of it was deleted: ${reason(err)}`));
      this.journal.erase();
      await this.deps.io.forgetFiles(this.id, { but: [] }).catch(() => undefined);
    }
    this.journal.took(id);
  }

  /** The computer is going to sleep. */
  async leave(): Promise<void> {
    this.paused = this.leaving = true;
    this.cut("leaving");
    await this.turn?.done;
    await this.saveNow();
    await this.journal.settled();
  }

  /** The server doesn't keep a file of this session. */
  async refused(file: string, why: string): Promise<void> {
    if (this.deleted) return;
    await this.load();
    this.change((c) => withoutFile(c, file, why === "too_large" ? "too_large" : "no_room"));
    if (this.turn) return;
    this.writer?.flush();
    this.unloadLater();
  }

  // --- to and from the user's computers ------------------------------------------------------

  /** A conversation that goes on here. `history` is its text, if it arrived whole. */
  bring(asked: ImportRequest, history: Uint8Array | undefined): void {
    if (this.deleted || this.journal.has(asked.id)) return this.journal.took(asked.id);
    if (this.importing) return;
    if (!history) return this.deps.io.log(`${this.id}: the conversation didn't arrive whole`); // the next channel brings it again
    this.startsFrom(asked.start);
    this.importing = this.take(asked.id, history)
      .then(() => void this.placeSoon())
      .catch((err) => this.deps.io.log(`${this.id}: the conversation wasn't taken: ${reason(err)}`))
      .finally(() => {
        this.importing = null;
        this.deps.changed();
      });
    this.deps.changed();
  }

  private async take(id: string, history: Uint8Array): Promise<void> {
    const { io } = this.deps;
    // Cut halfway, it goes on from the same copy: its files have their ids by now.
    let chat = this.brought?.id === id ? await readBrought(io, this.id) : null;
    if (!chat) {
      await io.forgetFiles(this.id, { but: [] }); // of another try, that was cut
      let read: SessionHistory | null = null;
      try {
        read = importHistory(new TextDecoder().decode(history));
      } catch (err) {
        io.log(`${this.id}: the conversation can't be read: ${reason(err)}`);
      }
      // A disk that fails here isn't the conversation's fault: it stays untaken, and comes again.
      if (read) {
        const made = await prepareBrought(io, this.id, read);
        chat = made.chat;
        this.brought = { id, from: made.from, last: chat.messages.at(-1)?.id ?? null };
        this.journal.note({ r: "import", ...this.brought });
      }
    }
    await this.load();
    if (this.deleted) return;
    if (chat) {
      const { messages, ...fields } = chat;
      this.change((c) => ({ ...c, ...fields, title: this.start?.title?.trim() || fields.title, messages }));
      this.titled = true;
      this.preview = previewOf(messages);
      this.tell({ status: "done", detail: undefined });
    } else this.tell({ status: "failed", detail: "import_failed" });
    this.writer?.flush();
    this.journal.took(id);
    await this.saveNow();
  }

  /** Its folder, before the first turn asks for it: a clone can take minutes. */
  private async placeSoon(): Promise<void> {
    if (this.place || this.deleted || !this.chat) return;
    this.opening = true;
    try {
      await this.deps.secrets(this.gone.signal);
      await this.placed();
      this.writer?.flush();
      await this.saveNow();
      this.tidy();
      this.unloadLater();
    } catch (err) {
      this.deps.io.log(`${this.id}: it has no folder yet: ${reason(err)}`); // its first turn tries again
    }
    this.opening = false;
    this.deps.changed();
  }

  /** The folder it works in, made if it isn't there. Goes on although the turn that asked is
   *  stopped: the next one finds it done. */
  private placed(): Promise<Place> {
    if (this.place) return Promise.resolve(this.place);
    this.placing ??= this.deps.app
      .place(this.id, this.start ?? {}, this.gone.signal)
      .then((place) => {
        if (this.deleted) {
          void this.deps.app.remove(place, null, this.id).catch(() => undefined);
          throw new Error("the session was deleted");
        }
        this.place = place;
        this.journal.note({ r: "place", place });
        const { workspace, worktree } = place;
        this.change((c) => ({ ...c, workspace, worktree }));
        return place;
      })
      .finally(() => {
        this.placing = null;
        this.deps.changed();
      });
    return this.placing;
  }

  /** The session's other repositories that have no folder here. */
  private get missing(): Repos {
    const have = new Set((this.place?.repos ?? []).map((r) => repoKey(r.url)));
    return (this.start?.repos ?? []).filter((r) => !have.has(repoKey(r.url)));
  }

  /** Makes the folders of the repositories that were added, and answers which are new. As `placed`, it
   *  goes on although its turn is stopped. */
  private async placedMore(): Promise<SessionRepo[]> {
    // Of a turn that was stopped: what it left out is tried again.
    await this.adding?.catch(() => undefined);
    const wanted = this.missing;
    if (!wanted.length) return [];
    this.adding = this.deps.app
      .placeMore(this.id, wanted, this.start ?? {}, this.gone.signal)
      .then(({ repos, failed }) => {
        this.lacking = new Map(failed.map((f) => [repoKey(f.url), f.why]));
        for (const f of failed) this.deps.io.log(`${this.id}: without ${f.url}: ${f.why}`);
        const place = { ...this.place!, repos: [...(this.place!.repos ?? []), ...repos] };
        if (this.deleted) {
          void this.deps.app.remove(place, null, this.id).catch(() => undefined);
          throw new Error("the session was deleted");
        }
        if (!repos.length) return repos;
        this.place = place;
        this.journal.note({ r: "place", place });
        this.change((c) => ({ ...c, repos: place.repos }));
        return repos;
      })
      .finally(() => {
        this.adding = null;
        this.deps.changed();
      });
    return this.adding;
  }

  /**
   * One of the user's computers takes the session: what runs is stopped, and the work goes to its
   * branch in the remote. If that can't be, it says why and the session goes on here.
   */
  handOff({ id, allowSecrets }: HandoffRequest): void {
    if (this.deleted || this.journal.has(id) || this.handoff?.id === id) return this.journal.took(id);
    if (this.handing?.id === id) return;
    const before = this.handing?.done ?? this.importing;
    const handing = { id, done: Promise.resolve() };
    this.handing = handing;
    this.giveBack(this.queue);
    this.queue = [];
    this.waitingSince = 0;
    this.cut("user");
    handing.done = (async () => {
      await before;
      await this.turn?.done;
      this.giveBack(this.delivering.splice(0));
      await this.load();
      const handoff = { id, ...(await this.sendWork(allowSecrets === true).catch(whyNot)) };
      if (this.deleted) return;
      // Cut by the computer going to sleep: it is asked for again when it wakes up.
      if (this.leaving && "error" in handoff) return;
      this.handoff = handoff;
      this.moved = !("error" in handoff) && !this.queue.length;
      this.tell({});
      this.writer?.flush();
      this.journal.took(id);
      await this.saveNow();
      this.tidy();
      this.unloadLater();
    })()
      .catch((err) => this.deps.io.log(`${this.id}: it wasn't handed off: ${reason(err)}`))
      .finally(() => {
        if (this.handing === handing) this.handing = null;
        this.deps.changed();
      });
    this.deps.changed();
  }

  private async sendWork(allowSecrets: boolean): Promise<HandedOff | { history?: string; repos?: HandedRepo[] }> {
    const { app, io, redactor } = this.deps;
    await app.quiet(this.chat!, this.id);
    let sent: HandedOff | null = null;
    if (this.start?.repo?.url || this.place?.worktree?.remote) {
      await this.deps.secrets(this.gone.signal);
      const place = await unlessAborted(this.placed(), this.gone.signal);
      sent = await app.handOff(place, place.worktree?.branch ?? this.start?.branch ?? `nyxs/${this.id}`, this.wipTitle, allowSecrets);
      if ("error" in sent) return sent;
    }
    const others = this.place?.repos ?? [];
    if (others.length && !sent) await this.deps.secrets(this.gone.signal);
    const repos: HandedRepo[] = [];
    let left = sent && "left" in sent ? sent.left : 0;
    for (const { url, workspace, path, branch } of others) {
      const place = { workspace, ...(branch ? { worktree: { path, branch } } : {}) };
      const one = await app.handOff(place, branch ?? this.start?.branch ?? `nyxs/${this.id}`, this.wipTitle, allowSecrets);
      if ("error" in one) return { ...one, url };
      left += one.left;
      repos.push({ url, branch: one.branch, sha: one.sha });
    }
    const history = await keepHistory(io, this.id, withoutSecrets(this.chat!, redactor())).catch((err) => {
      io.log(`${this.id}: the conversation goes without the model's copy: ${reason(err)}`);
      return null;
    });
    return { ...sent, ...(repos.length ? { repos, left } : {}), ...(history ? { history } : {}) };
  }

  /** The commit with what the session leaves without one. */
  private get wipTitle(): string {
    const title = this.chat!.title.split("\n")[0].slice(0, 60).trim();
    return `WIP: ${title || "Nyxs session"}`;
  }

  /** Messages that never got to the conversation go back to the server. */
  private giveBack(waiting: Waiting[]): void {
    this.deps.channel.send(waiting.map((w) => ({ type: "withdrawn", id: w.message.id })));
  }

  // --- turns -------------------------------------------------------------------------------

  get canStart(): boolean {
    return !this.deleted && !this.paused && !this.turn && !this.importing && !this.handing && this.queue.length > 0;
  }

  /** There is no room for its turn yet. */
  async wait(): Promise<void> {
    if (this.status === "queued" && this.writer) return;
    await this.load().catch(() => undefined);
    if (this.canStart) this.tell({ status: "queued", detail: undefined });
    this.unloadLater();
  }

  /** Runs the next message's turn. Never throws: what goes wrong is in the chat. */
  next(): void {
    const waiting = this.queue.shift();
    if (!waiting) return;
    this.waitingSince = this.queue.length ? Date.now() : 0;
    const { message } = waiting;
    const back = () => {
      this.queue.unshift(waiting);
      this.paused = true;
    };
    const wanted = modelOf(message);
    this.begin(wanted.id ?? this.chat?.model ?? "", back, async (turn) => {
      this.mode = modeOf(message.mode ?? this.start?.settings?.permissionMode);
      const prepared = await waiting.prepared.catch(
        (err): Prepared => ({
          message: { id: message.id, role: "user", content: message.text },
          modelText: `${message.text}\n\n[Nyxs couldn't read what the user attached: ${reason(err)}]`,
        }),
      );
      const before = this.chat!;
      // The user sees at once that it was taken, before what can take minutes (a clone).
      this.arriving.add(message.id);
      this.change((c) => ({ ...c, permissionMode: this.mode, messages: [...c.messages, arrivedNow(prepared, message)] }));

      await this.deps.secrets(turn.controller.signal);
      const { settings, modelId } = await this.deps.app.settings(this.startNow, wanted.id ?? before.model);
      turn.modelId = modelId;
      if (!this.place) {
        if (this.start?.repo) this.tell({ detail: "cloning" });
        // A clone can't be cut short, but nobody has to wait for it.
        await unlessAborted(this.placed(), turn.controller.signal);
        this.tell({ detail: undefined });
      }
      let added: SessionRepo[] = [];
      if (this.missing.length) {
        this.tell({ detail: "cloning" });
        added = await unlessAborted(this.placedMore(), turn.controller.signal);
        this.tell({ detail: undefined });
      }
      const { workspace, worktree } = this.place!;
      const effort = this.deps.app.effort(wanted.effort) ?? before.effort;
      this.change((c) => ({ ...c, workspace, worktree, model: modelId, ...(effort ? { effort } : {}) }));
      await this.saveNow();
      const text = stripToolMarkers(prepared.message.content) || prepared.message.documents?.[0]?.name || "";
      if (!this.titled && text) {
        this.titled = true;
        void this.deps.app.title(text, modelId).then(
          (title) => title && this.change((c) => ({ ...c, title })),
          () => undefined,
        );
      }
      turn.controller.signal.throwIfAborted();

      const { history, compaction } = chatHistory(before.messages, before.summary, before.compactedUpTo);
      history.push({ role: "user", content: this.movedNote(before.messages) + this.reposNote(added) + prepared.modelText, images: prepared.modelImages });
      const dirs = { workspace: worktree?.path ?? workspace, sessionWorkspace: workspace };
      await this.run(turn, { chatId: this.id, modelId, history, thinking: false, ...dirs, snapshotId: message.id, compaction }, settings);
    });
  }

  /** For the first turn here of a conversation that started in another computer. */
  private movedNote(before: ChatMessage[]): string {
    const { brought } = this;
    if (!brought) return "";
    const since = before.slice(before.findIndex((m) => m.id === brought.last) + 1);
    if (since.some((m) => m.role === "assistant") || !before.some((m) => m.id === brought.last)) return "";
    const folder = this.place!.worktree?.path ?? this.place!.workspace;
    return `<system-reminder>This conversation started on another computer of the user's${brought.from ? `, where the project was in ${brought.from}` : ""}. From now on it runs in the cloud and the project is in ${folder}: the paths the conversation mentions are there now, under the new folder. Files that git ignores didn't come along, and nothing that was running there runs here.</system-reminder>\n\n`;
  }

  /** For the turn that gets another repository, or can't. */
  private reposNote(added: SessionRepo[]): string {
    const lacking = this.missing.map((r) => `- ${r.url}: ${this.lacking.get(repoKey(r.url)) ?? "it isn't here yet"}`);
    if (!added.length && !lacking.length) return "";
    const here = added.map((r) => `- ${r.url}, in ${r.path}${r.branch ? `, on the branch ${r.branch}` : ""}`);
    return `<system-reminder>${[
      ...(here.length ? ["The user gave this session more repositories, which you may read, change and run commands in as your own:", ...here] : []),
      ...(lacking.length ? ["These ones, which the user also asked for, couldn't be brought to this computer. Tell them, with the reason:", ...lacking] : []),
    ].join("\n")}</system-reminder>\n\n`;
  }

  /** A turn that something in the background starts (a command that ended), if `start` streams one. */
  async wake(start: (env: WakeEnv) => Promise<void>): Promise<void> {
    if (this.turn || this.deleted || this.handing || this.moved || !this.place) return;
    const { workspace } = this.place;
    this.begin(this.chat?.model ?? "", null, async (turn) => {
      await this.deps.secrets(turn.controller.signal);
      const { settings, modelId } = await this.deps.app.settings(this.startNow, this.chat!.model);
      turn.modelId = modelId;
      let streamed = false;
      await start({
        settings,
        effectiveModel: modelId,
        workspace,
        liveChats: () => (this.chat ? [this.chat] : []),
        turnRunning: () => false, // only ours, that this is part of
        streaming: () => false,
        ensureHydrated: async () => {},
        openSaved: async () => false,
        setChats: (action) => this.change((c) => (typeof action === "function" ? action([c]) : action)[0] ?? c),
        buildChatHistory: async () => chatHistory(this.chat!.messages, this.chat!.summary, this.chat!.compactedUpTo),
        streamTurn: (one) => {
          streamed = true;
          return this.run(turn, one, settings);
        },
      });
      if (!streamed) turn.tellEnded("done");
    });
    await this.turn!.done;
  }

  /** Claude Code went on by itself (its background work ended): its turn shows as a reply. False when
   *  it can't be shown. It has the keys already, and waits only a few seconds. */
  join(claudeSession: string): boolean {
    const { chat, place } = this;
    if (this.turn || this.deleted || this.handing || this.moved || !chat?.model || !place) return false;
    const { workspace, worktree } = place;
    const modelId = chat.model;
    this.begin(modelId, null, async (turn) => {
      const { settings } = await this.deps.app.settings(this.startNow, modelId);
      const dirs = { workspace: worktree?.path ?? workspace, sessionWorkspace: workspace };
      await this.run(turn, { chatId: this.id, modelId, history: [], thinking: false, ...dirs, attachSession: claudeSession }, settings);
    });
    return true;
  }

  /** `back`: gives back what started it, when the conversation can't even be read. */
  private begin(modelId: string, back: (() => void) | null, work: (turn: Turn) => Promise<void>): void {
    let tellEnded: (outcome: TurnOutcome) => void = () => {};
    const ended = new Promise<TurnOutcome>((resolve) => (tellEnded = resolve));
    const timer = setTimeout(() => this.cut("limit"), TURN_LIMIT_MS);
    const turn: Turn = { modelId, controller: new AbortController(), cut: null, timer, ended, tellEnded, done: Promise.resolve(), answeredFrom: new Map() };
    this.turn = turn;
    if (this.unloadTimer) clearTimeout(this.unloadTimer);
    const loaded = this.load();
    turn.done = (async () => {
      let failed: string | null = null;
      let outcome: TurnOutcome = "done";
      try {
        await loaded;
      } catch (err) {
        // Never over a conversation that is there and can't be read: the message stays untaken.
        this.deps.io.log(`${this.id}: the conversation can't be read: ${reason(err)}`);
        clearTimeout(timer);
        back?.();
        this.turn = null;
        this.deps.changed();
        return;
      }
      // Before anything of it: a turn cut by a crash is found by this.
      this.journal.note({ r: "turn", modelId });
      this.question = null;
      this.tell({ status: "working", detail: undefined });
      try {
        await work(turn);
        outcome = await turn.ended;
      } catch (err) {
        outcome = turn.controller.signal.aborted ? "stopped" : "error";
        if (outcome === "error") failed = err instanceof MissingKeyError ? missingKeyMessage(err) : localizedError(err);
        const reply = replyOfNone(failed, turn.cut);
        if (reply) this.change((c) => ({ ...c, messages: [...c.messages, reply] }));
      }
      clearTimeout(timer);
      await this.end(turn, outcome, failed);
    })().catch((err) => {
      this.deps.io.log(`${this.id}: a turn ended badly: ${reason(err)}`);
      clearTimeout(timer);
      this.turn = null;
      this.deps.changed();
    });
    this.deps.changed();
  }

  private async end(turn: Turn, outcome: TurnOutcome, failed: string | null): Promise<void> {
    const { cut } = turn;
    await this.pictures.settle();
    const last = this.chat!.messages.at(-1);
    if (outcome === "error") failed ??= /⚠️ (?:Error: )?([^\n]+)/.exec(last?.content ?? "")?.[1] ?? "error";
    if (cut === "limit" || cut === "leaving") this.change((c) => ({ ...c, messages: offeringToGoOn(c.messages, turn.modelId) }));
    this.preview = previewOf(this.chat!.messages) || this.preview;
    if (cut !== "question") this.question = null;
    this.side = undefined;
    this.tell(howItEnded(cut, outcome, failed));
    this.writer?.flush();
    await this.saveNow();
    this.journal.note({ r: "end" });
    this.turn = null;
    this.deps.app.turnEnded(this.id);
    this.measure();
    if (this.queue.length && !this.paused) this.waitingSince ||= Date.now();
    this.tidy();
    this.unloadLater();
    this.deps.changed();
  }

  /** Measures the context for the app to show, after whatever turn it was: nobody waits for it. */
  private measure(): void {
    const { context } = this.deps.app;
    if (!context) return;
    this.measuring = this.measuring.then(async () => {
      const { chat, place } = this;
      if (!chat?.model || !place || this.deleted || this.leaving) return;
      const read = await context(chat, place.worktree?.path ?? place.workspace).catch((err) => {
        this.deps.io.log(`${this.id}: its context wasn't measured: ${reason(err)}`);
        return null;
      });
      if (!read || this.deleted) return;
      this.context = { model: chat.model, tokens: chat.contextTokens ?? 0, ...read };
      this.tell({});
    });
  }

  private async run(turn: Turn, one: AssistantTurn, settings: Settings): Promise<void> {
    // The turn makes its own controller; ours stops it.
    const controllers = new Map<string, AbortController>();
    const stop = () => controllers.get(this.id)?.abort();
    turn.controller.signal.addEventListener("abort", stop, { once: true });
    const env = this.env(turn, settings, controllers);
    this.deps.app.folders(this.id, (this.place?.repos ?? []).map((r) => r.path));
    env.startStreaming = () => {
      if (turn.controller.signal.aborted) stop();
    };
    try {
      await this.deps.app.runTurn(one, env);
    } finally {
      turn.controller.signal.removeEventListener("abort", stop);
    }
  }

  private cut(why: Cut): void {
    const { turn } = this;
    if (!turn || turn.cut) return;
    turn.cut = why;
    turn.controller.abort();
    // The turn may be waiting for an answer, and ends only once it has one.
    this.answering?.(null);
  }

  private env(turn: Turn, settings: Settings, abortControllers: Map<string, AbortController>): TurnEnv {
    const { app } = this.deps;
    const workspace = this.place?.workspace ?? null;
    return {
      settings,
      permissionMode: () => this.mode,
      effort: () => this.chat?.effort ?? "medium",
      setChats: (action) => this.change((c) => (typeof action === "function" ? action([c]) : action)[0] ?? c),
      patchMessage: (_chat, id, fn) =>
        this.change((c) => (c.messages.some((m) => m.id === id) ? { ...c, messages: c.messages.map((m) => (m.id === id ? withAnswers(asCut(fn(m), turn.cut), turn.answeredFrom) : m)) } : c)),
      liveChat: (id) => (id === this.id ? (this.chat ?? undefined) : undefined),
      abortControllers,
      turnsDone: new Map(),
      startStreaming: () => {},
      stopStreaming: () => {},
      patchTurnSide: (_chat, patch) => {
        this.side = patch ? { ...this.side, ...patch } : undefined;
        this.tell({});
      },
      setCompacting: (_chat, on) => {
        this.side = { ...this.side, compacting: on ? Date.now() : undefined };
        this.tell({});
      },
      bumpRecent: () => {},
      gate: (_chat, tool, input) => app.gate(workspace, this.mode, tool, input),
      askUser: (_chat, questions) => this.ask(turn, questions),
      clearPreapproval: () => {},
      cancelPrompts: () => this.answering?.(null),
      fileHistory: () => (updater) => {
        this.fileHistory = updater(this.fileHistory);
      },
      queue: {
        inboxFor: () => this.inbox(),
        drainDelivering: () => this.delivering.map((w) => ({ id: w.message.id })),
        pause: () => {
          this.paused = this.queue.length > 0;
        },
      },
      queuedAsMessages: (items) =>
        items.flatMap(({ id }) => {
          const i = this.delivering.findIndex((w) => w.message.id === id);
          if (i < 0) return [];
          const [{ message, ready }] = this.delivering.splice(i, 1);
          this.arriving.add(id);
          return [arrivedNow(ready!, message)];
        }),
      showPreview: () => {},
      filesChanged: () => {},
      backgroundShell: (_chat, event) => app.backgroundShell(this.id, event),
      turnEnded: (_chat, outcome) => turn.tellEnded(outcome),
      reindexRag: () => {},
      openProviderSettings: () => {},
    };
  }

  private inbox(): TurnInbox {
    return {
      take: () => {
        const out: InboxMessage[] = [];
        // With a repository this turn doesn't have: it starts the next one, which gets it first.
        if (this.missing.some((r) => !this.lacking.has(repoKey(r.url)))) return out;
        while (!this.paused && this.queue[0]?.ready) {
          const waiting = this.queue.shift()!;
          this.delivering.push(waiting);
          out.push({ id: waiting.message.id, text: waiting.ready!.modelText, images: waiting.ready!.modelImages });
        }
        if (!this.queue.length) this.waitingSince = 0;
        return out;
      },
      consumed: () => {}, // `queuedAsMessages` is asked for them right after
      onArrive: (listener) => {
        this.arrived.add(listener);
        return () => void this.arrived.delete(listener);
      },
      onHurry: () => () => {},
    };
  }

  private ask(turn: Turn, questions: AskQuestion[]): Promise<AskAnswer[] | null> {
    if (turn.cut) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.answered = undefined;
      this.question = { id: uid(), questions };
      const timer = setTimeout(() => this.cut("question"), QUESTION_WAIT_MS);
      this.answering = (answers) => {
        clearTimeout(timer);
        this.answering = null;
        if (!turn.cut) {
          this.question = null;
          this.tell({ status: "working" });
        }
        resolve(answers);
      };
      this.tell({ status: "needs_input" });
    });
  }

  /** The question that was open is the last one asked in the reply. */
  private noteAnsweredFrom(device: string): void {
    const last = this.chat?.messages.at(-1);
    const asked = Object.entries(last?.toolData ?? {}).filter(([, tool]) => QUESTION_TOOL.test(tool.name)).at(-1);
    if (!this.turn || !last || !asked) return;
    this.turn.answeredFrom.set(asked[0], device);
    this.change((c) => ({ ...c, messages: c.messages.map((m) => (m.id === last.id ? withAnswers(m, this.turn!.answeredFrom) : m)) }));
  }

  // --- the conversation ---------------------------------------------------------------------

  private change(fn: (chat: Chat) => Chat): void {
    if (!this.chat) return;
    const was = this.chat;
    const next = fn(was);
    if (next === was) return;
    this.chat = next;
    this.tell({});
    // A turn can take an hour: with nothing to show yet, it doesn't wait for its end.
    if (this.turn && this.measuredIn !== this.turn && next.contextTokens !== was.contextTokens && this.context?.model !== next.model) {
      this.measuredIn = this.turn;
      this.measure();
    }
    this.pictures.look();
    if (this.arriving.size) {
      const here = next.messages.filter((m) => this.arriving.has(m.id)).map((m) => m.id);
      // Its event first, and `taken` after: the message doesn't disappear for a moment.
      if (here.length) this.writer?.flush();
      for (const id of here) {
        this.arriving.delete(id);
        this.journal.took(id);
      }
    }
    this.saveTimer ??= setTimeout(() => void this.saveNow(), SAVE_EVERY_MS);
  }

  private tell(patch: Told): void {
    if (patch.status) this.status = patch.status;
    if ("detail" in patch) this.detail = patch.detail;
    if (this.chat) this.writer?.update(this.snapshot());
  }

  private snapshot(): HostSession {
    return { chat: this.chat!, status: this.status, detail: this.detail, preview: this.preview, question: this.question, answer: this.answered, handoff: this.handoff, context: this.context, side: this.side };
  }

  /** Throws when the conversation is there and can't be read. */
  private load(): Promise<void> {
    if (this.chat) return Promise.resolve();
    this.loading ??= (async () => {
      const saved = this.place ? await this.deps.app.load(this.place.workspace, this.id) : null;
      this.open(saved ?? (await this.broughtChat()) ?? this.fresh(), null);
    })().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /** What came from another computer, until it is saved as any other. */
  private async broughtChat(): Promise<Chat | null> {
    const chat = this.brought && (await readBrought(this.deps.io, this.id));
    return chat && { ...this.fresh(), ...chat, title: this.start?.title?.trim() || chat.title };
  }

  private fresh(): Chat {
    return { id: this.id, title: this.start?.title?.trim() || "", messages: [], workspace: this.place?.workspace, worktree: this.place?.worktree, repos: this.place?.repos };
  }

  /** `seen`: what the events say, when it isn't just the saved conversation. */
  private open(chat: Chat, seen: SessionView | null): void {
    this.chat = chat;
    this.fileHistory = deserializeFileHistory(chat.fileHistory);
    this.writer?.close();
    this.writer = createSessionWriter({
      event: (e, n) => this.journal.event(n, e.kind, e.data),
      delta: (d) => this.journal.delta(d),
      redactor: this.deps.redactor,
      from: seen ?? this.alreadyTold(),
    });
  }

  /** What everybody has of the saved conversation: all of it, once there are events. */
  private alreadyTold(): SessionView {
    const { n } = this.journal;
    return n && this.chat!.messages.length ? publicView(this.snapshot(), n, this.deps.redactor()) : { ...emptyView(), seq: n };
  }

  /**
   * After this process died: the conversation as the events told it, with what only the saved one
   * has, and the turn that was cut closed. It isn't started again: nobody asked for it twice.
   */
  async recover(kept: Kept): Promise<void> {
    const saved = this.place ? await this.deps.app.load(this.place.workspace, this.id) : null;
    const chat = saved ?? (await this.broughtChat()) ?? this.fresh();
    const seen = kept.events.reduce<SessionView>((view, e) => applyEvent(view, { ...e, seq: e.n }), this.toldBefore(chat, kept.base));
    const own = new Map(chat.messages.map((m) => [m.id, m]));
    const { messages, title, status, detail, preview, question, handoff, context, seq: _seq, side: _side, ...fields } = seen;
    Object.assign(this, { status, detail, preview, question, handoff, context });
    this.open({ ...chat, ...fields, title, messages: messages.map((m) => withOwn(m, own.get(m.id))) }, seen);
    if (kept.openTurn) {
      const { modelId } = kept.openTurn;
      this.question = null;
      this.change((c) => ({ ...c, messages: offeringToGoOn(c.messages, modelId) }));
      this.tell({ status: "stopped", detail: "computer_stopped" });
      await this.pictures.settle();
    }
    this.writer!.flush();
    await this.saveNow();
    if (kept.openTurn) this.journal.note({ r: "end" });
    this.tidy();
    this.unloadLater();
  }

  /** The conversation as it was at `base`. A message after the last one of then was saved before its
   *  event was written: nobody heard of it, and the server will ask for it again. */
  private toldBefore(chat: Chat, base: Base): SessionView {
    if (!base.n) return emptyView();
    const last = chat.messages.findIndex((m) => m.id === base.last);
    const messages = last < 0 ? chat.messages : chat.messages.slice(0, last + 1);
    return publicView({ ...base, chat: { ...chat, messages } }, base.n, this.deps.redactor());
  }

  private async saveNow(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    while (this.saving) await this.saving;
    const { chat, place } = this;
    if (!chat || !place || this.deleted) return;
    const whole = { ...chat, fileHistory: serializeFileHistory(this.fileHistory) };
    this.saving = this.deps.app
      .save(place.workspace, withoutSecrets(whole, this.deps.redactor()))
      .then(() => this.savedBrought())
      .catch((err) => this.deps.io.log(`${this.id}: the conversation wasn't saved: ${reason(err)}`))
      .finally(() => {
        this.saving = null;
      });
    await this.saving;
  }

  /** The copy it came in isn't needed any more. */
  private async savedBrought(): Promise<void> {
    if (this.broughtSaved || !this.brought || !this.journal.has(this.brought.id)) return;
    this.broughtSaved = true;
    // Where it was saved has to be on disk first: without that, nobody would find it.
    await this.journal.settled();
    await this.deps.io.forgetFiles(this.id, { ids: [BROUGHT_FILE] });
  }

  private get restingAndConfirmed(): boolean {
    return !this.turn && !this.deleted && !!this.chat && !!this.place && this.journal.acked === this.journal.n;
  }

  /** With everything confirmed and nothing going on, the journal starts over from the saved chat. */
  private tidy(): void {
    if (!this.restingAndConfirmed || this.base.n === this.journal.n) return;
    void this.saveNow().then(() =>
      this.journal.rewrite(() => {
        if (!this.restingAndConfirmed) return null;
        const { status, detail, preview, question } = this;
        const last = this.chat!.messages.at(-1)?.id ?? null;
        this.base = withoutSecrets({ n: this.journal.n, last, status, ...(detail ? { detail } : {}), preview, question }, this.deps.redactor());
        return [...(this.start ? [{ r: "session" as const, start: this.start }] : []), ...(this.brought ? [{ r: "import" as const, ...this.brought }] : []), { r: "place", place: this.place! }, { r: "base", ...this.base }];
      }),
    );
  }

  private unloadLater(): void {
    if (this.unloadTimer) clearTimeout(this.unloadTimer);
    this.unloadTimer = setTimeout(() => {
      const still = () => this.busy || this.queue.length > 0 || !this.place;
      if (still()) return this.unloadLater();
      this.writer?.flush();
      void this.saveNow().then(() => (still() ? this.unloadLater() : this.drop()));
    }, UNLOAD_AFTER_MS);
  }

  private drop(): void {
    for (const timer of [this.unloadTimer, this.saveTimer]) if (timer) clearTimeout(timer);
    this.unloadTimer = this.saveTimer = null;
    this.writer?.close();
    this.pictures.close();
    this.writer = null;
    this.chat = null;
  }
}

/** Something before the push failed: the keys, or a first clone. */
const whyNot = (err: unknown): HandedOff => ({
  error: /could not resolve|failed to connect|timed out|connection (?:refused|reset)/i.test(reason(err)) ? "offline" : "failed",
  detail: reason(err).slice(0, DETAIL_CHARS),
});

/** The app's own tool, Claude Code's, or the one Nyxs gives to the other CLIs. */
const QUESTION_TOOL = /ask_?user/i;

/** A tool's details are replaced whole as it goes on: where it was answered from is put back. */
function withAnswers(m: ChatMessage, from: ReadonlyMap<string, string>): ChatMessage {
  let { toolData } = m;
  for (const [id, device] of from) {
    const tool = toolData?.[id];
    if (tool && tool.answeredFrom !== device) toolData = { ...toolData, [id]: { ...tool, answeredFrom: device } };
  }
  return toolData === m.toolData ? m : { ...m, toolData };
}

/** The app sends the model as the server keeps it, with its provider. */
function modelOf({ model, effort }: UserMessage): { id?: string; effort?: string | null } {
  if (!model || typeof model === "string") return { id: model || undefined, effort };
  return { id: model.id || undefined, effort: effort ?? model.effort };
}

function arrivedNow(prepared: Prepared, { id, device }: UserMessage): ChatMessage {
  return { ...prepared.message, id, createdAt: Date.now(), ...(device ? { device } : {}) };
}

/** The reply of a turn that never got to the model, when there is something to say. */
function replyOfNone(failed: string | null, cut: Cut | null): ChatMessage | null {
  const content = failed ? `⚠️ Error: ${failed}` : cut === "user" ? INTERRUPTED_MARK : "";
  const at = Date.now();
  return content ? { id: uid(), role: "assistant", content, startedAt: at, createdAt: at } : null;
}

function howItEnded(cut: Cut | null, outcome: TurnOutcome, failed: string | null): Told {
  if (cut === "question") return { status: "needs_input", detail: undefined };
  if (cut === "limit") return { status: "failed", detail: "time_limit" };
  if (cut === "leaving") return { status: "stopped", detail: "computer_stopped" };
  if (cut || outcome === "stopped") return { status: "stopped", detail: undefined };
  if (outcome === "error") return { status: "failed", detail: failed?.slice(0, DETAIL_CHARS) };
  return { status: "done", detail: undefined };
}

/** A turn cut by anything but the user doesn't say that the user did it. */
function asCut(m: ChatMessage, cut: Cut | null): ChatMessage {
  if (!cut || cut === "user" || !m.content.endsWith(INTERRUPTED_MARK)) return m;
  return { ...m, content: m.content.slice(0, -INTERRUPTED_MARK.length).trimEnd() };
}

/** The last thing said, in a line. */
function previewOf(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== "assistant") continue;
    const said = messages[i].content.replace(/⟦REASONING⟧[\s\S]*?⟦\/REASONING⟧/g, "").replace(INTERRUPTED_MARK, "");
    const text = stripToolMarkers(said).replace(/\s+/g, " ").trim();
    if (text) return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS - 1)}…` : text;
  }
  return "";
}

/** A message as everybody saw it, with what never left this computer: the model's own copy of the
 *  turn and the bytes of what the user attached. */
function withOwn(seen: ChatMessage, own: ChatMessage | undefined): ChatMessage {
  if (!own) return seen;
  const { responseMessages, images, documents, elements, element } = own;
  return {
    ...seen,
    ...(responseMessages ? { responseMessages } : {}),
    ...(images ? { images } : {}),
    ...(documents ? { documents } : {}),
    ...(elements ? { elements } : {}),
    ...(element ? { element } : {}),
  };
}

/** A reply that was cut, as far as it got, with the mark that offers to continue it. */
function offeringToGoOn(messages: ChatMessage[], modelId: string): ChatMessage[] {
  const cutOff = { modelId, thinking: false };
  const out = messages
    .map((m) => (m.streaming ? { ...m, streaming: false, content: closeOpenTools(m.content.trimEnd()) } : m))
    .filter((m) => !isEmptyReply(m));
  const last = out.at(-1);
  if (last?.role === "assistant") out[out.length - 1] = { ...last, cutOff };
  else out.push({ id: uid(), role: "assistant", content: "", createdAt: Date.now(), cutOff });
  return out;
}
