import type { Chat, SessionRepo } from "@/lib/chatStore";
import { CloudError } from "./cloudApi";
import type { CloudCopies } from "./cloudCopies";
import { isGone, isRefusal } from "./cloudSessions";
import type { CloudMessage, CloudRepo, CloudSessionRow, NewCloudSession } from "./cloudSessionsApi";
import { repoKey } from "./repoKey";
import { applyEvent, emptyView, type HandedRepo, type SessionView, type StoredEvent } from "./sessionEvents";
import type { HistoryImage } from "./sessionHistory";
import type { SseFrame } from "./sse";

// "Continue in the cloud" and "Bring to this computer" (docs/nube-spec.md): a session passes from
// one side to the other, and another one is born there. One rule over all: there are never two alive
// of the same work, nor none.
//
// - Each passage is on disk before anything is asked, with the id it is asked by, and goes on when
//   Nyxs opens again: an answer that never came back isn't a no.
// - Out: the local one is still until the server says whether the cloud's exists. Only then it is
//   moved, or goes on as if nothing had happened.
// - In: the cloud's is alive until `done` is answered, and the local one isn't until then. What it is
//   made of is already here, so nothing can fail after that but this PC's disk, which is tried again.

/** What the line of state says. */
export type CrossingStep = "carrying" | "passing" | "cloning" | "saving" | "fetching";

/** Another repository of a session that goes to the cloud; `branch`, when it has changes to take. */
export interface OutRepo {
  url: string;
  workspace: string;
  branch?: string;
}

interface OutPassage {
  kind: "out";
  /** The cloud session's id, if it comes to be. */
  id: string;
  local: string;
  /** Where it works: its worktree, or its project. */
  workspace: string;
  /** The project it is saved in. */
  home: string;
  /** Where the user's changes went, to take it away if it comes to nothing. */
  branch?: string;
  /** The same of the other repositories it works with. */
  more?: OutRepo[];
  /** The first line of what is sent. Missing while the changes go: nothing was asked yet. */
  head?: NewCloudSession & { device: string; handoffFrom: string };
  /** The server has it, as this session: there is no way back, only this PC's part is left. */
  passed?: string;
  cancelled?: boolean;
}

/** The end of the computer's part of a handoff: what it pushed and the conversation's file. */
export interface HandedOver {
  branch?: string;
  sha?: string;
  /** Files that look like they hold keys and weren't pushed. */
  left?: number;
  /** The conversation with the model's own context; missing when it doesn't fit. */
  history?: string;
  /** Where the work in its other repositories went. */
  repos?: HandedRepo[];
}

/** This PC's folder of another repository of the session, or where to clone it. */
export interface InRepo {
  url: string;
  workspace: string;
  cloneIn?: string;
}

interface InPassage {
  kind: "in";
  /** The handoff's id. */
  id: string;
  session: string;
  title: string;
  repo: CloudRepo | null;
  /** This PC's folder of the repository, or where the conversation goes without one. */
  workspace: string;
  /** The folder to clone the repository in: there is no `workspace` until then. */
  cloneIn?: string;
  /** The same of its other repositories. */
  more?: InRepo[];
  /** The user knows that its commits have files that look like they hold keys. */
  allowSecrets?: boolean;
  /** The session's last event when it was asked for: the answer comes after it. */
  after: number;
  /** The id of the session it will be here. */
  local: string;
  handed?: HandedOver;
  worktree?: { path: string; branch: string };
  /** The ones of the other repositories, as they are made. */
  repos?: (SessionRepo & { branch: string; sha: string })[];
  /** Everything is here; what is left is the server's word. */
  ready?: boolean;
  /** The server said it's this PC's. With the messages the computer hadn't read. */
  mine?: ReturnedMessage[];
  cancelled?: boolean;
}

export type Passage = OutPassage | InPassage;

