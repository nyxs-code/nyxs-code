// What changes computers: the images of a reply, a conversation that comes from a computer of the
// user's and one that goes to it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/components/Message";
import type { Chat } from "@/lib/chatStore";

type Stream = {
  history: { role: string; content: string; messages?: unknown[] }[];
  onChunk: (d: string) => void;
  onMessages: (m: unknown[]) => void;
  signal: AbortSignal;
};
const fake = vi.hoisted(() => ({ run: async (_o: unknown): Promise<void> => {} }));
vi.mock("@/lib/ai", () => ({ streamChat: async (o: unknown) => void (await fake.run(o)) }));
vi.mock("@/lib/notify", () => ({ notifyTurnDone: async () => {}, notifyTurnError: async () => {} }));
vi.mock("@/lib/telemetry", () => ({ reportUsage: async () => {} }));
vi.mock("@/lib/models", async (real) => ({ ...(await real<object>()), getModel: (id: string) => ({ id, provider: "openai" }) }));
vi.mock("@/lib/systemPrompt", () => ({ clearSystemPromptCache: () => {} }));

import { exportHistory, imageRefs, importHistory } from "@/lib/cloud/sessionHistory";
import type { CloudFile } from "@/lib/cloud/sessionEvents";
import { emptyDisk, FakeServer, startHost, until, type Disk, type Running, type Step } from "./world";

