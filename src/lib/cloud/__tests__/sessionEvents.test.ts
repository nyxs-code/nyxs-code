// The promise of cloud sessions: a turn recorded by the host and folded by the app is the chat the
// same turn leaves in a local session. The turn here is the app's own (`runAssistantTurn`); only the
// model is made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SetStateAction } from "react";
import type { ChatMessage } from "@/components/Message";
import type { Chat } from "@/lib/chatStore";
import type { Settings } from "@/lib/settings";
import type { ToolDetail } from "@/lib/toolDetail";
import type { InboxMessage, TurnInbox } from "@/lib/turnInbox";

type Stream = {
  onChunk: (d: string) => void;
  onReasoning: (id: string, d: string) => void;
  onTool: (id: string, d: ToolDetail) => void;
  onTodos: (t: unknown[]) => void;
  onPlan: (p: string) => void;
  onUsage: (n: number) => void;
  onContext: (n: number) => void;
  onCacheStats: (s: unknown) => void;
  onMessages: (m: unknown[], segment?: number) => void;
  onSubagentEdit: (e: { path: string; added: number; removed: number }) => void;
  onCompacted: (c: { summary: string; turns: number; beforeTokens?: number; afterTokens?: number }) => void;
  onRetrying: (r: { rateLimited: boolean; waitMs?: number } | null) => void;
  askUser: (q: unknown[]) => Promise<unknown>;
  inbox: TurnInbox;
  signal: AbortSignal;
};
const fake = vi.hoisted(() => ({ run: async (_o: unknown): Promise<void> => {} }));

vi.mock("@/lib/ai", () => ({ streamChat: async (o: unknown) => void (await fake.run(o)) }));
vi.mock("@/lib/notify", () => ({ notifyTurnDone: async () => {}, notifyTurnError: async () => {} }));
vi.mock("@/lib/telemetry", () => ({ reportUsage: async () => {} }));
vi.mock("@/lib/models", () => ({ getModel: (id: string) => ({ id, provider: "openai" }) }));
vi.mock("@/lib/systemPrompt", () => ({ clearSystemPromptCache: () => {} }));

import { runAssistantTurn, type TurnEnv } from "@/lib/assistantTurn";
import { toolEndMarker, toolStartMarker } from "@/lib/toolMarkers";
import {
  applyDelta,
  applyEvent,
  createRedactor,
  createSessionWriter,
  DELTA_MS,
  emptyView,
  MAX_EVENT_BYTES,
  STORE_MS,
  type HostSession,
  type Redactor,
  type SessionDelta,
  type SessionStatus,
  type SessionView,
  type StoredEvent,
} from "@/lib/cloud/sessionEvents";