/** A message the cloud's computer hadn't read. */
export interface ReturnedMessage extends Omit<CloudMessage, "files"> {
  files?: { id: string; name: string; type: string }[] | null;
}

export interface CrossingsApi {
  importSession: (head: NonNullable<OutPassage["head"]>, history: string, signal: AbortSignal) => Promise<{ session: CloudSessionRow }>;
  handoff: (session: string, id: string, device: string, allowSecrets?: boolean) => Promise<{ session: CloudSessionRow }>;
  handoffDone: (session: string, id: string) => Promise<{ messages?: ReturnedMessage[] }>;
  handoffCancel: (session: string, id: string) => Promise<unknown>;
  remove: (session: string) => Promise<void>;
  file: (session: string, file: string) => Promise<Blob>;
  /** The events of a session after `after`, as they come. */
  events: (session: string, after: number, onFrames: (frames: SseFrame[]) => void, signal: AbortSignal) => Promise<void>;
}

/** Why a passage came to nothing. */
export interface CrossingFailure {
  kind: Passage["kind"];
  code: "push" | "rejected" | "denied" | "offline" | "secrets" | "failed" | "fetch" | "refused";
  /** What git said, the server's code, or the files with keys, one per line. */
  detail: string;
  /** How many of those there are, when they aren't all named. */
  total?: number;
  url?: string;
  /** Who has the session, when another device is taking it. */
  device?: string;
}

/** A session that comes to this PC. */
export interface Brought {
  chat: Chat;
  /** Pictures its replies show by the path they had there. */
  images: Record<string, HistoryImage>;
  /** The cloud session it was. */
  from: string;
  messages: ReturnedMessage[];
  /** Files that look like they hold keys and stayed in the cloud's computer. */
  left: number;
  /** A file attached to one of them, or a picture of a reply. */
  file: (id: string) => Promise<Blob>;
}

/** What the passages do in this PC. */
export interface CrossingsHere {
  device: () => string;
  deviceId: () => string;
  /** Pushes the folder with its changes to `branch`. */
  carry: (workspace: string, branch: string, title: string) => Promise<void>;
  uncarry: (workspace: string, branch: string) => Promise<void>;
  /** Brings the branch and makes the session's worktree on it, at `sha`. Asked again, the same one. */
  place: (p: { workspace: string; url: string; session: string; branch: string; sha: string }) => Promise<{ path: string; branch: string }>;
  /** Takes that worktree away, with its branch. */
  unplace: (p: { workspace: string; worktree: { path: string; branch: string }; sha: string }) => Promise<void>;
  /** Clones the repository inside `parent`, or finds the clone there. Answers where it is. */
  clone: (url: string, parent: string) => Promise<string>;
  /** The local session is over: it goes on in the cloud as `session`. `row`: as the server has it,
   *  when it just said so. `already`: it was there from before, by an attempt this PC doesn't remember. */
  moved: (p: { local: string; home: string; session: string; row?: CloudSessionRow; already?: boolean }) => Promise<void>;
  /** Saves the session brought, which is alive from here on, and opens it. */
  arrived: (session: Brought) => Promise<void>;
  failed: (why: CrossingFailure, passage: Passage) => void;
}

const COPY = "crossings";
const textOf = (p: Passage) => `h-${p.id}`;
const RETRY = { min: 1000, max: 30_000 };
/** The server lets go of a handoff nobody repeats. */
const KEEP_MS = 60_000;

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const codeOf = (e: unknown) => (e instanceof CloudError ? e.code : undefined);
/** It isn't this PC's to take any more: it was let go, cancelled or taken by another. */
const isLost = (e: unknown) => codeOf(e) === "moved_on" || codeOf(e) === "handing_off";

/** A repository of it has to be cloned first. */
const clones = (p: Pick<InPassage, "cloneIn" | "more">) => !!p.cloneIn || !!p.more?.some((r) => r.cloneIn);