const model = (run: (o: Stream) => Promise<void>) => {
  fake.run = run as never;
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const untilStopped = (o: Stream) =>
  new Promise<void>((_, reject) => {
    const stop = () => reject(new DOMException("Aborted", "AbortError"));
    if (o.signal.aborted) stop();
    else o.signal.addEventListener("abort", stop);
  });
const b64 = (text: string) => Buffer.from(text).toString("base64");
const quiet = (server: FakeServer, r: Running) => () => server.asks.length === 0 && [...r.host.sessions.values()].every((s) => !s.busy);
const textOf = (file: Uint8Array | undefined) => Buffer.from(file ?? []).toString();
const fidOf = (file: CloudFile | undefined) => (file && "fid" in file ? file.fid : null);

let disk: Disk;
let server: FakeServer;
let alive: Running[];
const start = (options?: Parameters<typeof startHost>[2]) => {
  const r = startHost(disk, server, options);
  alive.push(r);
  return r;
};
/** Runs `script` once for each thing the host does outside, with the process dying there. */
async function dyingAtEachStep(script: (r: Running) => Promise<void>, check: (where: string, next: Running) => Promise<void>, options: Parameters<typeof startHost>[2] = {}): Promise<string[]> {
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
    r = start({ ...options, step });
    r.connect();
    await script(r);
    if (!where) return tried;
    tried.push(where);
    const next = start(options);
    next.connect();
    await until(quiet(server, next), `the rest after dying ${where}`);
    await vi.advanceTimersByTimeAsync(6000);
    try {
      expect([server.closes, server.gaps, server.early]).toEqual([[], [], []]);
      await check(where, next);
    } catch (err) {
      throw new Error(`dying ${where} (${at}): ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    next.die();
  }
}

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

describe("the images of a reply", () => {
  const folder = "/home/nyxs/wt/s1";

  it("are in the server before the event that names them; the ones that can't be say why", async () => {
    const shot = "x".repeat(700_000);
    disk.images.set(`${folder}/shot.png`, b64(shot));
    disk.images.set("/tmp/big.png", "too_large");
    model(async (o) => {
      o.onChunk("Before ![shot](shot.png) and ![web](https://a.dev/b.png) ");
      await pause(5000);
      o.onChunk("![big](/tmp/big.png) ![none](no.png) ![late](late.png)");
      await pause(1000);
      disk.images.set(`${folder}/late.png`, b64("late"));
    });
    const r = start();
    r.connect();
    server.say("s1", "m1", "Show me");
    await until(() => !!server.view("s1").messages[1]?.cloudFiles, "the first image");
    expect(server.view("s1").status).toBe("working");
    await until(quiet(server, r), "the turn");
    const files = server.view("s1").messages[1].cloudFiles!;
    expect(files).toMatchObject({
      "shot.png": { name: "shot.png", mime: "image/png", size: shot.length },
      "/tmp/big.png": { missing: "too_large" },
      "no.png": { missing: "gone" },
      "late.png": { name: "late.png" },
    });
    expect(Object.keys(files)).toHaveLength(4);
    expect(textOf(server.files[`s1/${fidOf(files["shot.png"])}`])).toBe(shot);
    expect(server.early).toEqual([]);
    // The copies go once the server has them.
    await vi.advanceTimersByTimeAsync(100);
    expect(disk.files.size).toBe(0);
  });

  it("without room in the account it says so, and the turn goes on", async () => {
    disk.images.set(`${folder}/shot.png`, b64("shot"));
    model(async (o) => {
      o.onChunk("![shot](shot.png)");
      await pause(3000);
      o.onChunk(" The end.");
    });
    server.refuses = "files_full";
    const r = start();
    r.connect();
    server.say("s1", "m1", "Show me");
    await until(quiet(server, r), "the turn");
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.view("s1")).toMatchObject({ status: "done", messages: [{}, { content: "![shot](shot.png) The end.", cloudFiles: { "shot.png": { missing: "no_room" } } }] });
  });

  it("with the channel cut in the middle of one, it goes again before its event", async () => {
    const shot = "y".repeat(1_500_000);
    disk.images.set(`${folder}/shot.png`, b64(shot));
    model(async (o) => o.onChunk("![shot](shot.png)"));
    const r = start();
    r.connect();
    const hear = server.hear.bind(server);
    let cuts = 0;
    server.hear = (m) => {
      hear(m);
      if (m.type === "file" && m.offset > 0 && cuts++ === 0) {
        server.close();
        r.connect();
      }
    };
    server.say("s1", "m1", "Show me");
    await until(quiet(server, r), "the turn");
    await vi.advanceTimersByTimeAsync(1000);
    expect(cuts).toBeGreaterThan(1);
    expect([server.early, server.closes, server.gaps]).toEqual([[], [], []]);
    const fid = fidOf(server.view("s1").messages[1].cloudFiles!["shot.png"]);
    expect(textOf(server.files[`s1/${fid}`])).toBe(shot);
  });

  it("dying at any step, no event names one that isn't there", async () => {
    model(async (o) => {
      disk.images.set(`${folder}/shot.png`, b64("shot"));
      o.onChunk("![shot](shot.png)");
      await pause(1500);
      o.onChunk(" The end.");
    });
    const tried = await dyingAtEachStep(
      async () => {
        server.say("s1", "m1", "Show me");
        await vi.advanceTimersByTimeAsync(15_000);
      },
      async () => {
        for (const m of server.view("s1").messages) {
          for (const f of Object.values(m.cloudFiles ?? {})) if ("fid" in f) expect(textOf(server.files[`s1/${f.fid}`])).toBe("shot");
          if (m.content.includes("shot.png")) expect(m.cloudFiles?.["shot.png"]).toBeDefined();
        }
        expect(disk.files.size).toBe(0);
      },
    );
    expect(tried.length).toBeGreaterThan(20);
    expect(tried).toEqual(expect.arrayContaining(["before keep image", "after keep image"]));
  }, 60_000);
});

/** A conversation as the app keeps it, with what only works in its computer. */
const local = (): Chat => ({
  id: "local-1",
  title: "The login",
  workspace: "C:\\dev\\app",
  worktree: { path: "C:\\wt\\login", branch: "nyxs/login" },
  model: "openai:gpt",
  effort: "high",
  permissionMode: "plan",
  parentId: "another",
  fileHistory: { snapshots: [] } as never,
  messages: [
    { id: "a1", role: "user", content: "Fix it", images: [{ mediaType: "image/png", name: "bug.png", dataUrl: `data:image/png;base64,${b64("bug")}` }] },
    {
      id: "a2",
      role: "assistant",
      content: "Fixed. ![before](C:/dev/app/before.png) ![after](after.png)",
      streaming: true,
      responseMessages: [{ role: "assistant", content: "Fixed, in full.", providerOptions: { claudeCode: { sessionId: "cc-1" }, openai: { itemId: "i1" } } }],
    },
  ] as ChatMessage[],
});
const images = { "C:/dev/app/before.png": { name: "before.png", mime: "image/png", data: b64("before") } };

describe("a conversation as text", () => {
  it("has all the context, and nothing that only works where it was", () => {
    const { chat, from, images: own } = importHistory(exportHistory(local(), images));
    expect(from).toBe("C:\\wt\\login");
    expect(own).toEqual(images);
    expect(chat).toMatchObject({ title: "The login", model: "openai:gpt", effort: "high", permissionMode: "plan" });
    expect(Object.keys(chat)).not.toEqual(expect.arrayContaining(["workspace"]));
    for (const key of ["id", "workspace", "worktree", "parentId", "fileHistory"]) expect(chat).not.toHaveProperty(key);
    expect(chat.messages[1]).not.toHaveProperty("streaming");
    expect(chat.messages[1].responseMessages).toEqual([{ role: "assistant", content: "Fixed, in full.", providerOptions: { openai: { itemId: "i1" } } }]);
    for (const bad of ["", "{}", "null", '{"v":2,"chat":{"messages":[]}}', '{"v":1,"chat":{"messages":[{"id":1}]}}']) expect(() => importHistory(bad)).toThrow();
  });

  it("finds the images a reply shows", () => {
    const m = { id: "x", role: "assistant", content: '![a](a.png) ![b](<b.png> "t") ![c](file:///c.png) ![](https://w.dev/w.png) ![](data:image/png;base64,AA) [l](l.png)', toolData: { t: { name: "VideoStill", detail: "", thumbnail: "/v.jpg" } } } as unknown as ChatMessage;
    expect(imageRefs(m)).toEqual(["a.png", "b.png", "file:///c.png", "/v.jpg"]);
    expect(imageRefs({ ...m, role: "user" })).toEqual([]);
  });
});

describe("a conversation that comes to the cloud", () => {
  it("is told from the first event, and the next turn has all of its context", async () => {
    const turns: Stream["history"][] = [];
    model(async (o) => {
      turns.push(o.history);
      o.onChunk(`Here ${turns.length}.`);
    });
    const r = start();
    r.connect();
    server.bring("s1", "import:s1", exportHistory(local(), images));
    await until(quiet(server, r), "the import");
    const view = server.view("s1");
    expect(server.events.s1[0].n).toBe(1);
    expect(server.taken).toEqual(["import:s1"]);
    expect(view).toMatchObject({ title: "Brought", status: "done", model: "openai:gpt", permissionMode: "plan", worktree: { branch: "nyxs/s1" } });
    expect(view.messages).toMatchObject([
      { id: "a1", content: "Fix it", images: [{ name: "bug.png", dataUrl: "" }] },
      { id: "a2", cloudFiles: { "C:/dev/app/before.png": { name: "before.png" }, "after.png": { missing: "gone" } } },
    ]);
    expect(JSON.stringify(view)).not.toContain("in full");
    const bug = (view.messages[0].images![0] as { fid?: string }).fid;
    expect(textOf(server.files[`s1/${bug}`])).toBe("bug");
    expect(textOf(server.files[`s1/${fidOf(view.messages[1].cloudFiles!["C:/dev/app/before.png"])}`])).toBe("before");
    expect(server.early).toEqual([]);
    expect((JSON.parse(disk.chats.get("s1")!) as Chat).messages[1].responseMessages).toHaveLength(1);

    server.say("s1", "m1", "Go on");
    await until(quiet(server, r), "the first turn");
    server.say("s1", "m2", "And now");
    await until(quiet(server, r), "the second turn");
    expect(turns[0][1].messages).toEqual([{ role: "assistant", content: "Fixed, in full.", providerOptions: { openai: { itemId: "i1" } } }]);
    // Once, and only for the model.
    expect(turns[0][2].content).toContain("the project was in C:\\wt\\login");
    expect(turns[0][2].content).toContain("/home/nyxs/wt/s1");
    expect(turns[1].at(-1)!.content).toBe("And now");
    expect(server.view("s1").messages[2].content).toBe("Go on");
    expect(disk.files.size).toBe(0);
  });

  it("a message that comes with it waits for it", async () => {
    const turns: string[][] = [];
    model(async (o) => void turns.push(o.history.map((h) => h.role)));
    const r = start();
    r.connect();
    server.bring("s1", "import:s1", exportHistory(local()));
    server.say("s1", "m1", "Go on");
    await until(quiet(server, r), "both");
    expect(server.view("s1").messages.map((m) => m.id).slice(0, 3)).toEqual(["a1", "a2", "m1"]);
    expect(turns).toEqual([["user", "assistant", "user"]]);
  });

  it("one that can't be read says so, and isn't asked for again", async () => {
    const r = start();
    r.connect();
    server.bring("s1", "import:s1", '{"v":9}');
    await until(quiet(server, r), "the import");
    expect(server.view("s1")).toMatchObject({ status: "failed", detail: "import_failed", messages: [] });
  });

  it("with a disk that fails it isn't taken, and arrives with the next channel", async () => {
    const r = start();
    const { keepFile } = r.io;
    r.host.io.keepFile = async () => {
      throw new Error("no space left");
    };
    r.connect();
    server.bring("s1", "import:s1", exportHistory(local(), images));
    await vi.advanceTimersByTimeAsync(5000);
    expect([server.taken, server.events.s1]).toEqual([[], undefined]);
    r.host.io.keepFile = keepFile;
    server.close();
    r.connect();
    await until(quiet(server, r), "the import");
    expect(server.view("s1").messages).toHaveLength(2);
  });

  it("dying at any step, it arrives whole and once", async () => {
    const tried = await dyingAtEachStep(
      async () => {
        server.bring("s1", "import:s1", exportHistory(local(), images));
        await vi.advanceTimersByTimeAsync(8000);
      },
      async (_where, next) => {
        server.say("s1", "m1", "Go on");
        await until(quiet(server, next), "the turn after");
        const { messages, status } = server.view("s1");
        expect(messages.map((m) => m.id).slice(0, 3)).toEqual(["a1", "a2", "m1"]);
        expect(status).toBe("done");
        expect(server.taken.filter((t) => t === "import:s1").length).toBeGreaterThan(0);
        const saved = JSON.parse(disk.chats.get("s1")!) as Chat;
        expect(saved.messages[1].responseMessages).toHaveLength(1);
        for (const m of messages) for (const f of Object.values(m.cloudFiles ?? {})) if ("fid" in f) expect(textOf(server.files[`s1/${f.fid}`])).toBe("before");
        await vi.advanceTimersByTimeAsync(6000);
        expect(disk.files.size).toBe(0);
      },
    );
    expect(tried.length).toBeGreaterThan(15);
    expect(tried).toEqual(expect.arrayContaining(["after keep import", "after append import"]));
  }, 60_000);
});

describe("a session that goes to a computer of the user's", () => {
  const repo = { repo: { url: "https://github.com/acme/app", branch: "main" }, branch: "nyxs/s1" };
  const say = (id: string, text: string) => server.say("s1", id, text, { start: { title: "First words", settings: {}, ...repo } });
  const take = (id: string) => server.ask({ type: "handoff", session: "s1", id, device: "Home" });

  it("stops what runs, sends the work and gives back what wasn't taken", async () => {
    const pushes: unknown[] = [];
    const ended: string[] = [];
    model(async (o) => {
      o.onMessages([{ role: "assistant", content: "in full" }]);
      o.onChunk("Half");
      await untilStopped(o);
    });
    const r = start({
      app: {
        quiet: async (_chat, session) => void ended.push(session),
        handOff: async (...args) => {
          pushes.push(args);
          return { branch: args[1], sha: "b".repeat(40), left: 2 };
        },
      },
    });
    r.connect();
    say("m1", "Work");
    await until(() => server.view("s1").messages.length === 2, "the turn");
    say("m2", "And this");
    take("h1");
    await until(() => server.taken.includes("h1"), "the handoff");
    expect(server.withdrawn).toEqual(["m2"]);
    expect(pushes).toEqual([[{ workspace: "/home/nyxs/projects/app", worktree: { path: "/home/nyxs/wt/s1", branch: "nyxs/s1" } }, "nyxs/s1", "WIP: First words", false]]);
    expect(ended).toEqual(["s1"]);
    const view = server.view("s1");
    expect(view.status).toBe("stopped");
    expect(view.handoff).toMatchObject({ id: "h1", branch: "nyxs/s1", sha: "b".repeat(40), left: 2 });
    expect(server.events.s1.at(-1)!.kind).toBe("handoff");
    // The whole conversation goes too, with what the events don't say.
    const { history } = view.handoff as { history: string };
    const { chat, from } = importHistory(textOf(server.files[`s1/${history}`]));
    expect(from).toBe("/home/nyxs/wt/s1");
    expect(chat.messages.map((m) => m.id)).toEqual(view.messages.map((m) => m.id));
    expect(server.early).toEqual([]);
    // Nothing starts by itself any more.
    const session = r.host.sessions.get("s1")!;
    const events = server.events.s1.length;
    await session.wake(async () => {
      throw new Error("it started");
    });
    expect(session.join("cc")).toBe(false);
    expect(server.events.s1).toHaveLength(events);

    // It didn't go through there: the same message comes again, and the session goes on.
    model(async (o) => o.onChunk("Here."));
    say("m2", "And this");
    await until(quiet(server, r), "the turn after");
    expect(server.taken).toContain("m2");
    expect(server.view("s1")).toMatchObject({ status: "done", preview: "Here." });
  });

  it("sends the work of each of its repositories, or says which one couldn't go", async () => {
    let denied = true;
    const r = start({
      app: {
        handOff: async (place, branch) =>
          denied && place.workspace.endsWith("api") ? { error: "denied", detail: "403" } : { branch, sha: (place.workspace.endsWith("api") ? "d" : "c").repeat(40), left: 1 },
      },
    });
    r.connect();
    const api = "https://github.com/acme/api";
    server.say("s1", "m1", "Work", { start: { title: "First words", settings: {}, ...repo, repos: [{ url: api }] } });
    await until(quiet(server, r), "the turn");
    take("h1");
    await until(quiet(server, r), "the first try");
    expect(server.view("s1").handoff).toEqual({ id: "h1", error: "denied", detail: "403", url: api });
    denied = false;
    take("h2");
    await until(quiet(server, r), "the second");
    expect(server.view("s1").handoff).toMatchObject({ sha: "c".repeat(40), left: 2, repos: [{ url: api, branch: "nyxs/s1", sha: "d".repeat(40) }] });
  });

  it("a push that can't be says why and leaves the session as it was", async () => {
    let says: "rejected" | "denied" | "offline" | null = "rejected";
    const r = start({ app: { handOff: async (_f, branch) => (says ? { error: says, detail: "because" } : { branch, sha: "c".repeat(40), left: 0 }) } });
    r.connect();
    say("m1", "Work");
    await until(quiet(server, r), "the turn");
    for (const why of ["rejected", "denied", "offline"] as const) {
      says = why;
      take(`h-${why}`);
      await until(quiet(server, r), why);
      expect(server.view("s1").handoff).toEqual({ id: `h-${why}`, error: why, detail: "because" });
    }
    say("m2", "Go on");
    await until(quiet(server, r), "the next turn");
    expect(server.view("s1").status).toBe("done");
    says = null;
    take("h2");
    await until(quiet(server, r), "the good one");
    expect(server.view("s1").handoff).toMatchObject({ id: "h2", sha: "c".repeat(40) });
  });

  it("with keys in its commits it asks, and goes when the user allows it", async () => {
    const r = start({
      app: {
        handOff: async (_f, branch, _m, allowed) =>
          allowed ? { branch, sha: "e".repeat(40), left: 0 } : { error: "secrets_committed", files: ["config/prod.pem"], total: 1 },
      },
    });
    r.connect();
    say("m1", "Work");
    await until(quiet(server, r), "the turn");
    take("h1");
    await until(quiet(server, r), "the question");
    expect(server.view("s1").handoff).toEqual({ id: "h1", error: "secrets_committed", files: ["config/prod.pem"], total: 1 });
    server.ask({ type: "handoff", session: "s1", id: "h2", device: "Home", allowSecrets: true });
    await until(quiet(server, r), "the handoff");
    expect(server.view("s1").handoff).toMatchObject({ id: "h2", sha: "e".repeat(40) });
  });

  it("without the account's keys it fails and says it", async () => {
    const r = start();
    r.connect();
    say("m1", "Work");
    await until(quiet(server, r), "the turn");
    server.answerSecrets = false;
    take("h1");
    await until(quiet(server, r), "the handoff", 200_000);
    expect(server.view("s1").handoff).toMatchObject({ id: "h1", error: "failed" });
  });

  it("without a repository only the conversation goes", async () => {
    const handOff = vi.fn();
    const r = start({ app: { handOff } });
    r.connect();
    server.say("s1", "m1", "Hello");
    await until(quiet(server, r), "the turn");
    take("h1");
    await until(quiet(server, r), "the handoff");
    expect(handOff).not.toHaveBeenCalled();
    expect(Object.keys(server.view("s1").handoff!).sort()).toEqual(["history", "id"]);
  });

  it("from a folder of the cloud computer with a remote, its branch goes too", async () => {
    const r = start({ app: { place: async () => ({ workspace: "/home/nyxs/app", worktree: { path: "/wt", branch: "nyxs/s1", remote: "https://github.com/acme/app" } }) } });
    r.connect();
    server.say("s1", "m1", "Hello");
    await until(quiet(server, r), "the turn");
    take("h1");
    await until(quiet(server, r), "the handoff");
    expect(server.view("s1").handoff).toMatchObject({ branch: "nyxs/s1", sha: "a".repeat(40) });
  });

  it("asked again by a new channel while it goes on, it is done once", async () => {
    let pushes = 0;
    const r = start({
      app: {
        handOff: async (_f, branch) => {
          pushes++;
          await pause(60_000);
          return { branch, sha: "d".repeat(40), left: 0 };
        },
      },
    });
    r.connect();
    say("m1", "Work");
    await until(quiet(server, r), "the turn");
    take("h1");
    await vi.advanceTimersByTimeAsync(5000);
    server.close();
    r.connect();
    await until(quiet(server, r), "the handoff");
    expect(pushes).toBe(1);
    expect(server.events.s1.filter((e) => e.kind === "handoff")).toHaveLength(1);
  });

  it("a computer that goes to sleep in the middle doesn't say it failed", async () => {
    const r = start();
    r.connect();
    say("m1", "Work");
    await until(quiet(server, r), "the turn");
    server.answerSecrets = false;
    take("h1");
    await vi.advanceTimersByTimeAsync(1000);
    r.stop();
    await until(() => server.busy.at(-1) === 0, "it left");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.view("s1").handoff).toBeUndefined();
    r.die();
    server.answerSecrets = true;
    const next = start();
    next.connect();
    await until(quiet(server, next), "the handoff");
    expect(server.view("s1").handoff).toMatchObject({ id: "h1", branch: "nyxs/s1" });
  });

  it("dying at any step, the work is sent and it is told once", async () => {
    const tried = await dyingAtEachStep(
      async () => {
        say("m1", "Work");
        await vi.advanceTimersByTimeAsync(3000);
        take("h1");
        await vi.advanceTimersByTimeAsync(8000);
      },
      async (_where, next) => {
        const told = server.events.s1.filter((e) => e.kind === "handoff");
        expect(told).toHaveLength(1);
        expect(told[0].data).toMatchObject({ id: "h1", branch: "nyxs/s1", sha: "a".repeat(40) });
        const { history } = told[0].data as { history: string };
        expect(importHistory(textOf(server.files[`s1/${history}`])).chat.messages.some((m) => m.id === "m1") || server.withdrawn.includes("m1")).toBe(true);
        expect(server.taken).toContain("h1");
        say("m2", "Go on");
        await until(quiet(server, next), "the turn after");
        expect(server.view("s1").messages.some((m) => m.id === "m2")).toBe(true);
      },
    );
    expect(tried.length).toBeGreaterThan(20);
    expect(tried).toEqual(expect.arrayContaining(["before push", "after push"]));
  }, 60_000);
});
