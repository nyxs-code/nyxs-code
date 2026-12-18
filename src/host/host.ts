// `nyxs --host`: all the cloud sessions of an account, in one process inside its computer. It takes
// what the server asks, shares out the turns and keeps the account's keys; each session looks after
// itself (session.ts) and what it can't lose is in its journal (journal.ts).
import { createRedactor, type Redactor } from "@/lib/cloud/sessionEvents";
import { Channel } from "./channel";
import { BROUGHT_FILE } from "./carry";
import { bytesOf } from "./files";
import { parseJournal } from "./journal";
import { isSessionId, PROTOCOL, type HostIO, type ImportRequest, type ToHost, type UserMessage } from "./protocol";
import { CloudSession, type HostApp, type SessionDeps } from "./session";

/** Turns at once. */
export const MAX_TURNS = 2;
const BUSY_EVERY_MS = 60_000;
/** The server answers as soon as it can; a turn doesn't wait for it forever. */
export const SECRETS_WAIT_MS = 2 * 60_000;
/** What there is to save and leave before the computer stops: it gives 10 s. */
const LEAVE_WAIT_MS = 8000;

/** Of one file: the server sends less, also of a whole conversation. */
const MAX_FILE_BYTES = 64 * 1024 * 1024;

interface Arriving {
  bytes: Uint8Array<ArrayBuffer>;
  /** How much of it is here, from the start. */
  got: number;
}

interface Asked {
  resolve: (items: Record<string, string>) => void;
  reject: (err: Error) => void;
}

export class Host {
  readonly sessions = new Map<string, CloudSession>();
  readonly channel: Channel;
  readonly io: HostIO;
  private deps: SessionDeps;
  private asked = new Map<number, Asked>();
  private lastReq = 0;
  /** Every secret there has been: one that was changed meanwhile isn't less of a secret. */
  private secrets = new Set<string>();
  private redactor: Redactor = createRedactor([]);
  /** What the server had of each session at the last `hello`, for one this computer doesn't have. */
  private acked: Record<string, number> = {};
  private heard = false;
  /** Files on their way, by session, message and file. A message comes after all of its own. */
  private files = new Map<string, Arriving>();
  private busyTimer: ReturnType<typeof setInterval> | null = null;
  private toldBusy = -1;
  private leaving = false;

  constructor(io: HostIO, app: HostApp) {
    // An error can quote what failed: a command with its token, an answer of a provider.
    this.io = { ...io, log: (line) => io.log(this.redactor.text(line)) };
    this.channel = new Channel(this.io);
    this.deps = {
      io: this.io,
      channel: this.channel,
      app,
      secrets: (signal) => this.askSecrets(signal),
      redactor: () => this.redactor,
      changed: () => this.share(),
    };
  }

  /** Runs until it is told to stop. */
  async run(): Promise<void> {
    await this.recover();
    this.busyTimer = setInterval(() => this.tellBusy(true), BUSY_EVERY_MS);
    for (;;) {
      const { lines, stop } = await this.io.read();
      for (const line of lines) this.take(line);
      if (stop) break;
    }
    await this.leave();
  }

  /** Every session there is, and what a process that died left halfway in them. */
  private async recover(): Promise<void> {
    for (const id of await this.io.journals()) {
      const kept = parseJournal(await this.io.readJournal(id));
      const session = new CloudSession(id, kept, this.deps);
      this.sessions.set(id, session);
      // Copies that nothing names: the process died between making one and saying so. The ones of a
      // conversation that was arriving are named in it, and it goes on from there.
      const arriving = kept.brought && !kept.deleted && !kept.taken.includes(kept.brought.id);
      const inUse = [...session.journal.filesInUse, ...(kept.brought && !kept.deleted ? [BROUGHT_FILE] : [])];
      if (!arriving) await this.io.forgetFiles(id, { but: inUse }).catch((err) => this.io.log(`${id}: ${String(err)}`));
      if (kept.deleted || (!kept.events.length && !kept.openTurn)) continue;
      await session.recover(kept).catch((err) => this.io.log(`${id}: couldn't be taken up again: ${String(err)}`));
    }
  }