/** The app is leaving, or the user gave up. */
class Stopped extends Error {}
class Failed extends Error {
  readonly code: CrossingFailure["code"];
  readonly total?: number;
  /** The repository it was with. */
  readonly url?: string;
  constructor(code: CrossingFailure["code"], detail: string, total?: number, url?: string) {
    super(detail);
    this.code = code;
    this.total = total;
    this.url = url;
  }
}

interface Running {
  passage: Passage;
  step: CrossingStep;
  controller: AbortController;
  /** For one out that begins now: the session it makes and the whole conversation. */
  asked?: { session: NewCloudSession; history: string };
  /** The branches of this PC that are pushed. */
  carried?: { workspace: string; branch: string }[];
  /** It comes from the last time Nyxs was open. */
  resumed?: boolean;
  /** The session as the server answered it. */
  row?: CloudSessionRow;
}

export interface Crossing {
  passage: Passage;
  step: CrossingStep;
  /** The user gave up and the other side hasn't said it knows. */
  cancelling: boolean;
}

export class Crossings {
  private api: CrossingsApi;
  private copies: CloudCopies;
  private here: CrossingsHere;
  private retry: typeof RETRY;
  private running = new Map<string, Running>();
  private listeners = new Set<() => void>();
  private shown: readonly Crossing[] = [];
  private leaving = false;
  private started: Promise<void> | null = null;
  private saving: Promise<void> = Promise.resolve();

  constructor({ api, copies, here, retry = RETRY }: { api: CrossingsApi; copies: CloudCopies; here: CrossingsHere; retry?: typeof RETRY }) {
    this.api = api;
    this.copies = copies;
    this.here = here;
    this.retry = retry;
  }

  get = (): readonly Crossing[] => this.shown;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  /** The passage of a session, local or of the cloud, under way. */
  of = (session: string): Crossing | undefined => this.shown.find(({ passage: p }) => (p.kind === "out" ? p.local : p.session) === session);

  private tell(): void {
    this.shown = [...this.running.values()].map(({ passage, step }) => ({ passage, step, cancelling: !!passage.cancelled }));
    for (const fn of [...this.listeners]) fn();
  }

  private step(r: Running, step: CrossingStep): void {
    if (r.step === step) return;
    r.step = step;
    this.tell();
  }

  /** Throws when it can't be kept: then nothing may be asked of anybody. */
  private save(): Promise<void> {
    const text = JSON.stringify({ v: 1, passages: [...this.running.values()].map((r) => r.passage) });
    const write = () => (this.running.size ? this.copies.write(COPY, text) : this.copies.remove(COPY));
    const next = this.saving.catch(() => undefined).then(write);
    this.saving = next;
    return next;
  }

  /** The same once the other side has let go: there is nothing to undo, so it's tried until it can be. */
  private keep(signal: AbortSignal): Promise<void> {
    return this.until(() => this.save(), signal, () => false);
  }

  /** Takes up what was left halfway. Until this ends nobody knows which sessions are on their way. */
  start(): Promise<void> {
    this.started ??= (async () => {
      const text = await this.copies.read(COPY);
      const kept = text ? (JSON.parse(text) as { v?: number; passages?: Passage[] }) : null;
      for (const passage of kept?.v === 1 ? (kept.passages ?? []) : []) {
        this.running.set(passage.id, { passage, step: passage.kind === "out" ? "passing" : "saving", controller: new AbortController(), resumed: true });
      }
      this.tell();
      for (const r of [...this.running.values()]) void this.run(r);
    })();
    return this.started;
  }

  stop(): void {
    this.leaving = true;
    for (const { controller } of this.running.values()) controller.abort();
  }

  private begin(passage: Passage, step: CrossingStep, asked?: Running["asked"]): void {
    const r: Running = { passage, step, controller: new AbortController(), asked };
    this.running.set(passage.id, r);
    this.tell();
    void this.run(r);
  }

