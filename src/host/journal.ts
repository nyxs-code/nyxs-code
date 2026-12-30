// A session's journal: what can't be lost when this process dies at any moment. One JSON per line,
// only added to, and written before anything it says leaves for the server:
//
//   session   what it was made from (`SessionStart`)
//   place     where it works
//   base      the events up to `n` are in the saved conversation (and confirmed): the ones before
//             aren't here any more
//   event     one for the server
//   taken     a message (or a stop, an answer…) of the user that is done with
//   import    it came from another computer, with the conversation it had there
//   turn/end  a turn started, and ended
//   deleted   the session is gone, and stays gone
//
// The saved conversation (lib/sessionStorage.ts) is written every few seconds, so it can be behind
// what the server has or ahead of it. The journal isn't: `base` plus its events is what everybody saw.
import type { ChatMessage } from "@/components/Message";
import type { CloudAttachment, SessionEvents, SessionHandoff, SessionQuestion, SessionStatus } from "@/lib/cloud/sessionEvents";
import type { SessionRepo, SessionWorktree } from "@/lib/chatStore";
import type { Channel } from "./channel";
import { bytesOf } from "./files";
import type { FromHost, HostIO, SessionStart } from "./protocol";

export interface Place {
  /** The project's folder, under which the session is saved. */
  workspace: string;
  worktree?: SessionWorktree;
  /** The other repositories it works with, each in a worktree of its own. */
  repos?: SessionRepo[];
}

export interface Base {
  n: number;
  /** The last message the events up to `n` gave, to tell apart one saved and never sent. */
  last: string | null;
  status: SessionStatus;
  detail?: string;
  preview: string;
  question: SessionQuestion | null;
}

/** Where a conversation that came from another computer was. */
export interface Brought {
  /** The request that brought it. */
  id: string;
  /** Its folder there. */
  from: string | null;
  /** Its last message. */
  last: string | null;
}

export interface JournalEvent {
  n: number;
  kind: string;
  data: unknown;
}

type Record_ =
  | { r: "session"; start: SessionStart }
  | { r: "place"; place: Place }
  | ({ r: "base" } & Base)
  | ({ r: "event" } & JournalEvent)
  | { r: "taken"; id: string }
  | ({ r: "import" } & Brought)
  | { r: "turn"; modelId: string }
  | { r: "end" }
  | { r: "deleted" };
export type JournalRecord = Record_;

/** What a journal says. */
export interface Kept {
  start: SessionStart | null;
  place: Place | null;
  base: Base;
  events: JournalEvent[];
  taken: string[];
  brought: Brought | null;
  /** A turn that started and never ended, with its model. */
  openTurn: { modelId: string } | null;
  deleted: boolean;
}

export const NO_BASE: Base = { n: 0, last: null, status: "queued", preview: "", question: null };
/** Ids remembered: the server asks again until it hears `taken`, within one or two channels. */
const TAKEN_KEPT = 300;

export function parseJournal(text: string): Kept {
  const kept: Kept = { start: null, place: null, base: NO_BASE, events: [], taken: [], brought: null, openTurn: null, deleted: false };
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let one: Record_;
    try {
      one = JSON.parse(line) as Record_;
    } catch {
      continue; // cut by a crash: it never left this computer either
    }
    switch (one.r) {
      case "session":
        kept.start = one.start;
        break;
      case "place":
        kept.place = one.place;
        break;
      case "base": {
        const { r: _r, ...base } = one;
        kept.base = base;
        kept.events = [];
        break;
      }
      case "event":
        kept.events.push({ n: one.n, kind: one.kind, data: one.data });
        break;
      case "taken":
        kept.taken.push(one.id);
        break;
      case "import":
        kept.brought = { id: one.id, from: one.from, last: one.last };
        break;
      case "turn":
        kept.openTurn = { modelId: one.modelId };
        break;
      case "end":
        kept.openTurn = null;
        break;
      case "deleted":
        kept.deleted = true;
        break;
      default:
        break; // of a newer Nyxs
    }
  }
  kept.taken = kept.taken.slice(-TAKEN_KEPT);
  return kept;
}

const line = (record: Record_) => `${JSON.stringify(record)}\n`;

/** A piece of a file in one message, before base64: the server takes up to 1 MB in all. */
const FILE_PIECE = 512 * 1024;
export const HISTORY_FILE = { name: "history.json", mime: "application/json" };

interface Sent {
  id: string;
  name: string;
  mime: string;
}

/** The files an event names. The ones the user attached are among them: the server has those, and
 *  there is no copy here to send. */