  private async leave(): Promise<void> {
    this.leaving = true;
    if (this.busyTimer) clearInterval(this.busyTimer);
    for (const { reject } of this.asked.values()) reject(new Error("the computer is stopping"));
    const left = (async () => {
      await Promise.allSettled([...this.sessions.values()].map((s) => s.leave()));
      this.tellBusy(false);
      await this.channel.drained();
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([left, new Promise((r) => (timer = setTimeout(r, LEAVE_WAIT_MS)))]);
    clearTimeout(timer);
  }

  // --- what the server says ------------------------------------------------------------------

  /** Nothing of a line is ever logged, not even of a broken one: the keys come in them. */
  take(line: string): void {
    let said: ToHost;
    try {
      said = JSON.parse(line) as ToHost;
    } catch {
      this.io.log(`a line of ${line.length} characters that isn't JSON`);
      return;
    }
    if ("session" in said && said.session !== undefined && !isSessionId(said.session)) {
      this.io.log(`a ${said.type} for something that is no session id`);
      return;
    }
    switch (said.type) {
      case "hello":
        this.hello(said.acked ?? {});
        break;
      case "file":
        this.takeFile(said);
        break;
      case "message":
        this.session(said.session).say(this.withFiles(said));
        break;
      case "import": {
        const [history] = this.withFiles(said).files ?? [];
        this.session(said.session).bring(said, history?.bytes);
        break;
      }
      case "handoff":
        this.session(said.session).handOff(said);
        break;
      case "refused":
        void this.sessions
          .get(said.session)
          ?.refused(said.id, said.why)
          .catch((err) => this.io.log(`${said.session}: ${String(err)}`));
        break;
      case "withdraw":
        this.withdraw(said.id, said.session);
        break;
      case "stop":
        this.session(said.session).stop(said.id);
        break;
      case "answer":
        void this.session(said.session).answer(said);
        break;
      case "delete":
        void this.session(said.session).remove(said.id);
        break;
      case "ack":
        this.sessions.get(said.session)?.ack(said.n);
        break;
      case "secrets":
        this.takeSecrets(said.req, said.items);
        break;
      default:
        break; // of a newer server
    }
  }

  private session(id: string): CloudSession {
    let session = this.sessions.get(id);
    if (!session) {
      session = new CloudSession(id, parseJournal(""), this.deps);
      this.sessions.set(id, session);
      // The server may have more of it than this computer, which was wiped.
      if (this.heard) session.hello(this.acked[id] ?? 0);
    }
    return session;
  }

  private takeFile({ session, message, id, size, offset, data }: Extract<ToHost, { type: "file" }>): void {
    const key = `${session}/${message}/${id}`;
    if (offset === 0) {
      this.files.delete(key);
      if (size >= 0 && size <= MAX_FILE_BYTES) this.files.set(key, { bytes: new Uint8Array(size), got: 0 });
    }
    const file = this.files.get(key);
    const piece = file && bytesOf(data);
    if (!file || !piece || offset !== file.got || offset + piece.length > file.bytes.length) {
      this.files.delete(key); // the message will say that it is missing
      return;
    }
    file.bytes.set(piece, offset);
    file.got += piece.length;
  }

  private withFiles<T extends UserMessage | ImportRequest>(message: T): T {
    const files = message.files?.map((f) => {
      const key = `${message.session}/${message.id}/${f.id}`;
      const file = this.files.get(key);
      this.files.delete(key);
      return { ...f, ...(file && file.got === file.bytes.length ? { bytes: file.bytes } : {}) };
    });
    return { ...message, files };
  }

  private hello(acked: Record<string, number>): void {
    // The ones that were on their way start again, or were taken back.
    this.files.clear();
    this.acked = acked;
    this.heard = true;
    const running = [...this.sessions.values()].filter((s) => s.running).map((s) => s.id);
    this.channel.restart({ type: "ready", protocol: PROTOCOL, running });
    for (const session of this.sessions.values()) session.hello(acked[session.id] ?? 0);
    for (const req of this.asked.keys()) this.channel.send([{ type: "secrets", req }]);
    this.toldBusy = -1;
    this.tellBusy(false);
  }

  private withdraw(id: string, session: string | undefined): void {
    const where = session ? [this.sessions.get(session)] : [...this.sessions.values()];
    const answers = where.map((s) => (s ? s.withdraw(id) : "withdrawn"));
    if (answers.every((a) => a === "withdrawn")) this.channel.send([{ type: "withdrawn", id }]);
  }

  // --- the account's keys ----------------------------------------------------------------------

  private async askSecrets(signal: AbortSignal): Promise<void> {
    const req = ++this.lastReq;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    try {
      const items = await new Promise<Record<string, string>>((resolve, reject) => {
        this.asked.set(req, { resolve, reject });
        stop = () => reject(signal.reason as Error);
        if (signal.aborted) return stop();
        signal.addEventListener("abort", stop, { once: true });
        timer = setTimeout(() => reject(new Error("Nyxs' server didn't send the account's keys.")), SECRETS_WAIT_MS);
        this.channel.send([{ type: "secrets", req }]);
      });
      const known = this.secrets.size;
      for (const value of Object.values(items)) this.secrets.add(value);
      if (this.secrets.size !== known) this.redactor = createRedactor(this.secrets);
      await this.io.keepSecrets(items);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      this.asked.delete(req);
    }
  }

  private takeSecrets(req: number, items: { key: string; value: string }[] | Record<string, string> | undefined): void {
    const pairs = Array.isArray(items) ? items.map((i) => [i?.key, i?.value]) : Object.entries(items ?? {});
    const named = pairs.filter((p): p is [string, string] => typeof p[0] === "string" && typeof p[1] === "string");
    this.asked.get(req)?.resolve(Object.fromEntries(named));
  }

  // --- sharing out the turns -------------------------------------------------------------------

  /** Starts what can start, the one that has waited longest first. */
  private share(): void {
    if (this.leaving) return;
    const ready = [...this.sessions.values()].filter((s) => s.canStart).sort((a, b) => a.waitingSince - b.waitingSince);
    let room = MAX_TURNS - [...this.sessions.values()].filter((s) => s.running).length;
    for (const session of ready) {
      if (room-- > 0) session.next();
      else void session.wait();
    }
    this.tellBusy(false);
  }

  /** The computer doesn't go to sleep while there are turns. `again`: it has to be said often. */
  private tellBusy(again: boolean): void {
    const turns = [...this.sessions.values()].filter((s) => s.busy).length;
    if (turns === this.toldBusy && !(again && turns)) return;
    this.toldBusy = turns;
    this.channel.send([{ type: "busy", turns }]);
  }
}