/** As the server gives them: each event with its number, each delta with the event it goes after. */
type Out = { event: StoredEvent } | { delta: SessionDelta; after: number };
/** Through JSON, as everything arrives. */
const wire = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** A host: the chat a turn runs on, and what it tells. */
function host(start: Partial<Chat> = {}, redactor?: () => Redactor) {
  let chat: Chat = { id: "c1", title: "Fix the login", messages: [{ id: "u1", role: "user", content: "fix it", createdAt: 1 }], ...start };
  let extra: Omit<HostSession, "chat"> = { status: "queued" as SessionStatus, preview: "", question: null };
  const out: Out[] = [];
  let last = 0;
  const writer = createSessionWriter({
    event: (event, n) => out.push({ event: wire({ seq: (last = n), ...event }) }),
    delta: (delta) => out.push({ delta: wire(delta), after: last }),
    redactor,
  });
  const tell = () => writer.update({ chat, ...extra });
  const setChats = (action: SetStateAction<Chat[]>) => {
    chat = (typeof action === "function" ? action([chat]) : action)[0];
    tell();
  };
  const say = (patch: Partial<Omit<HostSession, "chat">>) => {
    extra = { ...extra, ...patch };
    tell();
  };
  const queued: InboxMessage[] = [];
  const env: TurnEnv = {
    settings: {} as Settings,
    permissionMode: () => "auto",
    effort: () => "high",
    setChats,
    patchMessage: (_c, id, fn) => setChats(([c]) => [{ ...c, messages: c.messages.map((m) => (m.id === id ? fn(m) : m)) }]),
    liveChat: () => chat,
    abortControllers: new Map(),
    turnsDone: new Map(),
    startStreaming: () => say({ status: "working" }),
    stopStreaming: () => {},
    patchTurnSide: (_c, side) => say({ side: side ?? undefined }),
    setCompacting: () => {},
    bumpRecent: () => {},
    gate: async () => true,
    askUser: async (_c, questions) => {
      say({ status: "needs_input", question: { id: "q1", questions } });
      await vi.advanceTimersByTimeAsync(200);
      const answers = [{ question: "Which?", answer: "The first" }] as never;
      say({ status: "working", question: null, answer: { answers, device: "Home" } });
      return answers;
    },
    clearPreapproval: () => {},
    cancelPrompts: () => {},
    fileHistory: () => () => {},
    queue: {
      inboxFor: () => ({ take: () => queued.splice(0), consumed: () => {}, onArrive: () => () => {}, onHurry: () => () => {} }),
      drainDelivering: () => [],
      pause: () => {},
    },
    queuedAsMessages: (items) => items.map((i): ChatMessage => ({ id: i.id, role: "user", content: (i as InboxMessage).text, createdAt: 5 })),
    showPreview: () => {},
    filesChanged: () => {},
    backgroundShell: () => {},
    turnEnded: (_c, outcome) => {
      say({ status: outcome === "done" ? "done" : outcome === "error" ? "failed" : "stopped", preview: "All done" });
    },
    reindexRag: () => {},
    openProviderSettings: () => {},
  };
  return {
    env,
    out,
    writer,
    say,
    setChats,
    queued,
    chat: () => chat,
    session: (): HostSession => ({ chat, ...extra }),
    events: () => out.flatMap((o) => ("event" in o ? [o.event] : [])),
    deltas: () => out.flatMap((o) => ("delta" in o ? [o.delta] : [])),
    async turn(run: (o: Stream) => Promise<void>) {
      fake.run = run as never;
      const done = runAssistantTurn({ chatId: "c1", modelId: "openai:gpt", history: [], thinking: true, workspace: null }, env);
      await vi.advanceTimersByTimeAsync(60_000);
      await done;
      await vi.advanceTimersByTimeAsync(1000);
    },
  };
}