function filesOf({ kind, data }: Pick<JournalEvent, "kind" | "data">): Sent[] {
  if (kind === "handoff") {
    const { history } = data as Extract<SessionHandoff, { history?: string }>;
    return history ? [{ id: history, ...HISTORY_FILE }] : [];
  }
  const from: Partial<ChatMessage> | undefined =
    kind === "message" ? (data as SessionEvents["message"]).message : kind === "patch" ? (data as SessionEvents["patch"]).set : undefined;
  const shown = Object.values(from?.cloudFiles ?? {}).flatMap((f) => ("fid" in f ? [{ id: f.fid, name: f.name, mime: f.mime }] : []));
  const attached = (from?.images ?? []).flatMap((i: NonNullable<ChatMessage["images"]>[number] & CloudAttachment) =>
    i.fid ? [{ id: i.fid, name: i.name ?? "", mime: i.mediaType }] : [],
  );
  return [...shown, ...attached];
}

interface Said {
  send?: string;
  files?: Sent[];
}

interface Item extends Said {
  /** Its number, for an event. */
  n?: number;
  /** For the disk, first. */
  keep?: string;
  delta?: boolean;
  /** The journal again from scratch, when nothing in it is needed any more. */
  rewrite?: () => string | null;
}

/** Writes a session's journal and says what it holds, in order and never the other way round. */
export class SessionJournal {
  readonly session: string;
  /** The number of the last event. */
  n: number;
  acked = 0;
  /** The last event that has been through the disk: the ones after it are about to. */
  private written: number;
  private taken: Set<string>;
  private io: HostIO;
  private channel: Channel;
  private items: Item[] = [];
  private pumping: Promise<void> | null = null;
  /** Since the last `hello` the server hasn't heard what is missing after this number. */
  private behind: number | null = null;
  /** Said in this run: a channel that was cut may have lost them. */
  private saidTaken: string[] = [];
  /** The files the server has heard of on this channel. */
  private sentFiles = new Set<string>();
  /** The ones of the events it hasn't confirmed, whose copies are still needed. */
  private needed: { n: number; ids: string[] }[] = [];
  /** The events are on disk only: with a disk that fails, these too. */
  private unwritten: JournalEvent[] = [];

  constructor(session: string, kept: Kept, io: HostIO, channel: Channel) {
    this.session = session;
    this.n = this.written = kept.events.at(-1)?.n ?? kept.base.n;
    this.taken = new Set(kept.taken);
    this.io = io;
    this.channel = channel;
    for (const e of kept.events) this.need(e.n, filesOf(e));
  }

  /** The copies that can't be deleted yet. */
  get filesInUse(): string[] {
    return this.needed.flatMap((e) => e.ids);
  }

  private need(n: number, files: Sent[]): void {
    if (files.length) this.needed.push({ n, ids: files.map((f) => f.id) });
  }

  /** Lets go of the copies the server has. */
  private release(): void {
    const done = this.needed.filter((e) => e.n <= this.acked);
    if (!done.length) return;
    this.needed = this.needed.filter((e) => e.n > this.acked);
    const still = new Set(this.filesInUse);
    const ids = done.flatMap((e) => e.ids).filter((id) => !still.has(id));
    if (ids.length) void this.io.forgetFiles(this.session, { ids }).catch((err) => this.io.log(`files of ${this.session}: ${String(err)}`));
  }

  has(id: string): boolean {
    return this.taken.has(id);
  }

  note(record: Exclude<Record_, { r: "event" | "taken" }>): void {
    this.push({ keep: line(record) });
  }

  event(n: number, kind: string, data: unknown): void {
    this.n = n;
    const files = filesOf({ kind, data });
    this.need(n, files);
    this.push({ n, files, keep: line({ r: "event", n, kind, data }), send: JSON.stringify({ type: "event", session: this.session, n, kind, data }) });
  }

  delta(data: unknown): void {
    if (this.channel.slow) return;
    this.push({ send: JSON.stringify({ type: "delta", session: this.session, data }), delta: true });
  }

  /** A request of the user's is done with: it isn't done twice, whatever happens now. */
  took(id: string | undefined): void {
    if (!id) return;
    const first = !this.taken.has(id);
    this.taken.add(id);
    this.saidTaken = [...this.saidTaken.filter((t) => t !== id), id].slice(-TAKEN_KEPT);
    this.push({ ...(first ? { keep: line({ r: "taken", id }) } : {}), send: JSON.stringify({ type: "taken", id }) });
  }

  ack(n: number): void {
    this.acked = Math.max(this.acked, Math.min(n, this.n));
    this.unwritten = this.unwritten.filter((e) => e.n > this.acked);
    this.release();
  }

  /**
   * A new channel, where the server has the events up to `acked`. With more of them than this
   * computer (its disk was wiped, or put back), the numbers go on from there: true.
   */
  hello(acked: number): boolean {
    const ahead = acked > this.n;
    if (ahead) this.n = this.written = acked;
    this.acked = acked;
    this.behind = acked;
    this.sentFiles.clear();
    this.release();
    this.push({});
    return ahead;
  }