  /** Goes on with a local session in the cloud. `history`: its whole conversation. */
  async out(p: { id: string; local: string; workspace: string; home: string; session: Omit<NewCloudSession, "id">; branch?: string; more?: OutRepo[] }, history: string): Promise<void> {
    await this.start();
    const { id, local, workspace, home, session, branch, more } = p;
    if (this.of(local)) return;
    const asked = { session: { ...session, id }, history };
    this.begin({ kind: "out", id, local, workspace, home, ...(branch ? { branch } : {}), ...(more?.length ? { more } : {}) }, branch || more?.some((r) => r.branch) ? "carrying" : "passing", asked);
  }

  /** Brings a session of the cloud to this PC. */
  async back(p: Omit<InPassage, "kind" | "handed" | "worktree" | "repos" | "ready" | "mine" | "cancelled">): Promise<void> {
    await this.start();
    if (!this.of(p.session)) this.begin({ kind: "in", ...p }, clones(p) ? "cloning" : "saving");
  }

  /** Gives up, if the other side hasn't said it is done. */
  cancel(session: string): void {
    const r = [...this.running.values()].find(({ passage: p }) => (p.kind === "out" ? p.local : p.session) === session);
    if (!r || r.passage.cancelled) return;
    if (r.passage.kind === "out" ? r.passage.passed : r.passage.ready || r.passage.mine) return;
    r.passage.cancelled = true;
    this.tell();
    void this.save().catch(() => undefined);
    // What it is at ends now; `run` goes on from there to undo it.
    r.controller.abort();
  }

  private async run(r: Running): Promise<void> {
    const { passage } = r;
    let why: CrossingFailure | null = null;
    try {
      if (!passage.cancelled) await (passage.kind === "out" ? this.runOut(r, passage) : this.runIn(r, passage));
    } catch (e) {
      if (this.leaving) return;
      if (!passage.cancelled) why = this.failureOf(r, e);
    }
    if (this.leaving) return;
    if (passage.cancelled || why) {
      // Its own signal: the passage's is the one that was cut.
      r.controller = new AbortController();
      if (!(await this.undo(r, r.controller.signal, why))) return;
    }
    this.running.delete(passage.id);
    await this.save().catch((e: unknown) => console.warn("[cloud] the end of a passage wasn't kept", e));
    await this.copies.remove(textOf(passage)).catch(() => undefined);
    this.tell();
    if (why) this.here.failed(why, passage);
  }

  private failureOf({ passage, asked }: Running, e: unknown): CrossingFailure {
    const url = e instanceof Failed && e.url ? e.url : passage.kind === "out" ? (passage.head ?? asked?.session)?.repo?.url : passage.repo?.url;
    const device = e instanceof CloudError && typeof e.data?.device === "string" ? e.data.device : undefined;
    const why = e instanceof Failed ? { code: e.code, detail: e.message, ...(e.total ? { total: e.total } : {}) } : { code: "refused" as const, detail: codeOf(e) ?? said(e) };
    return { kind: passage.kind, ...why, ...(url ? { url } : {}), ...(device ? { device } : {}) };
  }

  /** Tries until there is an answer, also if it's a no. */
  private async until<T>(ask: () => Promise<T>, signal: AbortSignal, asNo: (e: unknown) => boolean = isRefusal): Promise<T> {
    for (let fails = 0; ; fails++) {
      if (signal.aborted) throw new Stopped();
      try {
        return await ask();
      } catch (e) {
        // Also given up by then: what the other side said is still so.
        if (asNo(e)) throw e;
        if (signal.aborted) throw new Stopped();
      }
      await wait(Math.min(this.retry.max, this.retry.min * 2 ** Math.min(fails, 8)), signal);
    }
  }

  // --- to the cloud -------------------------------------------------------------------------------