/** The chat a local session would have, as the app shows it: all but the model's own copy. */
const local = (chat: Chat) => wire(chat.messages.map(({ responseMessages: _own, ...m }) => m));
const replay = (events: StoredEvent[], from: SessionView = emptyView()) => events.reduce(applyEvent, from);
const watch = (out: Out[], from: SessionView = emptyView()) => out.reduce((v, o) => ("event" in o ? applyEvent(v, o.event) : applyDelta(v, o.delta, o.after)), from);
const pause = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** A turn with everything a reply can have in it. */
async function fullTurn(o: Stream, h: ReturnType<typeof host>) {
  const diff = [
    { type: "context" as const, text: "a", ln: 1, newLn: 1 },
    { type: "del" as const, text: "b", ln: 2 },
    { type: "add" as const, text: "ç 🦝", ln: 2 },
  ];
  o.onRetrying({ rateLimited: true, waitMs: 1000 });
  await pause(100);
  o.onRetrying(null);
  o.onChunk("⟦REASONING⟧r1⟦/REASONING⟧");
  for (const word of "I should look at the login first".split(" ")) {
    o.onReasoning("r1", `${word} `);
    await pause(90);
  }
  for (const word of "Let me look at it. ".repeat(30).split(" ")) {
    o.onChunk(`${word} `);
    await pause(40);
  }
  o.onTodos([{ content: "Look", status: "in_progress" }, { content: "Fix", status: "pending" }]);
  o.onChunk(toolStartMarker("t1", "Bash", "npm test"));
  o.onTool("t1", { name: "Bash", detail: "npm test", startedAt: 10 });
  await pause(100);
  o.onTool("t1", { name: "Bash", detail: "npm test", startedAt: 10, progress: "12 of 40" });
  await pause(200);
  o.onTool("t1", { name: "Bash", detail: "npm test", startedAt: 10, endedAt: 400, output: "40 passed", outputTruncated: false });
  o.onChunk(toolEndMarker("t1"));
  o.onMessages([{ role: "assistant", content: "x" }, { role: "tool", content: [{ output: "the whole output" }] }]);
  // A file written while the model still sends it.
  o.onChunk(toolStartMarker("t2", "Edit", "src/login.ts"));
  for (let i = 1; i <= 5; i++) {
    o.onTool("t2", { name: "Edit", detail: "src/login.ts", streaming: true, streamLines: i * 10, streamBytes: i * 400, streamStart: 5 });
    await pause(80);
  }
  o.onTool("t2", { name: "Edit", detail: "src/login.ts", added: 1, removed: 1, diff, endedAt: 900 });
  o.onChunk(toolEndMarker("t2"));
  o.onSubagentEdit({ path: "/ws/a.ts", added: 3, removed: 1 });
  o.onPlan("1. Look\n2. Fix");
  o.onContext(12_000);
  await o.askUser([{ question: "Which?", header: "Pick", options: [], multiSelect: false }]);
  o.onTodos([{ content: "Look", status: "completed" }, { content: "Fix", status: "completed" }]);
  // The user wrote meanwhile: the reply goes on after their message.
  h.queued.push({ id: `m${Math.random()}`, text: "and the logout" });
  o.inbox.consumed(o.inbox.take());
  o.onChunk("Both are fixed 🎉");
  o.onUsage(321);
  await pause(4000);
  o.onCompacted({ summary: "what happened", turns: 1, beforeTokens: 12_000, afterTokens: 2000 });
  o.onCacheStats({ inputTokens: 10, outputTokens: 5, readTokens: 1, creationTokens: 0 });
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a recorded turn", () => {
  it("read again is the same chat as the local one", async () => {
    const h = host();
    await h.turn((o) => fullTurn(o, h));
    const view = replay(h.events());
    expect(view.messages).toEqual(local(h.chat()));
    // What it was recorded from really had it all.
    expect(view.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    const [, first, , last] = view.messages;
    expect(first).toMatchObject({ streaming: false, todos: [{ status: "completed" }, { status: "completed" }], subagentEdits: { "/ws/a.ts": { added: 3, removed: 1 } } });
    expect(first.reasoningData?.r1).toContain("look at the login");
    expect(first.reasoningTimes?.r1.end).toBeGreaterThan(first.reasoningTimes!.r1.start);
    expect(first.toolData?.t2.diff?.[2].text).toBe("ç 🦝");
    expect(first.toolData?.t1).not.toHaveProperty("progress");
    expect(last).toMatchObject({ content: "Both are fixed 🎉", streaming: false, tokens: 321, usage: { outputTokens: 5 } });
    expect(view).toMatchObject({ title: "Fix the login", status: "done", preview: "All done", plan: "1. Look\n2. Fix", question: null });
    for (const key of ["plan", "compactions", "contextTokens", "compactedUpTo", "usageTotals"] as const) expect(view[key]).toEqual(wire(h.chat()[key]));
    expect(JSON.stringify(h.out)).not.toContain("the whole output");
  });

  it("looks the same to who saw it written, word by word", async () => {
    const h = host();
    await h.turn((o) => fullTurn(o, h));
    expect(h.deltas().length).toBeGreaterThan(10);
    expect(watch(h.out)).toEqual(replay(h.events()));
  });

  it("is right from wherever the app comes in, and with deltas lost, late or twice", async () => {
    const h = host();
    await h.turn((o) => fullTurn(o, h));
    const end = replay(h.events());
    for (let from = 0; from < h.out.length; from++) {
      // What was stored before it came, and from there everything.
      const stored = replay(h.out.slice(0, from).flatMap((o) => ("event" in o ? [o.event] : [])));
      expect(watch(h.out.slice(from), stored)).toEqual(end);
    }
    let seed = 7;
    const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
    for (let round = 0; round < 200; round++) {
      const messy: Out[] = [];
      let late: Out | null = null;
      for (const one of h.out) {
        const r = random();
        if ("delta" in one && r < 0.3) continue;
        if ("delta" in one && r < 0.4) late = one;
        else messy.push(one);
        if ("delta" in one && r > 0.8) messy.push(one);
        if (late && random() < 0.3) {
          messy.push(late);
          late = null;
        }
      }
      expect(watch(messy)).toEqual(end);
    }
  });

  it("stopped or failed ends the same too", async () => {
    for (const how of ["stop", "fail"]) {
      const h = host();
      await h.turn(async (o) => {
        o.onChunk(`Working${toolStartMarker("t1", "Bash", "sleep")}`);
        o.onTool("t1", { name: "Bash", detail: "sleep", startedAt: 1 });
        await pause(100);
        if (how === "stop") h.env.abortControllers.get("c1")!.abort();
        throw new Error("the model went away");
      });
      const view = replay(h.events());
      expect(view.messages).toEqual(local(h.chat()));
      expect(view.status).toBe(how === "stop" ? "stopped" : "failed");
      expect(view.messages[1].content).toContain("⟦SEP⟧stop⟦/TOOLEND⟧");
    }
  });

  it("goes on in the same chat with the next turns", async () => {
    const h = host();
    for (let i = 0; i < 3; i++) {
      h.setChats(([c]) => [{ ...c, messages: [...c.messages, { id: `next${i}`, role: "user", content: `again ${i}`, createdAt: 2 }] }]);
      await h.turn((o) => fullTurn(o, h));
    }
    expect(replay(h.events()).messages).toEqual(local(h.chat()));
    // Nobody has to wait for an end to have almost all of it.
    expect(h.events().length).toBeLessThan(200);
  });
});

