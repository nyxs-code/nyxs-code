// What the host's tests run on: a server that takes the rules of the channel to the letter, a disk
// that outlives the process, and an app whose turns are the real `runAssistantTurn` with a made-up
// model. A host can be killed at any step: from then on nothing it does reaches anybody, and another
// one starts on the same disk.
import { vi } from "vitest";
import type { Chat } from "@/lib/chatStore";
import { applyDelta, applyEvent, emptyView, type SessionView } from "@/lib/cloud/sessionEvents";
import { runAssistantTurn } from "@/lib/assistantTurn";
import type { Settings } from "@/lib/settings";
import { Host } from "../host";
import type { FromHost, HostIO, ToHost, UserMessage } from "../protocol";
import type { HostApp } from "../session";

export const wire = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const never = <T,>() => new Promise<T>(() => {});

export interface Disk {
  journals: Map<string, string>;
  chats: Map<string, string>;
  /** Copies on their way to the server, by `session/id`, in base64. */
  files: Map<string, string>;
  /** What the agent left in its folder, by path: base64, or why it can't be sent. */
  images: Map<string, string>;
}
export const emptyDisk = (): Disk => ({ journals: new Map(), chats: new Map(), files: new Map(), images: new Map() });

/** A request of the app's, which waits in the server until the host says `taken`. */
type Ask = Extract<ToHost, { id?: string }> & { id: string };

/** The server's side, as server-rs/src/cloud/session_host.rs. */
export class FakeServer {
  events: Record<string, { n: number; kind: string; data: unknown }[]> = {};
  last: Record<string, number> = {};
  asks: Ask[] = [];
  taken: string[] = [];
  withdrawn: string[] = [];
  gaps: [string, number][] = [];
  closes: string[] = [];
  busy: number[] = [];
  ready: string[][] = [];
  /** The host's files, by `session/id`, as far as they got. */
  files: Record<string, Uint8Array> = {};
  /** Why the next ones aren't kept. */
  refuses: string | null = null;
  /** The events that named a file before it was whole here. */
  early: string[] = [];
  deltas = 0;
  secrets: Record<string, string> = { ANTHROPIC_API_KEY: "sk-ant-SECRET-0001" };
  answerSecrets = true;
  ack = true;
  /** The apps that are looking, with each delta in its place. */
  views: Record<string, SessionView> = {};
  private to: ((m: ToHost) => void) | null = null;
  private isReady = false;
  private expected: Record<string, number> = {};

  /** A new channel. What the host says before `ready` is thrown away. */
  open(to: (m: ToHost) => void): void {
    this.to = to;
    this.isReady = false;
    to({ type: "hello", protocol: 1, account: 7, acked: { ...this.last } });
  }
  close(): void {
    this.to = null;
    this.isReady = false;
  }
  get connected(): boolean {
    return this.to !== null;
  }

  ask(ask: Ask): void {
    this.asks.push(ask);
    if (this.isReady) this.tell(ask);
  }
  /** A request after the files it comes with, as many times as it takes. */
  private tell(ask: Ask): void {
    if (ask.type === "import") {
      const bytes = Buffer.from(this.history, "utf8");
      for (let offset = 0; offset < bytes.length; offset += 1000) {
        const data = bytes.subarray(offset, offset + 1000).toString("base64");
        this.to?.({ type: "file", session: ask.session, message: ask.id, id: "history", size: bytes.length, offset, data });
      }
    }
    this.to?.(ask);
  }
  /** The conversation that the imports bring. */
  history = "";
  bring(session: string, id: string, history: string): void {
    this.history = history;
    this.ask({ type: "import", session, id, device: "Home", files: [{ id: "history", name: "history.json", type: "application/json" }], start: { title: "Brought", settings: {}, repo: { url: "https://github.com/acme/app", branch: "nyxs/wip-login-1" }, branch: `nyxs/${session}` } });
  }
  say(session: string, id: string, text: string, more: Partial<UserMessage> = {}): void {
    this.ask({ type: "message", session, id, text, start: { title: "First words", settings: {} }, ...more });
  }