  private async runOut(r: Running, p: OutPassage): Promise<void> {
    let { signal } = r.controller;
    if (!p.passed) {
      if (!p.head && !r.asked) {
        // Closed while the changes went: nobody was asked anything, and the session is here as it was.
        p.cancelled = true;
        return;
      }
      p.head ??= await this.prepared(r, p, r.asked!);
      this.step(r, "passing");
      const history = r.asked?.history ?? (await this.copies.read(textOf(p)));
      p.passed = await this.pass(r, p.id, p.head, history, signal);
      if (p.passed !== p.id && p.cancelled) {
        // Giving up deletes the one this passage made. That one was there before and may have work of its
        // own: the session is the cloud's.
        p.cancelled = false;
        r.controller = new AbortController();
        ({ signal } = r.controller);
        this.tell();
      }
      await this.keep(signal);
    }
    const { passed: session, local, home } = p;
    const more = { ...(r.row ? { row: r.row } : {}), ...(session === p.id ? {} : { already: true }) };
    await this.until(() => this.here.moved({ local, home, session, ...more }), signal, () => false);
  }

  /** Everything that has to be on disk before anybody is asked. */
  private async prepared(r: Running, p: OutPassage, { session, history }: NonNullable<Running["asked"]>): Promise<NonNullable<OutPassage["head"]>> {
    const { signal } = r.controller;
    await this.save();
    r.carried = [];
    for (const { workspace, branch, url } of [{ workspace: p.workspace, branch: p.branch, url: undefined }, ...(p.more ?? [])]) {
      if (!branch) continue;
      if (signal.aborted) throw new Stopped();
      try {
        await this.here.carry(workspace, branch, session.title);
      } catch (e) {
        throw new Failed("push", said(e), undefined, url);
      }
      r.carried.push({ workspace, branch });
    }
    if (signal.aborted) throw new Stopped();
    await this.copies.write(textOf(p), history);
    const repo = session.repo && { ...session.repo, ...(p.branch ? { branch: p.branch } : {}) };
    const repos = session.repos?.map((one) => {
      const branch = p.more?.find((m) => m.url === one.url)?.branch;
      return branch ? { ...one, branch } : one;
    });
    const head = { ...session, ...(repo ? { repo } : {}), ...(repos ? { repos } : {}), device: this.here.device(), handoffFrom: `${p.local}_${this.here.deviceId()}`.slice(-80) };
    p.head = head;
    await this.save();
    return head;
  }

  /** The id of the session in the cloud, once the server says it has it. */
  private async pass(r: Running, id: string, head: NonNullable<OutPassage["head"]>, history: string, signal: AbortSignal): Promise<string> {
    try {
      r.row = (await this.until(() => this.api.importSession(head, history, signal), signal)).session;
      return id;
    } catch (e) {
      // It went already, with another id: an attempt this PC doesn't remember.
      const there = codeOf(e) === "already_in_cloud" && e instanceof CloudError ? e.data?.session : null;
      if (typeof there === "string") return there;
      throw e;
    }
  }

  // --- to this PC -----------------------------------------------------------------------------------

  private async runIn(r: Running, p: InPassage): Promise<void> {
    const { signal } = r.controller;
    if (!p.mine && !p.ready) {
      if (clones(p) && r.resumed) {
        // Closed while it was cloned: nobody was asked anything, and the session is there as it was.
        p.cancelled = true;
        return;
      }
      if (p.cloneIn) {
        p.workspace = await this.cloned(p.repo?.url ?? "", p.cloneIn, signal);
        delete p.cloneIn;
      }
      for (const one of p.more ?? []) {
        if (!one.cloneIn) continue;
        one.workspace = await this.cloned(one.url, one.cloneIn, signal);
        delete one.cloneIn;
      }
      this.step(r, "saving");
      await this.save();
      const ask = () => this.api.handoff(p.session, p.id, this.here.device(), p.allowSecrets);
      await this.until(ask, signal);
      const beat = setInterval(() => void ask().catch(() => undefined), KEEP_MS);
      try {
        if (!p.handed) {
          p.handed = await this.handedOver(p, signal);
          await this.save();
        }
        this.step(r, "fetching");
        await this.gather(p, p.handed, signal);
      } finally {
        clearInterval(beat);
      }
      p.ready = true;
      await this.save();
    }
    if (!p.mine) {
      try {
        const { messages } = await this.until(() => this.api.handoffDone(p.session, p.id), signal, (e) => isRefusal(e) && codeOf(e) !== "not_ready");
        p.mine = messages ?? [];
      } catch (e) {
        // Somebody deleted the cloud's: this one is the only one left.
        if (!isGone(e)) throw e;
        p.mine = [];
      }
      await this.keep(signal);
    }
    // It is this PC's now, and nothing can give it back.
    const mine = p.mine;
    const file = (id: string) => this.api.file(p.session, id);
    await this.until(async () => this.here.arrived({ ...(await this.conversation(p)), from: p.session, messages: mine, left: p.handed?.left ?? 0, file }), signal, () => false);
  }