describe("what goes out and when", () => {
  it("text is a delta every 50 ms and an event every few seconds", async () => {
    const h = host();
    h.setChats(([c]) => [{ ...c, messages: [...c.messages, { id: "a1", role: "assistant", content: "", streaming: true }] }]);
    await pause(DELTA_MS);
    h.out.length = 0;
    for (let i = 0; i < 400; i++) {
      h.env.patchMessage("c1", "a1", (m) => ({ ...m, content: `${m.content}word ` }));
      await pause(20);
    }
    expect(h.deltas().length).toBeLessThanOrEqual(8000 / DELTA_MS + 1);
    expect(h.deltas().length).toBeGreaterThan(80);
    expect(h.events()).toHaveLength(2);
    expect(STORE_MS).toBeLessThan(5000);
  });

  it("a step (a tool that starts or ends, a question, a status) is an event at once", async () => {
    const h = host();
    h.setChats(([c]) => [{ ...c, messages: [...c.messages, { id: "a1", role: "assistant", content: "Hi", streaming: true }] }]);
    await pause(DELTA_MS);
    const step = async (change: () => void) => {
      h.out.length = 0;
      change();
      await pause(DELTA_MS);
      return h.out.map((o) => ("event" in o ? o.event.kind : "delta"));
    };
    const tool = (d: Partial<ToolDetail>) => () => h.env.patchMessage("c1", "a1", (m) => ({ ...m, toolData: { t: { ...(m.toolData?.t ?? { name: "Bash", detail: "x" }), ...d } } }));
    expect(await step(tool({ startedAt: 1 }))).toEqual(["patch"]);
    expect(await step(tool({ progress: "half" }))).toEqual(["delta"]);
    expect(await step(tool({ endedAt: 2, progress: undefined }))).toEqual(["patch"]);
    expect(await step(() => h.say({ status: "needs_input", question: { id: "q", questions: [] } }))).toEqual(["question", "status"]);
    expect(await step(() => h.say({ status: "working", question: null }))).toEqual(["question", "status"]);
    expect(await step(() => h.say({ side: { compacting: 5 } }))).toEqual(["delta"]);
    expect(await step(() => undefined)).toEqual([]);
  });

  it("nothing goes out after it is closed, and a flush says everything", async () => {
    const h = host();
    h.say({ preview: "one" });
    h.writer.flush();
    expect(replay(h.events()).preview).toBe("one");
    h.say({ preview: "two" });
    h.writer.close();
    await pause(10_000);
    expect(replay(h.events()).preview).toBe("one");
  });

  it("a host that takes the session up again only says what is new", () => {
    const h = host();
    h.writer.update(h.session());
    h.writer.flush();
    const out: StoredEvent[] = [];
    const again = createSessionWriter({ event: (e, n) => out.push(wire({ seq: n, ...e })), delta: () => {}, from: h.writer.stored() });
    again.update({ ...h.session(), status: "stopped" });
    again.flush();
    expect(out).toEqual([{ seq: h.writer.stored().seq + 1, kind: "status", data: { status: "stopped" } }]);
  });
});

