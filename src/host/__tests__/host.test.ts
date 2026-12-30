import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/components/Message";
import type { Chat } from "@/lib/chatStore";
import type { ToolDetail } from "@/lib/toolDetail";
import type { InboxMessage, TurnInbox } from "@/lib/turnInbox";

type Stream = {
  modelId: string;
  history: { role: string; content: string }[];
  planMode: boolean;
  effort: string;
  onChunk: (d: string) => void;
  onTool: (id: string, d: ToolDetail) => void;
  onContext: (tokens: number) => void;
  onMessages: (m: unknown[]) => void;
  askUser: (q: unknown[]) => Promise<{ question: string; answer: string }[] | null>;
  gate: (tool: string, input: unknown) => Promise<boolean>;
  inbox: TurnInbox;
  signal: AbortSignal;
  sessionKey: string;
};
const fake = vi.hoisted(() => ({ run: async (_o: unknown): Promise<void> => {} }));
vi.mock("@/lib/ai", () => ({ streamChat: async (o: unknown) => void (await fake.run(o)) }));
vi.mock("@/lib/notify", () => ({ notifyTurnDone: async () => {}, notifyTurnError: async () => {} }));
vi.mock("@/lib/telemetry", () => ({ reportUsage: async () => {} }));
vi.mock("@/lib/models", async (real) => ({ ...(await real<object>()), getModel: (id: string) => ({ id, provider: "openai" }) }));
vi.mock("@/lib/systemPrompt", () => ({ clearSystemPromptCache: () => {} }));

import { toolEndMarker, toolStartMarker } from "@/lib/toolMarkers";
import { MAX_TURNS, SECRETS_WAIT_MS } from "../host";
import { QUESTION_WAIT_MS, TURN_LIMIT_MS } from "../session";
import { emptyDisk, FakeServer, startHost, until, wire, type Disk, type Running, type Step } from "./world";

const model = (run: (o: Stream) => Promise<void>) => {
  fake.run = run as never;
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A model that ends when it is told to. */
const untilStopped = (o: Stream) =>
  new Promise<void>((_, reject) => {
    const stop = () => reject(new DOMException("Aborted", "AbortError"));
    if (o.signal.aborted) stop();
    else o.signal.addEventListener("abort", stop);
  });
const texts = (messages: ChatMessage[]) => messages.map((m) => m.content);
const quiet = (server: FakeServer, r: Running) => () => server.asks.length === 0 && [...r.host.sessions.values()].every((s) => !s.running);
const savedChat = (disk: Disk, id: string) => JSON.parse(disk.chats.get(id)!) as Chat;
/** What never leaves the computer. */
const shown = (chat: Chat) => wire(chat.messages.map(({ responseMessages: _own, ...m }) => m));

let disk: Disk;
let server: FakeServer;
let alive: Running[];
const start = (options?: Parameters<typeof startHost>[2]) => {
  const r = startHost(disk, server, options);
  alive.push(r);
  return r;
};

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  disk = emptyDisk();
  server = new FakeServer();
  alive = [];
  model(async (o) => o.onChunk("Done."));
});
afterEach(() => {
  for (const r of alive) r.die();
  vi.useRealTimers();
});