  private async cloned(url: string, parent: string, signal: AbortSignal): Promise<string> {
    // Git can't be stopped halfway: given up, the clone ends by itself and stays.
    const stopped = new Promise<never>((_, reject) => {
      const stop = () => reject(new Stopped());
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
    });
    try {
      return await Promise.race([this.here.clone(url, parent), stopped]);
    } catch (e) {
      throw e instanceof Stopped ? e : new Failed("fetch", said(e), undefined, url);
    }
  }

  /** Waits for the computer to push what it has and say so. */
  private async handedOver(p: InPassage, signal: AbortSignal): Promise<HandedOver> {
    let after = p.after;
    type Said = HandedOver & { error?: string; detail?: string; files?: string[]; total?: number; url?: string };
    let found: Said | null = null;
    while (!found) {
      if (signal.aborted) throw new Stopped();
      const own = new AbortController();
      const stop = () => own.abort();
      signal.addEventListener("abort", stop, { once: true });
      const take = (frames: SseFrame[]) => {
        for (const frame of frames) {
          if (frame.event !== "event") continue;
          const { seq, kind, data } = JSON.parse(frame.data) as StoredEvent;
          after = Math.max(after, seq);
          if (kind !== "handoff" || (data as { id?: string }).id !== p.id) continue;
          found = data as HandedOver;
          own.abort();
        }
      };
      await this.api.events(p.session, after, take, own.signal).catch((e: unknown) => {
        if (isGone(e)) throw e;
      });
      signal.removeEventListener("abort", stop);
      if (!found) await wait(this.retry.min, signal);
    }
    const { error, detail, branch, sha, left, history, repos, url } = found as Said;
    const { files = [], total } = found as Said;
    if (error === "secrets_committed") throw new Failed("secrets", files.join("\n"), total, url);
    if (error) throw new Failed(["rejected", "denied", "offline"].includes(error) ? (error as "rejected") : "failed", detail ?? error, undefined, url);
    return { branch, sha, left, history, ...(repos ? { repos } : {}) };
  }

  /** Has everything here before the cloud's lets go. */
  private async gather(p: InPassage, handed: HandedOver, signal: AbortSignal): Promise<void> {
    const { branch, sha, history } = handed;
    // Without the repository's address there is nowhere to fetch it from: the conversation comes alone.
    if (p.repo && branch && sha && !p.worktree) {
      try {
        p.worktree = await this.here.place({ workspace: p.workspace, url: p.repo.url, session: p.local, branch, sha });
      } catch (e) {
        throw new Failed("fetch", said(e));
      }
      await this.save();
    }
    for (const { url, branch: from, sha: at } of handed.repos ?? []) {
      const one = p.more?.find((m) => repoKey(m.url) === repoKey(url));
      if (!one || p.repos?.some((r) => r.url === url)) continue;
      try {
        const tree = await this.here.place({ workspace: one.workspace, url, session: p.local, branch: from, sha: at });
        p.repos = [...(p.repos ?? []), { url, workspace: one.workspace, path: tree.path, branch: tree.branch, sha: at }];
      } catch (e) {
        throw new Failed("fetch", said(e), undefined, url);
      }
      await this.save();
    }
    const whole = history ? await this.wholeOf(p.session, history, signal) : null;
    await this.copies.write(textOf(p), whole ?? JSON.stringify({ view: await this.viewOf(p.session, signal) }));
  }