  /** `text` in place of the whole journal, if by then everything in it was confirmed. */
  rewrite(text: () => Record_[] | null): void {
    this.push({
      rewrite: () => {
        if (this.acked !== this.n || this.behind !== null || this.unwritten.length) return null;
        const records = text();
        if (!records) return null;
        return [...records, ...[...this.taken].slice(-TAKEN_KEPT).map((id): Record_ => ({ r: "taken", id }))].map(line).join("");
      },
    });
  }

  /** Nothing but that it was deleted. */
  erase(): void {
    this.push({ rewrite: () => line({ r: "deleted" }) });
  }

  /** Resolves once all of it is on disk and handed to the channel. */
  async settled(): Promise<void> {
    while (this.pumping) await this.pumping;
  }

  private push(item: Item): void {
    this.items.push(item);
    this.start();
  }

  private start(): void {
    this.pumping ??= this.pump().finally(() => {
      this.pumping = null;
      // What came between the last look and this.
      if (this.items.length) this.start();
    });
  }

  private async pump(): Promise<void> {
    // After whatever the caller is doing now, so that what goes together is written together.
    await Promise.resolve();
    while (this.items.length) {
      const at = this.items.findIndex((i) => i.rewrite);
      if (at === 0) {
        const text = this.items.shift()!.rewrite!();
        if (text !== null) await this.io.replaceJournal(this.session, text).catch((err) => this.io.log(`journal of ${this.session}: ${String(err)}`));
        continue;
      }
      const batch = this.items.splice(0, at < 0 ? this.items.length : at);
      const text = batch.map((i) => i.keep ?? "").join("");
      if (text) {
        try {
          await this.io.appendJournal(this.session, text);
        } catch (err) {
          // A full disk. The server still gets it all; only a crash before it confirms would lose it.
          this.io.log(`journal of ${this.session}: ${String(err)}`);
          this.unwritten.push(...parseJournal(text).events);
        }
      }
      this.written = batch.reduce((n, i) => i.n ?? n, this.written);
      if (this.behind === null) await this.say(batch);
      await this.catchUp();
    }
  }

  /** Each event after the files it names. Leaves it when another channel opens: all of it is in the
   *  journal by then, and is said again from there. */
  private async say(items: readonly Said[]): Promise<void> {
    let out: string[] = [];
    for (const { send, files } of items) {
      for (const file of files ?? []) {
        if (this.sentFiles.has(file.id)) continue;
        this.channel.send(out);
        out = [];
        if (!(await this.sendFile(file))) return;
      }
      if (send) out.push(send);
    }
    this.channel.send(out);
  }

  /** False when another channel opened meanwhile. */
  private async sendFile(file: Sent): Promise<boolean> {
    let offset = 0;
    for (;;) {
      const piece = await this.io.readFile(this.session, file.id, offset, FILE_PIECE).catch((err) => {
        this.io.log(`a file of ${this.session}: ${String(err)}`);
        return null;
      });
      if (this.behind !== null) return false;
      if (piece) {
        const said: FromHost = { type: "file", session: this.session, ...file, size: piece.size, offset, data: piece.data };
        this.channel.send([said]);
        offset += bytesOf(piece.data).length;
        await this.channel.drained();
        if (this.behind !== null) return false;
        if (piece.data && offset < piece.size) continue;
      }
      this.sentFiles.add(file.id);
      return true;
    }
  }

  /** Says again what the server doesn't have. What was about to be said is in the journal by now. */
  private async catchUp(): Promise<void> {
    while (this.behind !== null) {
      const from = this.behind;
      const missing = from < this.written;
      const kept = missing ? parseJournal(await this.io.readJournal(this.session).catch(() => "")).events : [];
      if (this.behind !== from) continue; // another channel meanwhile
      this.behind = null;
      const events = [...kept, ...this.unwritten].filter((e) => e.n > from).sort((a, b) => a.n - b.n);
      const out: Said[] = [];
      let next = from + 1;
      for (const e of events) {
        if (e.n < next) continue;
        if (e.n > next) out.push({ send: JSON.stringify({ type: "gap", session: this.session, n: e.n }) });
        out.push({ files: filesOf(e), send: JSON.stringify({ type: "event", session: this.session, ...e }) });
        next = e.n + 1;
      }
      if (next <= this.written) out.push({ send: JSON.stringify({ type: "gap", session: this.session, n: this.written + 1 }) });
      await this.say([...out, ...this.saidTaken.map((id) => ({ send: JSON.stringify({ type: "taken", id }) }))]);
    }
  }
}