describe("what fills the context", () => {
  const read = (totalTokens: number) => ({ compactWindow: null, details: { categories: [{ id: "messages", name: "Messages", tokens: totalTokens, kind: "used" }], totalTokens, maxTokens: 1_000_000 } });

  it("is told in the middle of the first turn and again when each one ends, also to who comes later", async () => {
    const asked: [string, string][] = [];
    const context = vi.fn(async (chat: Chat, folder: string) => {
      asked.push([chat.id, folder]);
      return read(1000 * asked.length);
    });
    let middle: unknown;
    model(async (o) => {
      o.onContext(900);
      await pause(1000);
      o.onContext(950);
      await pause(1000);
      middle ??= server.view("s1").context;
      o.onChunk("Done.");
    });
    const r = start({ app: { context } });
    r.connect();
    server.say("s1", "m1", "one", { model: "openai:gpt" });
    await until(quiet(server, r), "the first");
    await vi.advanceTimersByTimeAsync(1000);
    expect(middle).toMatchObject({ model: "openai:gpt", tokens: 900, details: { totalTokens: 1000 } });
    expect(asked).toEqual([["s1", "/home/nyxs/wt/s1"], ["s1", "/home/nyxs/wt/s1"]]);
    expect(server.view("s1")).toMatchObject({ status: "done", context: { tokens: 950, details: { totalTokens: 2000, maxTokens: 1_000_000 } } });
    // With one to show, only when the turn ends.
    server.say("s1", "m2", "two");
    await until(quiet(server, r), "the second");
    await vi.advanceTimersByTimeAsync(1000);
    expect(context).toHaveBeenCalledTimes(3);
    expect(server.views.s1.context?.details.totalTokens).toBe(3000);
    // It isn't part of the conversation that is saved.
    expect(savedChat(disk, "s1")).not.toHaveProperty("context");
  });

  it("one that can't be read leaves the last one, and the turn as it was", async () => {
    const context = vi.fn().mockResolvedValueOnce(read(1000)).mockRejectedValueOnce(new Error("busy")).mockResolvedValue(null);
    const r = start({ app: { context } });
    r.connect();
    for (const id of ["m1", "m2", "m3"]) {
      server.say("s1", id, id);
      await until(quiet(server, r), id);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(context).toHaveBeenCalledTimes(3);
    expect(server.view("s1")).toMatchObject({ status: "done", context: { details: { totalTokens: 1000 } } });
  });

  it("the size to compact at is the one of the last message that brought one", async () => {
    const sizes: unknown[] = [];
    const settings = vi.fn(async (begin: { settings?: { nyxs?: unknown } | null }, id: string | null | undefined) => {
      sizes.push(begin.settings?.nyxs);
      return { settings: {} as never, modelId: id || "anthropic:claude" };
    });
    const r = start({ app: { settings } });
    r.connect();
    const made = { title: "T", settings: { nyxs: { outputStyle: "x", claudeCodeCompactWindow: 400_000 } } };
    for (const [id, compactWindow] of [["m1", undefined], ["m2", 300_000], ["m3", null]] as const) {
      server.say("s1", id, id, { start: made, compactWindow });
      await until(quiet(server, r), id);
    }
    expect(sizes).toEqual([400_000, 300_000, 300_000].map((claudeCodeCompactWindow) => ({ outputStyle: "x", claudeCodeCompactWindow })));
  });
});

describe("a message and its turn", () => {
  it("makes the session, runs its turn and leaves the same chat on both sides", async () => {
    const seen: Stream[] = [];
    model(async (o) => {
      seen.push(o);
      o.onChunk("All");
      await pause(500);
      o.onChunk(" ");
      await pause(500);
      o.onMessages([{ role: "assistant", content: "the model's own copy" }]);
      o.onChunk("done.");
    });
    const r = start();
    r.connect();
    server.say("s1", "m1", "Fix the login", { device: "Work", model: { id: "openai:gpt", provider: "openai", effort: "low" }, effort: "high" });
    await until(quiet(server, r), "the turn");
    const view = server.view("s1");
    expect(view.messages).toMatchObject([
      { id: "m1", role: "user", content: "Fix the login", device: "Work" },
      { role: "assistant", content: "All done.", streaming: false },
    ]);
    expect(view).toMatchObject({ title: "First words", status: "done", preview: "All done.", model: "openai:gpt", effort: "high", worktree: { branch: "nyxs/s1" } });
    expect(seen[0]).toMatchObject({ modelId: "openai:gpt", effort: "high", sessionKey: "s1", planMode: false });
    expect(shown(savedChat(disk, "s1"))).toEqual(view.messages);
    expect(savedChat(disk, "s1").messages[1].responseMessages).toHaveLength(1);
    expect(server.views.s1.messages).toEqual(view.messages);
    expect(server.taken).toEqual(["m1"]);
    expect(server.busy).toContain(1);
    expect(server.busy.at(-1)).toBe(0);
    expect(server.deltas).toBeGreaterThan(0);
  });

  it("the user's message is out before `taken`, and `taken` before the model answers", async () => {
    let atTaken: string[] = [];
    const hear = server.hear.bind(server);
    server.hear = (m) => {
      if (m.type === "taken") atTaken = texts(server.view("s1").messages);
      hear(m);
    };
    model((o) => untilStopped(o));
    const r = start();
    r.connect();
    server.say("s1", "m1", "hello");
    await until(() => server.taken.length > 0, "taken");
    expect(atTaken).toEqual(["hello"]);
    expect(server.view("s1").status).toBe("working");
  });

  it("the next message has the conversation before it, also after the chat left memory", async () => {
    const histories: string[][] = [];
    model(async (o) => {
      histories.push(o.history.map((h) => h.content));
      o.onChunk(`answer ${histories.length}`);
    });
    const r = start();
    r.connect();
    server.say("s1", "m1", "one");
    await until(quiet(server, r), "the first");
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    server.say("s1", "m2", "two");
    await until(quiet(server, r), "the second");
    expect(histories[1]).toEqual(["one", "answer 1", "two"]);
    expect(texts(server.view("s1").messages)).toEqual(["one", "answer 1", "two", "answer 2"]);
  });

  it("a message that comes while it works goes into the turn, and one taken back doesn't", async () => {
    const got: InboxMessage[] = [];
    model(async (o) => {
      o.onChunk("Looking");
      await pause(1000);
      const items = o.inbox.take();
      got.push(...items);
      if (items.length) o.inbox.consumed(items);
      o.onChunk("Got it");
    });
    const r = start();
    r.connect();
    server.say("s1", "m1", "fix it");
    await until(() => server.taken.length > 0, "the turn");
    server.say("s1", "m2", "and this");
    server.say("s1", "m3", "no, not this");
    server.withdraw("m3", "s1");
    await until(quiet(server, r), "the end");
    expect(got.map((g) => g.text)).toEqual(["and this"]);
    expect(server.withdrawn).toEqual(["m3"]);
    expect(texts(server.view("s1").messages)).toEqual(["fix it", "Looking", "and this", "Got it"]);
    // Asked again for one that is in already: the answer is that it is taken.
    server.withdraw("m2", "s1");
    await until(() => server.taken.filter((t) => t === "m2").length === 2, "the answer");
    expect(server.withdrawn).toEqual(["m3"]);
  });

  it("files come in pieces before their message, and again from the start after a cut", async () => {
    const got: [string, number[] | undefined][][] = [];
    const r = start({
      app: {
        prepare: async (m) => {
          got.push((m.files ?? []).map((f) => [f.id, f.bytes && [...f.bytes]]));
          return { message: { id: m.id, role: "user", content: m.text }, modelText: m.text };
        },
      },
    });
    r.connect();
    const piece = (id: string, offset: number, values: number[], size = 5) =>
      r.deliver({ type: "file", session: "s1", message: "m1", id, size, offset, data: btoa(String.fromCharCode(...values)) });
    const file = (id: string) => ({ id, name: id, type: "image/png" });
    piece("f1", 0, [1, 2, 3]);
    server.close();
    r.connect();
    piece("f1", 0, [1, 2, 3]);
    piece("f2", 0, [9], 1);
    piece("f1", 3, [4, 5]);
    piece("f3", 0, [1, 2]);
    piece("f3", 4, [5]); // one that never came
    piece("f4", 0, [], 0);
    await vi.advanceTimersByTimeAsync(10);
    server.say("s1", "m1", "look", { files: ["f1", "f2", "f3", "f4"].map(file) });
    await until(quiet(server, r), "the turn");
    expect(got).toEqual([[["f1", [1, 2, 3, 4, 5]], ["f2", [9]], ["f3", undefined], ["f4", []]]]);
  });

  it("stop ends the turn, and what waits goes on with the user's next message", async () => {
    let turns = 0;
    model(async (o) => {
      o.onChunk(`turn ${++turns}`);
      if (turns === 1) await untilStopped(o);
    });
    const r = start();
    r.connect();
    server.say("s1", "m1", "one");
    await until(() => server.taken.length > 0, "the turn");
    server.say("s1", "m2", "two");
    await vi.advanceTimersByTimeAsync(500);
    server.ask({ type: "stop", session: "s1", id: "x1" });
    await until(() => server.view("s1").status === "stopped", "stopped");
    expect(server.view("s1").messages[1].content).toContain("Interrumpido por el usuario");
    expect(turns).toBe(1);
    server.say("s1", "m3", "three");
    await until(quiet(server, r), "the rest");
    expect(server.view("s1").messages.filter((m) => m.role === "user").map((m) => m.content)).toEqual(["one", "two", "three"]);
  });

  it("stop doesn't wait for a clone that is on its way, and the next turn finds it done", async () => {
    const cloned: ((place: { workspace: string }) => void)[] = [];
    const r = start({ app: { place: () => new Promise((resolve) => cloned.push(resolve)) } });
    r.connect();
    const repo = { start: { title: "t", repo: { url: "https://example.com/big" } } };
    server.say("s1", "m1", "one", repo);
    await until(() => server.view("s1").detail === "cloning", "cloning");
    server.ask({ type: "stop", session: "s1", id: "x1" });
    await until(quiet(server, r), "stopped", 1000);
    expect(server.view("s1")).toMatchObject({ status: "stopped" });
    server.say("s1", "m2", "two", repo);
    await until(() => server.taken.includes("m2"), "the next one");
    expect(server.view("s1").status).toBe("working");
    expect(cloned).toHaveLength(1);
    cloned[0]({ workspace: "/ws" });
    await until(quiet(server, r), "its turn");
    expect(server.view("s1").status).toBe("done");
  });

  it("gets a repository added in the middle with the next message, never inside the turn that runs", async () => {
    const url = (name: string) => `https://github.com/acme/${name}`;
    const folders: string[][] = [];
    const texts: string[] = [];
    const tries: string[][] = [];
    let end = () => {};
    model(async (o) => {
      texts.push(JSON.stringify(o.history.at(-1)));
      o.onChunk("ok");
      if (texts.length === 1) await new Promise<void>((r) => (end = r));
    });
    const r = start({
      app: {
        folders: (_s, paths) => void folders.push(paths),
        placeMore: async (session, wanted) => {
          tries.push(wanted.map((w) => w.url));
          const good = wanted.filter((w) => !w.url.endsWith("gone"));
          return {
            repos: good.map((w) => ({ url: w.url, workspace: "/home/nyxs/projects/api", path: `/home/nyxs/wt/api/${session}`, branch: "nyxs/s1" })),
            failed: wanted.filter((w) => w.url.endsWith("gone")).map((w) => ({ url: w.url, why: "not found" })),
          };
        },
      },
    });
    r.connect();
    const at = (...repos: string[]) => ({ start: { title: "t", repo: { url: url("app") }, repos: repos.map((n) => ({ url: url(n) })) } });
    server.say("s1", "m1", "one", at());
    await until(() => texts.length === 1, "the turn");
    server.say("s1", "m2", "two", at("api", "gone"));
    await vi.advanceTimersByTimeAsync(500);
    expect(server.taken).not.toContain("m2");
    end();
    await until(quiet(server, r), "the next turn");
    expect(tries).toEqual([[url("api"), url("gone")]]);
    expect(folders).toEqual([[], ["/home/nyxs/wt/api/s1"]]);
    expect(texts[1]).toContain("/home/nyxs/wt/api/s1");
    expect(texts[1]).toContain("not found");
    expect(server.view("s1").repos).toMatchObject([{ url: url("api"), branch: "nyxs/s1" }]);
    // The one it couldn't have is tried again, and doesn't stop the turn. A computer that restarts
    // knows the ones it has.
    r.die();
    const again = start({ app: { folders: (_s, paths) => void folders.push(paths), placeMore: async (_s, wanted) => (tries.push(wanted.map((w) => w.url)), { repos: [], failed: wanted.map((w) => ({ url: w.url, why: "x" })) }) } });
    again.connect();
    server.say("s1", "m3", "three", at("api", "gone"));
    await until(quiet(server, again), "after the restart");
    expect(tries.at(-1)).toEqual([url("gone")]);
    expect(folders.at(-1)).toEqual(["/home/nyxs/wt/api/s1"]);
    expect(server.view("s1").status).toBe("done");
  });

  it("plan mode, from the session or for one message", async () => {
    const modes: boolean[] = [];
    model(async (o) => void modes.push(o.planMode));
    const r = start();
    r.connect();
    const planned = { start: { title: "t", settings: { permissionMode: "plan" } } };
    server.say("s1", "m1", "think", planned);
    await until(quiet(server, r), "one");
    server.say("s1", "m2", "go", { ...planned, mode: "auto" });
    await until(quiet(server, r), "two");
    expect(modes).toEqual([true, false]);
    expect(server.view("s1").permissionMode).toBe("auto");
  });

  it("a model that fails, a folder that can't be made and keys that don't come end in the chat", async () => {
    model(async () => {
      throw new Error("overloaded");
    });
    const r = start({
      app: {
        place: async (s) => {
          if (s === "s2") throw new Error("Couldn't clone the repository");
          return { workspace: "/ws" };
        },
      },
    });
    r.connect();
    server.say("s1", "m1", "x");
    server.say("s2", "m2", "x");
    await until(quiet(server, r), "both");
    expect(server.view("s1")).toMatchObject({ status: "failed", detail: expect.stringContaining("overloaded") });
    expect(server.view("s2")).toMatchObject({ status: "failed", detail: "Couldn't clone the repository" });
    expect(server.view("s2").messages[1].content).toBe("⚠️ Error: Couldn't clone the repository");
    server.answerSecrets = false;
    server.say("s1", "m3", "x");
    await until(() => server.view("s1").messages.length === 3, "taken");
    await vi.advanceTimersByTimeAsync(SECRETS_WAIT_MS + 1000);
    expect(server.view("s1").detail).toContain("the account's keys");
  });
});

describe("questions", () => {
  const ask = async (o: Stream) => {
    o.onChunk(`Which one?`);
    const tool = { name: "AskUserQuestion", detail: "Which?", startedAt: 1 };
    o.onTool("q", tool);
    const answers = await o.askUser([{ question: "Which?", header: "Pick", options: [{ label: "A" }] }]);
    if (o.signal.aborted) throw new DOMException("Aborted", "AbortError");
    o.onTool("q", { ...tool, endedAt: 2 });
    o.onChunk(` You said ${answers?.[0].answer}`);
  };

  it("waits for the first answer, whoever gives it", async () => {
    model(ask);
    const r = start();
    r.connect();
    server.say("s1", "m1", "go");
    await until(() => server.view("s1").question !== null, "the question");
    const { id } = server.view("s1").question!;
    expect(server.view("s1").status).toBe("needs_input");
    server.ask({ type: "answer", session: "s1", id: "a1", question: id, device: "Home", answers: [{ question: "Which?", answer: "A" }] });
    server.ask({ type: "answer", session: "s1", id: "a2", question: id, answers: [{ question: "Which?", answer: "B" }] });
    await until(quiet(server, r), "the end");
    expect(server.view("s1")).toMatchObject({ status: "done", question: null });
    expect(server.view("s1").messages[1].content).toContain("You said A");
    expect(server.taken).toEqual(["m1", "a1", "a2"]);
    expect(server.events.s1.find((e) => e.kind === "question" && "closed" in (e.data as object))?.data).toMatchObject({ answers: [{ answer: "A" }], device: "Home" });
    expect(server.view("s1").messages[1].toolData?.q).toEqual({ name: "AskUserQuestion", detail: "Which?", startedAt: 1, endedAt: 2, answeredFrom: "Home" });
  });

  it("with no answer the turn ends and stays asking; the answer starts another one", async () => {
    const histories: string[][] = [];
    model(async (o) => {
      histories.push(o.history.map((h) => h.content));
      if (histories.length === 1) await ask(o);
      else o.onChunk("Then A");
    });
    const r = start();
    r.connect();
    server.say("s1", "m1", "go");
    await until(() => server.view("s1").question !== null, "the question");
    await vi.advanceTimersByTimeAsync(QUESTION_WAIT_MS + 1000);
    const view = server.view("s1");
    expect(view.status).toBe("needs_input");
    expect(view.question).not.toBeNull();
    expect(view.messages[1].content).toBe("Which one?");
    expect(server.busy.at(-1)).toBe(0);
    server.ask({ type: "answer", session: "s1", id: "a1", question: view.question!.id, device: "Home", answers: [{ question: "Which?", answer: "A" }] });
    await until(quiet(server, r), "the next turn");
    expect(histories[1].at(-1)).toBe("Which?\nA");
    expect(server.view("s1").messages.at(-2)).toMatchObject({ role: "user", content: "Which?\nA", device: "Home" });
    expect(server.view("s1")).toMatchObject({ status: "done", question: null });
    expect(server.taken).toEqual(["m1", "a1"]);
  });

  it("a turn over its time is cut, and says so", async () => {
    model(async (o) => {
      o.onChunk("working");
      await untilStopped(o);
    });
    const r = start();
    r.connect();
    server.say("s1", "m1", "go");
    await until(() => server.taken.length > 0, "the turn");
    await vi.advanceTimersByTimeAsync(TURN_LIMIT_MS + 1000);
    const view = server.view("s1");
    expect(view).toMatchObject({ status: "failed", detail: "time_limit" });
    expect(view.messages[1]).toMatchObject({ content: "working", streaming: false, cutOff: { modelId: expect.any(String) } });
  });
});

describe("several sessions", () => {
  it("two turns at once; the others wait their turn, in order", async () => {
    const going = new Map<string, () => void>();
    const order: string[] = [];
    model(async (o) => {
      order.push(o.sessionKey);
      await new Promise<void>((r) => going.set(o.sessionKey, r));
    });
    const r = start();
    r.connect();
    for (const s of ["s1", "s2", "s3", "s4"]) {
      server.say(s, `m-${s}`, "go");
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(MAX_TURNS).toBe(2);
    expect(order).toEqual(["s1", "s2"]);
    expect(server.view("s3").status).toBe("queued");
    expect(server.taken).toEqual(["m-s1", "m-s2"]);
    expect(server.busy.at(-1)).toBe(2);
    // One that waits can be taken back.
    server.withdraw("m-s3", "s3");
    going.get("s1")!();
    await until(() => order.length === 3, "the next");
    expect(order[2]).toBe("s4");
    for (const go of going.values()) go();
    await until(quiet(server, r), "all");
  });

  it("each has its own folder, rules, queue and text", async () => {
    const asked: [string | null, string][] = [];
    model(async (o) => {
      for (let i = 0; i < 20; i++) {
        o.onChunk(`${o.sessionKey} `);
        await pause(20);
      }
      await o.gate("Bash", { command: o.sessionKey });
    });
    const r = start({
      app: {
        place: async (s) => ({ workspace: `/projects/${s}` }),
        gate: async (ws, _mode, _tool, input) => {
          asked.push([ws, (input as { command: string }).command]);
          return true;
        },
      },
    });
    r.connect();
    server.say("s1", "m1", "go");
    server.say("s2", "m2", "go");
    await until(quiet(server, r), "both");
    for (const s of ["s1", "s2"]) expect(server.view(s).messages[1].content).toBe(`${s} `.repeat(20));
    expect(asked.sort()).toEqual([["/projects/s1", "s1"], ["/projects/s2", "s2"]]);
    expect(savedChat(disk, "s2").workspace).toBe("/projects/s2");
  });

  it("a deleted one is gone, and nothing that comes later brings it back", async () => {
    model((o) => untilStopped(o));
    let r = start();
    r.connect();
    server.say("s1", "m1", "go");
    await until(() => server.taken.length > 0, "the turn");
    server.ask({ type: "delete", session: "s1", id: "d1" });
    await until(quiet(server, r), "deleted");
    expect(disk.chats.has("s1")).toBe(false);
    const { length } = server.events.s1;
    for (const again of [false, true]) {
      if (again) {
        r.die();
        r = start();
        r.connect();
      }
      server.say("s1", `late-${again}`, "hello?");
      await until(quiet(server, r), "the late one");
    }
    expect(disk.chats.has("s1")).toBe(false);
    expect(server.events.s1).toHaveLength(length);
    expect(disk.journals.get("s1")).not.toContain("hello?");
  });
});

describe("the channel", () => {
  it("cut while it works, it loses and repeats nothing", async () => {
    model(async (o) => {
      for (let i = 0; i < 40; i++) {
        o.onChunk(`w${i} `);
        if (i % 10 === 5) {
          o.onChunk(toolStartMarker(`t${i}`, "Bash", "ls"));
          o.onTool(`t${i}`, { name: "Bash", detail: "ls", startedAt: 1, endedAt: 2, output: "x" });
          o.onChunk(toolEndMarker(`t${i}`));
        }
        await pause(200);
      }
    });
    const r = start();
    r.connect();
    server.say("s1", "m1", "go");
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(700);
      server.close();
      await vi.advanceTimersByTimeAsync(600);
      r.connect();
    }
    await until(quiet(server, r), "the end");
    expect(server.ready).toHaveLength(7);
    expect(server.ready[3]).toEqual(["s1"]);
    expect([server.closes, server.gaps]).toEqual([[], []]);
    expect(server.events.s1.map((e) => e.n)).toEqual(server.events.s1.map((_, i) => i + 1));
    expect(server.view("s1").messages).toEqual(shown(savedChat(disk, "s1")));
  });

  it("with no channel at all the turn goes on, and is told when there is one", async () => {
    const r = start();
    r.connect();
    server.say("s1", "m1", "go");
    await until(quiet(server, r), "one");
    let go = () => {};
    model(async (o) => {
      await new Promise<void>((ok) => (go = ok));
      o.onChunk("Alone");
    });
    server.say("s1", "m2", "more");
    await until(() => server.taken.includes("m2"), "taken");
    server.close();
    go();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(savedChat(disk, "s1").messages.at(-1)!.content).toBe("Alone");
    r.connect();
    await until(() => server.view("s1").status === "done", "told");
    expect(server.view("s1").messages.at(-1)!.content).toBe("Alone");
  });

  it("keys asked for when the channel fell are asked for again", async () => {
    server.answerSecrets = false;
    const r = start();
    r.connect();
    server.say("s1", "m1", "go");
    await until(() => server.taken.length > 0, "taken");
    server.close();
    server.answerSecrets = true;
    r.connect();
    await until(quiet(server, r), "the turn");
    expect(server.view("s1").status).toBe("done");
  });

  it("a server with more than this computer (it was wiped): the numbers go on from there", async () => {
    let r = start();
    r.connect();
    server.say("s1", "m1", "before");
    await until(quiet(server, r), "one");
    const { n } = server.events.s1.at(-1)!;
    r.die();
    disk = emptyDisk();
    r = start();
    r.connect();
    server.say("s1", "m2", "after");
    await until(quiet(server, r), "two");
    expect([server.closes, server.gaps]).toEqual([[], []]);
    expect(server.events.s1.map((e) => e.n)).toEqual(server.events.s1.map((_, i) => i + 1));
    expect(server.last.s1).toBeGreaterThan(n);
    expect(texts(server.view("s1").messages)).toEqual(["before", "Done.", "after", "Done."]);
  });

  it("a server that lost what it had confirmed, or a journal that broke: it says there is a gap and goes on", async () => {
    let r = start();
    r.connect();
    server.say("s1", "m1", "one");
    await until(quiet(server, r), "one");
    await vi.advanceTimersByTimeAsync(1000);
    // Its database comes back from a copy from before.
    server.events.s1 = server.events.s1.slice(0, 2);
    server.last.s1 = 2;
    server.close();
    r.connect();
    server.say("s1", "m2", "two");
    await until(quiet(server, r), "two");
    expect(server.gaps).toHaveLength(1);
    expect(server.closes).toEqual([]);
    expect(server.view("s1").status).toBe("done");
    expect(texts(server.view("s1").messages)).toContain("two");

    server.ack = false;
    server.close();
    r.die();
    disk.journals.set("s1", disk.journals.get("s1")!.split("\n").map((l, i) => (i % 4 === 1 ? l.slice(0, 20) : l)).join("\n"));
    r = start();
    r.connect();
    server.ack = true;
    server.say("s1", "m3", "three");
    await until(quiet(server, r), "three");
    expect(server.closes).toEqual([]);
    expect(texts(server.view("s1").messages)).toContain("three");
  });

  it("lines that aren't messages, or name no session, are left out, and never logged", async () => {
    const r = start();
    r.connect();
    r.host.take("{not json SECRET");
    r.host.take(JSON.stringify({ type: "message", session: "../../etc", id: "x", text: "SECRET" }));
    r.host.take(JSON.stringify({ type: "something new", session: "s1" }));
    server.say("s1", "m1", "go");
    await until(quiet(server, r), "the turn");
    expect(r.logs).toHaveLength(2);
    expect(r.logs.join()).not.toContain("SECRET");
    expect([...disk.journals.keys()]).toEqual(["s1"]);
  });

  it("once everything is confirmed the journal is short again", async () => {
    model(async (o) => {
      for (let i = 0; i < 300; i++) {
        o.onChunk("text ");
        o.onTool(`t${i}`, { name: "Bash", detail: "x", endedAt: 1 });
        await pause(60);
      }
    });
    const r = start();
    r.connect();
    server.say("s1", "m1", "go");
    await until(quiet(server, r), "the turn");
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.events.s1.length).toBeGreaterThan(200);
    expect(disk.journals.get("s1")!.trim().split("\n")).toHaveLength(4);
  });
});