  hear(m: FromHost): void {
    if (!this.to) return;
    if (m.type === "ready") {
      this.isReady = true;
      this.ready.push(m.running);
      for (const ask of this.asks) this.tell(ask);
      return;
    }
    if (!this.isReady) return;
    switch (m.type) {
      case "event": {
        const last = this.last[m.session] ?? 0;
        const next = this.expected[m.session] ?? last + 1;
        if (m.n > next) {
          this.closes.push(`gap in ${m.session}: ${m.n} after ${last}`);
          const { to } = this;
          this.close();
          this.open(to);
          return;
        }
        if (m.n === next) {
          delete this.expected[m.session];
          for (const [, fid] of JSON.stringify(m.data).matchAll(/"(?:fid|history)":"([^"]+)"/g)) if (!this.files[`${m.session}/${fid}`]) this.early.push(`${fid} in ${m.n}`);
          (this.events[m.session] ??= []).push({ n: m.n, kind: m.kind, data: m.data });
          this.last[m.session] = m.n;
          this.views[m.session] = applyEvent(this.views[m.session] ?? emptyView(), { seq: m.n, kind: m.kind, data: m.data });
        }
        if (this.ack) this.to({ type: "ack", session: m.session, n: this.last[m.session] });
        break;
      }
      case "gap":
        this.gaps.push([m.session, m.n]);
        this.expected[m.session] = m.n;
        break;
      case "file": {
        const key = `${m.session}/${m.id}`;
        const data = new Uint8Array(Buffer.from(m.data, "base64"));
        const had = this.files[key]?.length ?? 0;
        if (this.refuses) {
          this.files[key] = new Uint8Array();
          this.to({ type: "refused", session: m.session, id: m.id, why: this.refuses });
        } else if (m.offset <= had && m.offset + data.length >= had) {
          this.files[key] = new Uint8Array([...(this.files[key] ?? new Uint8Array()).subarray(0, m.offset), ...data]);
        }
        break;
      }
      case "delta":
        this.deltas++;
        this.views[m.session] = applyDelta(this.views[m.session] ?? emptyView(), m.data);
        break;
      case "taken":
      case "withdrawn":
        (m.type === "taken" ? this.taken : this.withdrawn).push(m.id);
        this.asks = this.asks.filter((a) => a.id !== m.id);
        break;
      case "busy":
        this.busy.push(m.turns);
        break;
      case "secrets":
        if (this.answerSecrets) this.to({ type: "secrets", req: m.req, items: Object.entries(this.secrets).map(([key, value]) => ({ key, value })) });
        break;
    }
  }
  withdraw(id: string, session: string): void {
    this.to?.({ type: "withdraw", id, session });
  }

  /** The chat as the app has it, only from what was stored. */
  view(session: string): SessionView {
    return (this.events[session] ?? []).reduce<SessionView>((v, e) => applyEvent(v, { seq: e.n, ...e }), emptyView());
  }
}

export type Step = (what: string, when: "before" | "after") => void;