describe("what doesn't fit in an event", () => {
  const huge = (n: number) => Array.from({ length: n }, (_, i) => `line ${i} ñ🦝`).join("\n");

  it("goes in several that together say it all", async () => {
    const h = host();
    const text = huge(150_000);
    h.setChats(([c]) => [{ ...c, messages: [...c.messages, { id: "a1", role: "assistant", content: text, reasoningData: { r: text } }] }]);
    h.env.patchMessage("c1", "u1", (m) => ({ ...m, content: text }));
    h.writer.flush();
    h.env.patchMessage("c1", "a1", (m) => ({ ...m, content: `${m.content}${text}` }));
    h.writer.flush();
    for (const e of h.events()) expect(new TextEncoder().encode(JSON.stringify(e)).length).toBeLessThanOrEqual(MAX_EVENT_BYTES);
    expect(h.events().length).toBeGreaterThan(5);
    expect(replay(h.events()).messages).toEqual(local(h.chat()));
  });

  it("a diff of a whole big file keeps its ends and its counts", () => {
    const h = host();
    const diff = Array.from({ length: 60_000 }, (_, i) => ({ type: "add" as const, text: `line ${i}`, ln: i + 1 }));
    h.setChats(([c]) => [{ ...c, messages: [...c.messages, { id: "a1", role: "assistant", content: "", toolData: { t: { name: "Write", detail: "big.sql", added: 60_000, removed: 0, diff } } }] }]);
    h.writer.flush();
    for (const e of h.events()) expect(JSON.stringify(e).length).toBeLessThanOrEqual(MAX_EVENT_BYTES);
    const tool = replay(h.events()).messages[1].toolData!.t;
    expect(tool.added).toBe(60_000);
    expect(tool.diff!.length).toBeLessThan(3000);
    expect([tool.diff![0].text, tool.diff!.at(-1)!.text]).toEqual(["line 0", "line 59999"]);
  });

  it("attachments go without their bytes, and a picture the server has says which", () => {
    const h = host();
    const dataUrl = `data:image/png;base64,${"A".repeat(200_000)}`;
    h.env.patchMessage("c1", "u1", (m) => ({
      ...m,
      images: [{ mediaType: "image/png", dataUrl, name: "a.png", fid: "f1" } as never, { mediaType: "image/png", dataUrl: "data:image/png;base64,AA" }],
      documents: [{ name: "log.txt", size: 9, mime: "text/plain", text: "its text", path: "/home/nyxs/log.txt" }],
    }));
    h.writer.flush();
    const [m] = replay(h.events()).messages;
    expect(m.images).toEqual([{ mediaType: "image/png", dataUrl: "", name: "a.png", fid: "f1" }, { mediaType: "image/png", dataUrl: "data:image/png;base64,AA" }]);
    expect(m.documents).toEqual([{ name: "log.txt", size: 9, mime: "text/plain", path: "/home/nyxs/log.txt" }]);
  });

  it("texts that only JavaScript takes are made fit for the server", async () => {
    const h = host();
    h.setChats(([c]) => [{ ...c, messages: [...c.messages, { id: "a1", role: "assistant", content: "", streaming: true, toolData: { t: { name: "Bash", detail: "x\u0000", output: "cut \ud83e" } } }] }]);
    // An emoji whose halves come in two chunks, as some providers send them.
    for (const half of ["Hello \ud83e", "\udd9d there", "\u0000"]) {
      h.env.patchMessage("c1", "a1", (m) => ({ ...m, content: m.content + half }));
      await pause(DELTA_MS);
      h.writer.flush();
    }
    const said = JSON.stringify(h.out);
    expect(said).not.toMatch(/\\u0000|\\ud[89a-f]/i);
    expect(replay(h.events()).messages[1].content).toBe("Hello 🦝 there\uFFFD");
  });
});