describe("the account's keys", () => {
  const SECRET = "sk-ant-SECRET-0001";

  it("are asked for at each turn, and are in nothing that is sent, saved or logged", async () => {
    const r = start({
      app: {
        remove: async () => {
          throw new Error(`fatal: https://x:${SECRET}@github.com`);
        },
      },
    });
    model(async (o) => {
      o.onChunk(`it is ${SECRET} ok`);
      o.onTool("t", { name: "Bash", detail: "env", output: `KEY=${SECRET}`, endedAt: 1 });
      o.onMessages([{ role: "tool", content: [{ output: `KEY=${SECRET}` }] }]);
      throw new Error(`401: ${SECRET}`);
    });
    r.connect();
    server.say("s1", "m1", "print the key");
    await until(quiet(server, r), "the turn");
    server.secrets = { OTHER: "another-SECRET-0002" };
    server.say("s1", "m2", `now this one another-SECRET-0002 and ${SECRET}`);
    await until(quiet(server, r), "the other turn");
    server.say("s2", "m3", "x");
    await until(quiet(server, r), "another session");
    server.ask({ type: "delete", session: "s2", id: "d1" });
    await until(() => r.logs.length > 0, "the failure");
    expect(r.kept.slice(0, 2)).toEqual([{ ANTHROPIC_API_KEY: SECRET }, { OTHER: "another-SECRET-0002" }]);
    const everything = JSON.stringify([server.events, server.views, [...disk.journals], [...disk.chats], r.logs]);
    expect(server.view("s1").messages[1].content).toContain("it is [redacted] ok");
    expect(everything).not.toContain("SECRET-0001");
    expect(savedChat(disk, "s1").messages[2].content).not.toContain("another-SECRET-0002");
  });
});