/** A host process on `disk`, talking to `server`. `step` sees everything it does outside. */
export function startHost(disk: Disk, server: FakeServer, { step = () => {}, app: more = {} }: { step?: Step; app?: Partial<HostApp> } = {}) {
  let dead = false;
  const inbox: string[] = [];
  let wakeReader: (() => void) | null = null;
  let stopped = false;
  const logs: string[] = [];
  const kept: Record<string, string>[] = [];
  /** Does something outside, unless the process dies before or after. */
  const act = async <T,>(what: string, fn: () => T): Promise<T> => {
    if (dead) return never();
    step(what, "before");
    if (dead) return never();
    await Promise.resolve();
    if (dead) return never();
    const out = fn();
    step(what, "after");
    return dead ? never() : out;
  };
  const io: HostIO = {
    read: async () => {
      if (dead) return never();
      if (!inbox.length && !stopped) await new Promise<void>((r) => (wakeReader = r));
      return dead ? never() : { lines: inbox.splice(0), stop: stopped };
    },
    write: (lines) =>
      act("write", () => {
        for (const line of lines) if (!dead) server.hear(JSON.parse(line) as FromHost);
        return 0;
      }),
    journals: async () => [...disk.journals.keys()].sort(),
    readJournal: async (s) => disk.journals.get(s) ?? "",
    appendJournal: (s, text) => act(`append ${/"r":"(\w+)"/.exec(text)?.[1]}`, () => void disk.journals.set(s, (disk.journals.get(s) ?? "") + text)),
    replaceJournal: (s, text) => act("replace", () => void disk.journals.set(s, text)),
    keepImage: (s, id, path) =>
      act("keep image", () => {
        const data = disk.images.get(path);
        if (!data || data === "too_large") throw new Error(data ?? "gone");
        disk.files.set(`${s}/${id}`, data);
        return { name: path.split("/").at(-1)!, mime: "image/png", size: Buffer.from(data, "base64").length };
      }),
    keepFile: (s, id, data) => act(`keep ${id === "import" ? id : "file"}`, () => void disk.files.set(`${s}/${id}`, data)),
    readFile: async (s, id, offset, len) => {
      const data = disk.files.get(`${s}/${id}`);
      if (dead) return never();
      if (data === undefined) return null;
      const bytes = Buffer.from(data, "base64");
      return { size: bytes.length, data: bytes.subarray(offset, offset + len).toString("base64") };
    },
    forgetFiles: (s, which) =>
      act("forget files", () => {
        for (const key of [...disk.files.keys()]) {
          const [session, id] = key.split("/");
          if (session === s && ("ids" in which ? which.ids.includes(id) : !which.but.includes(id))) disk.files.delete(key);
        }
      }),
    keepSecrets: async (items) => void kept.push(items),
    log: (line) => void logs.push(line),
  };
  const saves: Chat[] = [];
  const app: HostApp = {
    place: async (session) => ({ workspace: "/home/nyxs/projects/app", worktree: { path: `/home/nyxs/wt/${session}`, branch: `nyxs/${session}` } }),
    placeMore: async (session, wanted) => ({
      repos: wanted.map(({ url }) => ({ url, workspace: `/home/nyxs/projects/${url.split("/").at(-1)}`, path: `/home/nyxs/wt/${url.split("/").at(-1)}/${session}`, branch: `nyxs/${session}` })),
      failed: [],
    }),
    folders: () => {},
    load: async (_ws, session) => {
      const text = disk.chats.get(session);
      return text ? (JSON.parse(text) as Chat) : null;
    },
    save: (_ws, chat) =>
      act("save", () => {
        saves.push(chat);
        disk.chats.set(chat.id, JSON.stringify(chat));
      }),
    quiet: async () => {},
    handOff: (_place, branch) => act("push", () => ({ branch, sha: "a".repeat(40), left: 0 })),
    remove: (_place, _chat, session) => act("remove", () => void disk.chats.delete(session)),
    prepare: async (m) => ({ message: { id: m.id, role: "user", content: m.text }, modelText: m.text }),
    settings: async (_start, model) => ({ settings: {} as Settings, modelId: model || "anthropic:claude" }),
    effort: (v) => (v ? (v as "high") : undefined),
    gate: async () => true,
    runTurn: (turn, env) => (dead ? never() : runAssistantTurn(turn, env)),
    title: async () => "",
    backgroundShell: () => {},
    backgroundWork: () => 0,
    turnEnded: () => {},
    ...more,
  };
  const host = new Host(io, app);
  const deliver = (m: ToHost) => {
    if (dead) return;
    inbox.push(JSON.stringify(m));
    wakeReader?.();
    wakeReader = null;
  };
  const running = host.run();
  return {
    host,
    io,
    logs,
    kept,
    saves,
    running,
    connect: () => server.open(deliver),
    deliver,
    /** The process is gone, as with SIGKILL. */
    die() {
      dead = true;
      server.close();
    },
    get dead() {
      return dead;
    },
    /** SIGTERM. */
    stop() {
      stopped = true;
      wakeReader?.();
    },
  };
}
export type Running = ReturnType<typeof startHost>;

/** Lets fake time pass until `done`, or fails. */
export async function until(done: () => boolean, what: string, ms = 120_000): Promise<void> {
  for (let t = 0; t < ms; t += 25) {
    if (done()) return;
    await vi.advanceTimersByTimeAsync(25);
  }
  if (!done()) throw new Error(`never: ${what}`);
}
