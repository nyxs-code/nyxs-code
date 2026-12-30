// The server of the sessions in the cloud, in memory, as docs/nube-spec.md says it behaves: for the
// tests of the app's side, with the cuts, the answers that get lost and the second device.
import type { CloudMachine, CloudQueued, CloudRepo, CloudSessionRow } from "../cloudSessionsApi";
import type { SessionDelta } from "../sessionEvents";

interface Ask {
  id: string;
  kind: "message" | "stop" | "answer" | "delete";
  data: Record<string, unknown>;
  device: string | null;
  at: string;
  state: "queued" | "taken" | "withdrawn";
}

interface Kept {
  row: CloudSessionRow;
  settings: unknown;
  events: { seq: number; at: string; kind: string; data: unknown }[];
  asks: Ask[];
  files: Map<string, { type: string; data: Uint8Array<ArrayBuffer> }>;
  userTitle: boolean;
  /** The conversation it was imported with. */
  history?: string;
  /** Handoffs that came to nothing. */
  over: Set<string>;
  returned?: Ask[];
}

interface Stream {
  session: string | null;
  device: string;
  send: (event: string, data: unknown, id?: number) => void;
  end: () => void;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const fail = (status: number, error: string, more: object = {}) => json(status, { error, ...more });

export class FakeCloud {
  sessions = new Map<string, Kept>();
  deleted = new Set<string>();
  machine: CloudMachine = { state: "asleep", detail: null, progress: null, waking: false };
  /** How many times something asked for the computer to be awake. */
  wakes = 0;
  /** Every request that arrived: `METHOD path`. */
  requests: string[] = [];
  /** What came with them. */
  bodies: { path: string; body: Record<string, unknown> }[] = [];
  /** There is no connection. */
  down = false;
  /** What every request gets: an account without the cloud, a proxy's page… */
  everything: (() => Response) | null = null;
  /** The next requests that match do their work and their answer never gets back. */
  loseAnswers: { match: RegExp; times: number } | null = null;
  /** Answers given instead of doing the work, once each. */
  refuse: { match: RegExp; answer: () => Response }[] = [];
  private streams = new Set<Stream>();
  private clock = Date.UTC(2026, 11, 17, 10);