describe("going to sleep", () => {
  it("cuts the turn without blaming the user, saves and says it all", async () => {
    model(async (o) => {
      o.onChunk("Half of it");
      await untilStopped(o);
    });
    const r = start();
    r.connect();
    server.say("s1", "m1", "go");
    await until(() => server.taken.length > 0, "the turn");
    await vi.advanceTimersByTimeAsync(300);
    r.stop();
    await vi.advanceTimersByTimeAsync(1000);
    await r.running;
    const view = server.view("s1");
    expect(view).toMatchObject({ status: "stopped", detail: "computer_stopped" });
    expect(view.messages[1]).toMatchObject({ content: "Half of it", streaming: false, cutOff: { thinking: false } });
    expect(shown(savedChat(disk, "s1"))).toEqual(view.messages);
    // Awake again: nothing starts by itself, and the user's next message goes on.
    r.die();
    const again = start();
    again.connect();
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.view("s1").status).toBe("stopped");
    model(async (o) => o.onChunk("The other half"));
    server.say("s1", "m2", "go on");
    await until(quiet(server, again), "the rest");
    expect(texts(server.view("s1").messages)).toEqual(["go", "Half of it", "go on", "The other half"]);
  });

  it("leaves in time with a turn that doesn't let go", async () => {
    model(() => new Promise(() => {}));
    const r = start();
    r.connect();
    server.say("s1", "m1", "go");
    await until(() => server.taken.length > 0, "the turn");
    r.stop();
    let left = false;
    void r.running.then(() => (left = true));
    await vi.advanceTimersByTimeAsync(9000);
    expect(left).toBe(true);
  });
});