  /** The conversation's file. Null when it isn't there: the account had no room for it. */
  private async wholeOf(session: string, file: string, signal: AbortSignal): Promise<string | null> {
    try {
      return await this.until(async () => (await this.api.file(session, file)).text(), signal);
    } catch (e) {
      if (e instanceof CloudError && e.status === 404) return null;
      throw e;
    }
  }

  /** The conversation as the events tell it, when the whole one doesn't fit in a file. */
  private viewOf(session: string, signal: AbortSignal): Promise<SessionView> {
    return this.until(async () => {
      let view = emptyView();
      let whole = false;
      const own = new AbortController();
      const stop = () => own.abort();
      signal.addEventListener("abort", stop, { once: true });
      const take = (frames: SseFrame[]) => {
        for (const { event, data } of frames) {
          if (event === "event") view = applyEvent(view, JSON.parse(data) as StoredEvent);
          else if (event === "live") {
            whole = true;
            own.abort();
          }
        }
      };
      await this.api.events(session, 0, take, own.signal).catch((e: unknown) => {
        if (!whole) throw e;
      });
      signal.removeEventListener("abort", stop);
      if (!whole) throw new Error("the conversation didn't arrive whole");
      return view;
    }, signal);
  }

  private async conversation(p: InPassage): Promise<Pick<Brought, "chat" | "images">> {
    const { importHistory } = await import("./sessionHistory");
    const text = await this.copies.read(textOf(p));
    const { view } = JSON.parse(text) as { view?: SessionView };
    const { chat, images } = importHistory(view ? JSON.stringify({ v: 1, from: null, chat: view, images: {} }) : text);
    return { images, chat: { ...chat, id: p.local, title: p.title || chat.title, workspace: p.workspace, ...(p.worktree ? { worktree: p.worktree } : {}), repos: p.repos?.map(({ sha: _sha, ...r }) => r) } };
  }

  // --- coming to nothing ------------------------------------------------------------------------------

  /** Leaves both sides as they were. False when the app leaves first: it goes on when it opens. */
  private async undo({ passage: p, carried }: Running, signal: AbortSignal, why: CrossingFailure | null): Promise<boolean> {
    try {
      if (p.kind === "out") {
        // Asked and not known: the cloud's is deleted if it is there, and only then this one goes on.
        if (p.head && !why) await this.until(() => this.api.remove(p.id), signal).catch((e: unknown) => this.answered(e));
        const all = [{ workspace: p.workspace, branch: p.branch }, ...(p.more ?? [])];
        for (const { workspace, branch } of why?.code === "push" ? (carried ?? []) : all) if (branch) await this.here.uncarry(workspace, branch).catch(() => undefined);
        return true;
      }
      // Nobody was asked yet.
      if (clones(p)) return true;
      await this.until(() => this.api.handoffCancel(p.session, p.id), signal).catch((e: unknown) => this.answered(e));
      if (p.worktree && p.handed?.sha) await this.here.unplace({ workspace: p.workspace, worktree: p.worktree, sha: p.handed.sha }).catch(() => undefined);
      for (const { workspace, path, branch, sha } of p.repos ?? []) await this.here.unplace({ workspace, worktree: { path, branch }, sha }).catch(() => undefined);
      return true;
    } catch (e) {
      if (e instanceof Stopped) return false;
      throw e;
    }
  }

  /** A no is an answer: there is nothing there to undo. */
  private answered(e: unknown): void {
    if (e instanceof Stopped) throw e;
    if (!isRefusal(e) && !isLost(e)) throw e;
  }
}