describe("secrets", () => {
  const SECRET = "sk-ant-api03-SUPER\"SECRET-1234567890";
  const redactor = () => createRedactor([SECRET, "abc"]);

  it("never go out, whole, escaped or in pieces", async () => {
    const one = redactor();
    const h = host({ plan: `use ${SECRET}` }, () => one);
    await h.turn(async (o) => {
      o.onChunk("The key is ");
      // A letter at a time, with an event in the middle of it.
      for (const [i, letter] of [...SECRET].entries()) {
        o.onChunk(letter);
        await pause(i === 12 ? STORE_MS + 100 : 60);
      }
      o.onChunk(" as you asked.");
      o.onReasoning("r", `so ${SECRET}`);
      o.onTool("t", { name: "Bash", detail: `curl -H ${SECRET}`, output: JSON.stringify({ key: SECRET }), endedAt: 1 });
      await pause(100);
      throw new Error(`401 for ${SECRET}`);
    });
    const said = JSON.stringify(h.out);
    for (let i = 6; i <= SECRET.length; i++) expect(said).not.toContain(JSON.stringify(SECRET.slice(0, i)).slice(1, -1) + (i === SECRET.length ? "" : '"'));
    expect(said).not.toContain("SUPER");
    const [, reply] = replay(h.events()).messages;
    expect(reply.content).toContain("The key is [redacted] as you asked.");
    expect(reply.toolData?.t.output).toBe('{"key":"[redacted]"}');
    expect(watch(h.out)).toEqual(replay(h.events()));
  });

  it("stay out of the tools that are done, also one that becomes a secret while the reply goes on", async () => {
    const LATER = "ghp_another-secret-0987654321";
    let one = redactor();
    const h = host({}, () => one);
    await h.turn(async (o) => {
      o.onTool("t", { name: "Bash", detail: `curl -H ${SECRET}`, output: `${SECRET} and ${LATER}`, endedAt: 1 });
      await pause(200);
      for (let i = 0; i < 5; i++) {
        o.onChunk(`word ${i} `);
        await pause(60);
      }
      one = createRedactor([SECRET, LATER]);
      const before = h.out.length;
      o.onChunk("and more");
      await pause(STORE_MS + 100);
      expect(JSON.stringify(h.out.slice(before))).not.toContain(LATER);
    });
    expect(JSON.stringify(h.out)).not.toContain("SUPER");
    expect(replay(h.events()).messages[1].toolData?.t).toMatchObject({ output: "[redacted] and [redacted]", detail: "curl -H [redacted]" });
    expect(watch(h.out)).toEqual(replay(h.events()));
  });

  it("a tool that goes on changing is told with each change", async () => {
    const h = host();
    await h.turn(async (o) => {
      o.onTool("t", { name: "Bash", detail: "npm test", output: "first", endedAt: 1 });
      o.onChunk("a ");
      await pause(200);
      o.onTool("t", { name: "Bash", detail: "npm test", output: "second", endedAt: 2 });
      o.onChunk("b");
      await pause(200);
      expect(watch(h.out).messages[1].toolData?.t.output).toBe("second");
    });
    expect(replay(h.events()).messages[1].toolData?.t.output).toBe("second");
  });

  it("what only looked like the start of one comes out when the text ends", async () => {
    const one = redactor();
    const h = host({}, () => one);
    await h.turn(async (o) => {
      o.onChunk("it starts with sk-ant");
      await pause(300);
    });
    expect(replay(h.events()).messages[1].content).toBe("it starts with sk-ant");
  });

  it("short values are left alone: they would blank out words", () => {
    expect(redactor().text("abc")).toBe("abc");
  });
});

describe("the app's side", () => {
  it("keeps the object of every message that didn't change", () => {
    const view = replay([
      { seq: 4, kind: "message", data: { message: { id: "a", role: "user", content: "1" } } },
      { seq: 5, kind: "message", data: { message: { id: "b", role: "assistant", content: "2" }, after: "a" } },
    ]);
    const next = applyEvent(view, { seq: 6, kind: "patch", data: { id: "b", text: { at: 1, add: "3" } } });
    expect(next.messages[0]).toBe(view.messages[0]);
    expect(next.messages[1].content).toBe("23");
    const later = applyEvent(next, { seq: 7, kind: "something new", data: {} });
    expect(later).toEqual({ ...next, seq: 7 });
    expect(applyEvent(next, { seq: 6, kind: "title", data: { title: "again" } })).toBe(next);
    expect(later.messages).toBe(next.messages);
    expect(applyDelta(next, { messages: [{ id: "gone", text: { at: 0, add: "x" } }] })).toBe(next);
  });

  it("a delta whose text goes after something that never came is left out", () => {
    const view = replay([{ seq: 1, kind: "message", data: { message: { id: "a", role: "assistant", content: "Hello" } } }]);
    expect(applyDelta(view, { messages: [{ id: "a", text: { at: 9, add: "!" } }] }).messages[0].content).toBe("Hello");
  });
});