describe("killed at any step", () => {
  /** A turn with text, tools, a question and a message that arrives meanwhile. */
  const work = async (o: Stream) => {
    const turn = o.history.filter((h) => h.role === "user").length;
    o.onChunk(`Turn ${turn}. `);
    await pause(60);
    o.onChunk(toolStartMarker(`t${turn}`, "Bash", "make"));
    o.onTool(`t${turn}`, { name: "Bash", detail: "make", startedAt: 1 });
    await pause(3500);
    o.onTool(`t${turn}`, { name: "Bash", detail: "make", startedAt: 1, endedAt: 2, output: "ok" });
    o.onChunk(toolEndMarker(`t${turn}`));
    o.onMessages([{ role: "assistant", content: `own ${turn}` }]);
    const items = o.inbox.take();
    if (items.length) o.inbox.consumed(items);
    await pause(2000);
    o.onChunk("The end.");
  };

  /** Two messages, the second one while the first is worked on, and a third after. */
  const script = async (r: Running) => {
    server.say("s1", "m1", "first");
    for (let i = 0; i < 40 && !r.dead; i++) {
      if (i === 8) server.say("s1", "m2", "second");
      await vi.advanceTimersByTimeAsync(250);
    }
    if (!r.dead) server.say("s1", "m3", "third");
    await vi.advanceTimersByTimeAsync(10_000);
  };

  it("nothing is lost or done twice, and the next host goes on", async () => {
    model(work);
    const tried: string[] = [];
    for (let at = 0; ; at++) {
      disk = emptyDisk();
      server = new FakeServer();
      let count = 0;
      let where = "";
      let r: Running | null = null;
      const step: Step = (what, when) => {
        if (count++ !== at) return;
        where = `${when} ${what}`;
        r!.die();
      };
      r = start({ step });
      r.connect();
      await script(r);
      if (!where) break;
      tried.push(where);
      const seen = server.view("s1").messages;

      const next = start();
      next.connect();
      for (const id of ["m1", "m2", "m3"]) {
        if (!server.taken.includes(id) && !server.asks.some((a) => a.id === id)) server.say("s1", id, `${id} asked now`);
      }
      await until(quiet(server, next), `rest after dying ${where}`);
      await vi.advanceTimersByTimeAsync(6000);
      try {
        const { messages, status } = server.view("s1");
        expect([server.closes, server.gaps]).toEqual([[], []]);
        expect(server.events.s1.map((e) => e.n)).toEqual(server.events.s1.map((_, i) => i + 1));
        // Each message of the user once, in order.
        expect(messages.filter((m) => m.role === "user").map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
        // What was seen stays: a reply that was cut keeps what it said.
        for (const m of seen) {
          const now = messages.find((o) => o.id === m.id);
          if (m.content) expect(now?.content.startsWith(m.content.trimEnd())).toBe(true);
        }
        expect(messages.every((m) => !m.streaming)).toBe(true);
        expect(["done", "stopped"]).toContain(status);
        expect(shown(savedChat(disk, "s1"))).toEqual(messages);
        expect(server.views.s1.messages).toEqual(messages);
      } catch (err) {
        (err as Error).message = `dying ${where} (${at}): ${(err as Error).message}\n${next.logs.join("\n")}`;
        throw err;
      }
      r.die();
      next.die();
    }
    for (const s of ["before append", "after append", "before write", "after write", "after save", "before replace", "after replace"]) {
      expect(tried.some((t) => t.startsWith(s)), `${s} in ${tried.join("\n")}`).toBe(true);
    }
    expect(tried.length).toBeGreaterThan(40);
  }, 120_000);
});