  private now(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  fetch = async (url: string, init: { method?: string; body?: string | Uint8Array; signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<Response> => {
    const method = init.method ?? "GET";
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace("/api/cloud", "");
    if (this.down) throw new TypeError("no connection");
    this.requests.push(`${method} ${path}`);
    if (this.everything) return this.everything();
    const refusal = this.refuse.findIndex((r) => r.match.test(`${method} ${path}`));
    if (refusal >= 0) return this.refuse.splice(refusal, 1)[0].answer();
    const text = typeof init.body === "string" ? init.body : init.body ? new TextDecoder().decode(init.body) : "";
    if (path === "/sessions/import") return this.lost(method, path, this.import(text));
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (method === "POST") this.bodies.push({ path, body });
    const answer = this.route(method, path.split("/").slice(1), searchParams, body, init.signal);
    return this.lost(method, path, answer);
  };

  private lost(method: string, path: string, answer: Response): Response {
    if (this.loseAnswers?.match.test(`${method} ${path}`) && this.loseAnswers.times-- > 0) throw new TypeError("connection reset");
    return answer;
  }

  // --- from a PC and to a PC ----------------------------------------------------------------------

  private import(text: string): Response {
    const end = text.indexOf("\n");
    const head = JSON.parse(text.slice(0, end)) as Record<string, unknown>;
    const id = head.id as string;
    if (this.deleted.has(id)) return fail(410, "deleted");
    if (!this.sessions.has(id)) {
      const other = [...this.sessions.values()].find((k) => head.handoffFrom && k.row.handoffFrom === head.handoffFrom && !k.row.readOnly);
      if (other) return fail(409, "already_in_cloud", { session: other.row.id });
      this.make(head);
      const kept = this.sessions.get(id)!;
      kept.history = text.slice(end + 1);
      kept.row.handoffFrom = (head.handoffFrom as string) ?? null;
      this.wake();
      this.touch(kept);
    }
    return json(201, { session: this.rowOf(this.sessions.get(id)!), message: null });
  }

  private handoff(kept: Kept, method: string, which: string | undefined, body: Record<string, unknown>): Response {
    const { row } = kept;
    const id = (which && which !== "done" ? which : body.id) as string;
    const answer = () => json(200, { session: this.rowOf(kept), messages: (kept.returned ?? []).map((a) => ({ id: a.id, device: a.device, ...a.data })) });
    if (row.readOnly === "moved" && which === "done") return answer();
    if (kept.over.has(id)) return fail(409, "moved_on");
    if (row.readOnly) return fail(409, "read_only");
    if (method === "DELETE") {
      this.letGo(kept, id);
      return json(200, { ok: true, session: this.rowOf(kept) });
    }
    if (row.handoff && row.handoff.id !== id) return fail(409, "handing_off", { device: row.handoff.device });
    if (which === "done") {
      if (!row.handoff?.ready) return fail(409, row.handoff ? "not_ready" : "moved_on");
      Object.assign(row, { readOnly: "moved", movedTo: row.handoff.device, handoff: null });
      this.touch(kept);
      return answer();
    }
    if (!row.handoff) {
      row.handoff = { id, device: body.device as string, ready: false };
      kept.returned = kept.asks.filter((a) => a.kind === "message" && a.state === "queued");
      for (const a of kept.returned) a.state = "withdrawn";
      this.wake();
      this.tellQueue(kept);
      this.touch(kept);
    }
    return answer();
  }

  /** The session goes on there, with the messages it had waiting. */
  letGo(kept: Kept, id: string): void {
    kept.over.add(id);
    if (kept.row.handoff?.id !== id) return;
    kept.row.handoff = null;
    for (const a of kept.returned ?? []) a.state = "queued";
    kept.returned = undefined;
    this.tellQueue(kept);
    this.touch(kept);
  }

  /** The computer's word about a handoff. */
  handed(session: string, data: { branch?: string; sha?: string; left?: number; history?: string; error?: string; detail?: string; files?: string[]; total?: number; url?: string; repos?: { url: string; branch: string; sha: string }[] }): void {
    const kept = this.sessions.get(session)!;
    const { handoff } = kept.row;
    if (!handoff) return;
    if (data.history) {
      kept.files.set("conversation", { type: "application/json", data: new TextEncoder().encode(data.history) as Uint8Array<ArrayBuffer> });
      data = { ...data, history: "conversation" };
    }
    if (!data.error) kept.row.handoff = { ...handoff, ready: true };
    this.event(session, "handoff", { id: handoff.id, ...data });
    if (data.error) this.letGo(kept, handoff.id);
    else this.touch(kept);
  }

  private route(method: string, parts: string[], query: URLSearchParams, body: Record<string, unknown>, signal?: AbortSignal): Response {
    const [root, id, what, which] = parts;
    if (root !== "sessions") return fail(404, "not_found");
    if (id === "stream") return this.stream(null, 0, "", signal);
    if (!id) return method === "POST" ? this.create(body) : json(200, { sessions: this.rows() });
    const kept = this.sessions.get(id);
    if (!kept) return fail(404, "not_found");
    if (!what) {
      if (method === "DELETE") return this.remove(id);
      if (method === "PATCH") {
        if (typeof body.title === "string") Object.assign(kept, { userTitle: true }).row.title = body.title;
        if (typeof body.archived === "boolean") kept.row.archived = body.archived;
        this.touch(kept, false);
      }
      return json(200, { session: this.rowOf(kept), queue: this.queueOf(kept) });
    }
    if (what === "stream") return this.stream(id, Math.min(Number(query.get("after")) || 0, kept.events.length), query.get("device") ?? "?", signal);
    if (what === "files") {
      const file = kept.files.get(which);
      return file ? new Response(new Blob([file.data], { type: file.type }), { headers: { "Content-Type": file.type } }) : fail(404, "not_found");
    }
    if (what === "handoff") return this.handoff(kept, method, which, body);
    if (what === "repos") {
      const has = [kept.row.repo, ...(kept.row.repos ?? [])].some((r) => r?.url === body.url);
      if (!has) {
        kept.row.repos = [...(kept.row.repos ?? []), body as unknown as CloudRepo];
        this.touch(kept, false);
      }
      return json(200, { session: this.rowOf(kept) });
    }
    if (what === "messages" && method === "POST" && kept.row.handoff) return fail(409, "handing_off", { device: kept.row.handoff.device });
    if (what === "messages" && method === "POST" && kept.row.readOnly) return fail(409, "read_only");
    if (what === "messages" && method === "POST") return this.put(kept, body);
    if (what === "messages") return this.withdraw(kept, which);
    if (what === "stop") {
      if (["working", "queued", "needs_input"].includes(kept.row.status) || this.queueOf(kept).messages.length) {
        this.ask(kept, `stop:${kept.asks.length}`, "stop", {}, body);
        this.wake();
      }
      return json(200, { ok: true });
    }
    if (what === "answer") {
      const ask = `answer:${id}:${body.question}`;
      const given = kept.asks.find((a) => a.id === ask);
      if (given) return JSON.stringify(given.data.answers) === JSON.stringify(body.answers) && given.device === body.device ? json(200, { ok: true }) : fail(409, "already_answered");
      if (!kept.row.questions.includes(body.question as string)) return fail(409, "not_pending");
      this.ask(kept, ask, "answer", { question: body.question, answers: body.answers }, body);
      kept.row.questions = kept.row.questions.filter((q) => q !== body.question);
      this.wake();
      this.touch(kept);
      return json(200, { ok: true });
    }
    return fail(404, "not_found");
  }

  private create(body: Record<string, unknown>): Response {
    const id = body.id as string;
    if (this.deleted.has(id)) return fail(410, "deleted");
    if (!this.sessions.has(id)) this.make(body);
    const kept = this.sessions.get(id)!;
    const put = this.put(kept, body.message as Record<string, unknown>);
    if (!put.ok) return put;
    return json(201, { session: this.rowOf(kept), message: kept.asks.find((a) => a.id === (body.message as { id: string }).id)!.state });
  }

  private make(body: Record<string, unknown>): void {
    const id = body.id as string;
    const at = this.now();
    this.sessions.set(id, {
      row: {
        id,
        title: body.title as string,
        status: "queued",
        detail: null,
        preview: null,
        model: null,
        repo: (body.repo as CloudRepo) ?? null,
        repos: (body.repos as CloudRepo[]) ?? [],
        branch: body.repo ? `nyxs/${id}` : null,
        archived: false,
        questions: [],
        lastSeq: 0,
        rev: 1,
        createdAt: at,
        updatedAt: at,
      },
      settings: body.settings,
      events: [],
      asks: [],
      files: new Map(),
      userTitle: false,
      over: new Set(),
    });
  }

  private put(kept: Kept, body: Record<string, unknown>): Response {
    const known = kept.asks.find((a) => a.id === body.id);
    if (known) return json(201, { message: known.state });
    const files = (body.files as { id: string; name: string; type: string; data: string }[] | undefined) ?? [];
    for (const f of files) kept.files.set(f.id, { type: f.type, data: Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)) });
    const info = files.map((f) => ({ id: f.id, name: f.name, type: f.type, size: atob(f.data).length }));
    this.ask(kept, body.id as string, "message", { text: body.text, files: info, model: body.model, effort: body.effort, mode: body.mode }, body);
    if (body.model) kept.row.model = body.model as CloudSessionRow["model"];
    this.wake();
    this.tellQueue(kept);
    this.touch(kept);
    return json(201, { message: "queued" });
  }

  private ask(kept: Kept, id: string, kind: Ask["kind"], data: Record<string, unknown>, body: Record<string, unknown>): void {
    kept.asks.push({ id, kind, data, device: (body.device as string) ?? null, at: this.now(), state: "queued" });
  }

  private withdraw(kept: Kept, mid: string): Response {
    const ask = kept.asks.find((a) => a.id === mid && a.kind === "message");
    if (!ask) return fail(404, "not_found");
    if (ask.state === "taken") return fail(409, "already_taken");
    ask.state = "withdrawn";
    this.tellQueue(kept);
    this.touch(kept, false);
    return json(200, { ok: true });
  }

  private remove(id: string): Response {
    this.sessions.delete(id);
    this.deleted.add(id);
    for (const s of [...this.streams]) {
      if (s.session === id) s.end();
      else if (s.session === null) s.send("deleted", { id });
    }
    return json(200, { ok: true });
  }

  private wake(): void {
    this.wakes++;
    if (this.machine.state !== "awake") this.setMachine({ waking: true });
  }

  // --- the streams ----------------------------------------------------------------------------

  private stream(session: string | null, after: number, device: string, signal?: AbortSignal): Response {
    const encoder = new TextEncoder();
    let stream!: Stream;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let over = false;
        const end = () => {
          if (over) return;
          over = true;
          this.streams.delete(stream);
          if (session) this.tellPresence(session);
          try {
            controller.close();
          } catch {
            // Cancelled by its reader.
          }
        };
        const send = (event: string, data: unknown, id?: number) => {
          if (!over) controller.enqueue(encoder.encode(`${id ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        };
        stream = { session, device, send, end };
        this.streams.add(stream);
        signal?.addEventListener("abort", end, { once: true });
        if (session === null) {
          send("index", { sessions: this.rows() });
          send("machine", this.machine);
          return;
        }
        const kept = this.sessions.get(session)!;
        this.tellPresence(session);
        send("queue", this.queueOf(kept));
        send("machine", this.machine);
        for (const e of kept.events.slice(after)) send("event", e, e.seq);
        send("live", { seq: kept.events.length });
      },
      cancel: () => stream.end(),
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }

  /** Ends the open streams, as a deploy does. */
  cut(): void {
    for (const s of [...this.streams]) s.end();
  }

  devicesOn(session: string): string[] {
    return [...new Set([...this.streams].filter((s) => s.session === session).map((s) => s.device))].sort();
  }

  private tellPresence(session: string): void {
    const devices = this.devicesOn(session);
    for (const s of this.streams) if (s.session === session) s.send("presence", { devices });
  }

  private tellQueue(kept: Kept): void {
    const queue = this.queueOf(kept);
    for (const s of this.streams) if (s.session === kept.row.id) s.send("queue", queue);
  }

  private queueOf(kept: Kept): { messages: CloudQueued[] } {
    const waiting = kept.asks.filter((a) => a.kind === "message" && a.state === "queued");
    return { messages: waiting.map((a) => ({ id: a.id, device: a.device, text: a.data.text as string, files: a.data.files as CloudQueued["files"], at: a.at, withdrawing: false })) };
  }

  private rowOf(kept: Kept): CloudSessionRow {
    const { row } = kept;
    const idle = row.status !== "working" && row.status !== "needs_input";
    return { ...row, questions: [...row.questions], status: idle && this.queueOf(kept).messages.length ? "queued" : row.status, lastSeq: kept.events.length };
  }

  private rows(): CloudSessionRow[] {
    return [...this.sessions.values()].map((k) => this.rowOf(k));
  }

  private touch(kept: Kept, active = true): void {
    kept.row.rev++;
    if (active) kept.row.updatedAt = this.now();
    for (const s of this.streams) if (s.session === null) s.send("session", this.rowOf(kept));
  }

  // --- the computer ------------------------------------------------------------------------------

  setMachine(patch: Partial<CloudMachine>): void {
    this.machine = { ...this.machine, ...patch };
    for (const s of this.streams) s.send("machine", this.machine);
  }

  /** The messages of a session the computer hasn't taken. */
  waiting(session: string): string[] {
    return this.queueOf(this.sessions.get(session)!).messages.map((m) => m.id);
  }

  asked(session: string, kind: Ask["kind"]): Ask[] {
    return this.sessions.get(session)?.asks.filter((a) => a.kind === kind) ?? [];
  }

  event(session: string, kind: string, data: unknown): void {
    const kept = this.sessions.get(session);
    if (!kept) return;
    const event = { seq: kept.events.length + 1, at: this.now(), kind, data };
    kept.events.push(event);
    for (const s of this.streams) if (s.session === session) s.send("event", event, event.seq);
    const said = data as { status?: CloudSessionRow["status"]; detail?: string; title?: string; text?: string; id?: string; closed?: boolean };
    if (kind === "status") {
      kept.row.status = said.status!;
      kept.row.detail = said.detail ?? null;
      if (said.status !== "queued" && said.status !== "needs_input") kept.row.questions = [];
    } else if (kind === "title") {
      if (!kept.userTitle) kept.row.title = said.title!;
    } else if (kind === "preview") kept.row.preview = said.text!;
    else if (kind === "question") kept.row.questions = [...kept.row.questions.filter((q) => q !== said.id), ...(said.closed ? [] : [said.id!])];
    else return;
    this.touch(kept);
  }

  delta(session: string, data: SessionDelta): void {
    const after = this.sessions.get(session)!.events.length;
    for (const s of this.streams) if (s.session === session) s.send("delta", { after, data });
  }

  /** The computer takes a message: it shows in the conversation, and then leaves the queue. */
  take(session: string, id: string): void {
    const kept = this.sessions.get(session)!;
    const ask = kept.asks.find((a) => a.id === id)!;
    const files = ask.data.files as { id: string; name: string; type: string }[];
    const images = files.filter((f) => f.type.startsWith("image/")).map((f) => ({ mediaType: f.type, name: f.name, dataUrl: "", fid: f.id }));
    this.event(session, "message", {
      message: { id, role: "user", content: ask.data.text, createdAt: this.clock, ...(ask.device ? { device: ask.device } : {}), ...(images.length ? { images } : {}) },
    });
    ask.state = "taken";
    this.tellQueue(kept);
    this.touch(kept, false);
  }
}
