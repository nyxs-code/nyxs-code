import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/components/Message";
import type { CloudCopies } from "@/lib/cloud/cloudCopies";
import type { UnmadeMessage } from "@/lib/cloud/cloudSessions";
import { FakeCloud } from "./fakeCloud";

const net = vi.hoisted(() => ({ cloud: null as unknown as FakeCloud, token: "tok" as string | null }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (url: string, init: RequestInit) => net.cloud.fetch(url, init as never) }));
vi.mock("@/lib/auth", () => ({ AUTH_BASE: "https://api.test", getToken: async () => net.token, checkSession: async () => {} }));

const { CloudSessions, isRefusal } = await import("@/lib/cloud/cloudSessions");
const { cloudSessionsApi } = await import("@/lib/cloud/cloudSessionsApi");
const { CloudError } = await import("@/lib/cloud/cloudApi");

/** A PC's disk. */
class Disk implements CloudCopies {
  files = new Map<string, string>();
  unreadable = new Set<string>();
  list = async () => [...this.files.keys()];
  read = async (name: string) => {
    if (this.unreadable.has(name)) throw new Error("locked");
    return this.files.get(name) ?? "";
  };
  write = async (name: string, text: string) => void this.files.set(name, text);
  remove = async (name: string) => void this.files.delete(name);
}

const TIMES = { retryMin: 4, retryMax: 10, grace: 60, denied: 100_000, insist: 2000, answer: 2000 };
const stops: (() => void)[] = [];

function pc(device: string, disk = new Disk(), times = {}, unmade?: (m: UnmadeMessage[]) => void) {
  let access: "unknown" | "yes" | "no" = "unknown";
  const store = new CloudSessions({
    api: cloudSessionsApi,
    copies: disk,
    device: () => device,
    known: { read: () => access, write: (a) => void (access = a) },
    times: { ...TIMES, ...times },
    unmade,
  });
  const stop = store.start();
  stops.push(stop);
  return { store, disk, stop };
}
type Pc = ReturnType<typeof pc>;

const START = { id: "s1", title: "Arreglar el login", settings: {} };
const message = (id: string, text = id) => ({ id, text });
const texts = (p: Pc, id = "s1") => p.store.getSession(id)?.view.messages.map((m) => m.content);
const waiting = (p: Pc, id = "s1") => p.store.getSession(id)?.waiting.map((w) => w.id);
const until = (check: () => void) => vi.waitFor(check, { timeout: 4000, interval: 3 });

/** The computer takes the message and starts its reply. */
function work(id: string, reply: string, said = "") {
  net.cloud.take("s1", id);
  net.cloud.event("s1", "status", { status: "working" });
  net.cloud.event("s1", "message", { message: { id: reply, role: "assistant", content: said, streaming: true } satisfies ChatMessage });
}
function finish(reply: string, content: string) {
  net.cloud.event("s1", "patch", { id: reply, text: { at: 0, add: content }, unset: ["streaming"] });
  net.cloud.event("s1", "status", { status: "done" });
}

beforeEach(() => {
  net.cloud = new FakeCloud();
  net.token = "tok";
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

describe("the sessions in the cloud", () => {
  it("is written live in two devices, with each message once", async () => {
    const work1 = pc("Trabajo");
    const home = pc("Casa");
    await work1.store.create(START, message("m1", "hola"));
    work1.store.watch("s1");
    await until(() => expect(home.store.getList().rows.map((r) => r.title)).toEqual(["Arreglar el login"]));
    home.store.watch("s1");
    await until(() => {
      expect(work1.store.getSession("s1")!.others).toEqual(["Casa"]);
      expect(home.store.getSession("s1")!.others).toEqual(["Trabajo"]);
      expect(home.store.getSession("s1")!.waiting).toMatchObject([{ id: "m1", text: "hola", device: "Trabajo" }]);
      expect(work1.store.getSession("s1")!.waiting[0].device).toBeUndefined();
    });

    work("m1", "r1");
    net.cloud.delta("s1", { messages: [{ id: "r1", text: { at: 0, add: "Voy a" } }] });
    net.cloud.delta("s1", { messages: [{ id: "r1", text: { at: 5, add: " mirar" } }] });
    for (const p of [work1, home]) {
      await until(() => expect(texts(p)).toEqual(["hola", "Voy a mirar"]));
      expect(waiting(p)).toEqual([]);
      expect(p.store.getSession("s1")!.working).toBe(true);
    }
    expect(home.store.getSession("s1")!.view.messages[0].device).toBe("Trabajo");

    // Both write at once: everybody sees the server's order.
    await Promise.all([home.store.send("s1", message("m2")), work1.store.send("s1", message("m3"))]);
    await until(() => expect(waiting(home)).toEqual(waiting(work1)));
    expect(waiting(home)!.sort()).toEqual(["m2", "m3"]);
    for (const id of net.cloud.waiting("s1")) net.cloud.take("s1", id);
    finish("r1", "Hecho");
    for (const p of [work1, home]) await until(() => expect(texts(p)).toHaveLength(4));
    expect(texts(home)).toEqual(texts(work1));
    await until(() => expect(home.store.getSession("s1")!.working).toBe(false));
  });

  it("goes on where it was after a cut, without losing or repeating anything", async () => {
    const p = pc("Casa");
    await p.store.create(START, message("m1"));
    p.store.watch("s1");
    work("m1", "r1");
    await until(() => expect(texts(p)).toEqual(["m1", ""]));
    net.cloud.delta("s1", { messages: [{ id: "r1", text: { at: 0, add: "uno " } }] });
    await until(() => expect(texts(p)).toEqual(["m1", "uno "]));
    net.cloud.cut();
    // Written while it was out, and a delta that goes after text this PC never got.
    net.cloud.event("s1", "patch", { id: "r1", text: { at: 0, add: "uno dos tres" } });
    net.cloud.delta("s1", { messages: [{ id: "r1", text: { at: 12, add: " cuatro" } }] });
    await until(() => expect(texts(p)).toEqual(["m1", "uno dos tres"]));
    net.cloud.event("s1", "patch", { id: "r1", text: { at: 12, add: " cuatro" } });
    await until(() => expect(texts(p)).toEqual(["m1", "uno dos tres cuatro"]));
    expect(p.store.getSession("s1")!.offline).toBe(false);
  });

  it("says there is no connection only when it lasts, and sends what was written when it is back", async () => {
    const p = pc("Casa");
    await p.store.create(START, message("m1"));
    p.store.watch("s1");
    work("m1", "r1", "hola");
    await until(() => expect(texts(p)).toEqual(["m1", "hola"]));
    net.cloud.down = true;
    net.cloud.cut();
    await new Promise((r) => setTimeout(r, 15));
    expect(p.store.getSession("s1")!.offline).toBe(false);
    const sent = p.store.send("s1", message("m2"));
    await until(() => expect(p.store.getSession("s1")!.offline).toBe(true));
    expect(p.store.getSession("s1")!.waiting).toMatchObject([{ id: "m2", unsent: true }]);
    expect(texts(p)).toEqual(["m1", "hola"]);
    net.cloud.down = false;
    await sent;
    await until(() => expect(p.store.getSession("s1")!.offline).toBe(false));
    expect(net.cloud.waiting("s1")).toEqual(["m2"]);
    expect(waiting(p)).toEqual(["m2"]);
  });

  it("sends again what got no answer, and it is there once", async () => {
    const p = pc("Casa");
    net.cloud.loseAnswers = { match: /^POST/, times: 2 };
    await p.store.create(START, message("m1"));
    expect(net.cloud.asked("s1", "message").map((a) => a.id)).toEqual(["m1"]);
    net.cloud.loseAnswers = { match: /messages$/, times: 1 };
    await p.store.send("s1", message("m2"));
    await p.store.send("s1", message("m3"));
    expect(net.cloud.asked("s1", "message").map((a) => a.id)).toEqual(["m1", "m2", "m3"]);
    expect(net.cloud.requests.filter((r) => r.endsWith("/messages"))).toHaveLength(3);
  });

  it("sends after closing the app what there was no time to send", async () => {
    const disk = new Disk();
    const first = pc("Casa", disk);
    await first.store.create(START, message("m1"));
    net.cloud.down = true;
    void first.store.send("s1", message("m2"));
    void first.store.send("s1", message("m3"));
    first.store.rename("s1", "Otro nombre");
    await first.store.flush();
    first.stop();
    net.cloud.down = false;
    const second = pc("Casa", disk);
    await until(() => expect(net.cloud.waiting("s1")).toEqual(["m1", "m2", "m3"]));
    await until(() => expect(net.cloud.sessions.get("s1")!.row.title).toBe("Otro nombre"));
    await second.store.flush();
    expect(disk.files.has("pending")).toBe(false);
  });

  it("doesn't save over what is left to send when it can't be read", async () => {
    const disk = new Disk();
    disk.files.set("pending", "what there was");
    disk.unreadable.add("pending");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const p = pc("Casa", disk);
    await p.store.create(START, message("m1"));
    await p.store.flush();
    expect(disk.files.get("pending")).toBe("what there was");
    warn.mockRestore();
  });

  it("gives a refused message back, and a session that wasn't made is nowhere", async () => {
    const p = pc("Casa");
    const refusal = (code: string) => ({ match: /^POST/, answer: () => new Response(JSON.stringify({ error: code, limit: 300 }), { status: 429 }) });
    net.cloud.refuse.push(refusal("daily_limit"));
    await expect(p.store.create(START, message("m1"))).rejects.toMatchObject({ code: "daily_limit" });
    expect(p.store.getList().rows).toEqual([]);
    expect(p.store.has("s1")).toBe(false);
    // Too much at once is no refusal.
    net.cloud.refuse.push(refusal("too_many_requests"));
    await p.store.create(START, message("m1"));
    net.cloud.refuse.push(refusal("queue_full"));
    await expect(p.store.send("s1", message("m2"))).rejects.toMatchObject({ code: "queue_full" });
    expect(net.cloud.waiting("s1")).toEqual(["m1"]);
  });

  it("keeps on the screen one refused when nobody waits for it any more", async () => {
    const p = pc("Casa", undefined, { answer: 5 });
    await p.store.create(START, message("m1"));
    p.store.watch("s1");
    net.cloud.down = true;
    await p.store.send("s1", message("m2"));
    net.cloud.refuse.push({ match: /^POST/, answer: () => new Response(JSON.stringify({ error: "daily_limit" }), { status: 429 }) });
    net.cloud.down = false;
    await until(() => expect(p.store.getSession("s1")!.waiting).toContainEqual(expect.objectContaining({ id: "m2", refused: "daily_limit" })));
    p.store.retry("s1", "m2");
    await until(() => expect(net.cloud.waiting("s1")).toEqual(["m1", "m2"]));
  });

  it("shows at once what it read, without a connection, and then only asks for the rest", async () => {
    const disk = new Disk();
    const first = pc("Casa", disk);
    await first.store.create(START, message("m1"));
    first.store.watch("s1");
    work("m1", "r1", "a medias");
    await until(() => expect(texts(first)).toEqual(["m1", "a medias"]));
    await first.store.flush();
    first.stop();

    net.cloud.down = true;
    const second = pc("Casa", disk);
    second.store.watch("s1");
    await until(() => expect(second.store.getSession("s1")!.ready).toBe(true));
    expect(texts(second)).toEqual(["m1", "a medias"]);
    expect(second.store.getSession("s1")!.view.messages[1].streaming).toBe(true);
    expect(second.store.getList().rows.map((r) => r.id)).toEqual(["s1"]);

    finish("r1", "entero");
    net.cloud.down = false;
    await until(() => expect(texts(second)).toEqual(["m1", "entero"]));
    expect(second.store.getSession("s1")!.view.messages[1].streaming).toBeUndefined();
  });

  it("starts over when the server has less than this PC", async () => {
    const p = pc("Casa");
    await p.store.create(START, message("m1"));
    p.store.watch("s1");
    work("m1", "r1", "lo de antes");
    await until(() => expect(texts(p)).toEqual(["m1", "lo de antes"]));
    const kept = net.cloud.sessions.get("s1")!;
    kept.events = kept.events.slice(0, 1);
    net.cloud.cut();
    await until(() => expect(texts(p)).toEqual(["m1"]));
  });

  it("is deleted everywhere, whoever deletes it, and nothing late brings it back", async () => {
    const work1 = pc("Trabajo");
    const home = pc("Casa");
    await work1.store.create(START, message("m1"));
    home.store.watch("s1");
    work("m1", "r1", "hola");
    await until(() => expect(texts(home)).toEqual(["m1", "hola"]));
    await home.store.flush();
    expect(home.disk.files.has("s-s1")).toBe(true);
    work1.store.remove("s1");
    expect(work1.store.getList().rows).toEqual([]);
    await until(() => expect(home.store.getList().rows).toEqual([]));
    expect(home.store.getSession("s1")).toBeNull();
    await home.store.flush();
    expect([...home.disk.files.keys()]).toEqual(["index"]);
    await expect(home.store.send("s1", message("m2"))).rejects.toMatchObject({ code: "deleted" });
    // It is still no local session.
    expect(home.store.has("s1")).toBe(true);
    net.cloud.cut();
    await new Promise((r) => setTimeout(r, 30));
    expect(home.store.getList().rows).toEqual([]);
  });

  it("is deleted without a connection, also after closing the app", async () => {
    const disk = new Disk();
    const first = pc("Casa", disk);
    await first.store.create(START, message("m1"));
    await until(() => expect(first.store.getList().rows).toHaveLength(1));
    net.cloud.down = true;
    net.cloud.cut();
    first.store.remove("s1");
    expect(first.store.getList().rows).toEqual([]);
    await first.store.flush();
    first.stop();
    net.cloud.down = false;
    const second = pc("Casa", disk);
    await until(() => expect(net.cloud.deleted.has("s1")).toBe(true));
    expect(second.store.getList().rows).toEqual([]);
  });

  it("deletes one that was still being made", async () => {
    const p = pc("Casa");
    const made = p.store.create(START, message("m1"));
    await until(() => expect(net.cloud.requests).toContain("POST /sessions"));
    p.store.remove("s1");
    await made;
    await until(() => expect(net.cloud.deleted.has("s1")).toBe(true));
    expect(p.store.getList().rows).toEqual([]);
  });

  it("forgets what was deleted while this PC was off", async () => {
    const disk = new Disk();
    disk.files.set("s-old", "{}");
    disk.files.set("index", JSON.stringify({ v: 1, rows: [{ id: "old", title: "Vieja", rev: 3, updatedAt: "2026-12-01", questions: [] }] }));
    const p = pc("Casa", disk);
    await until(() => expect(p.store.getList()).toMatchObject({ access: "yes", rows: [] }));
    await p.store.flush();
    await until(() => expect(disk.files.has("s-old")).toBe(false));
  });

  it("doesn't wake the computer to look, and does to ask", async () => {
    const p = pc("Casa");
    await p.store.create(START, message("m1"));
    work("m1", "r1");
    const before = net.cloud.wakes;
    p.store.watch("s1");
    await until(() => expect(texts(p)).toEqual(["m1", ""]));
    p.store.rename("s1", "Con otro nombre");
    p.store.archive("s1", true);
    await until(() => expect(net.cloud.sessions.get("s1")!.row).toMatchObject({ title: "Con otro nombre", archived: true }));
    net.cloud.cut();
    await until(() => expect(net.cloud.devicesOn("s1")).toEqual(["Casa"]));
    expect(net.cloud.wakes).toBe(before);
    expect(net.cloud.requests.some((r) => r.includes("/machine"))).toBe(false);
    await p.store.stop("s1");
    expect(net.cloud.wakes).toBe(before + 1);
  });

  it("takes back a message in time, and says when it wasn't", async () => {
    const p = pc("Casa");
    await p.store.create(START, message("m1"));
    p.store.watch("s1");
    work("m1", "r1");
    await p.store.send("s1", message("m2"));
    await p.store.send("s1", message("m3"));
    expect(await p.store.withdraw("s1", "m2")).toBe(true);
    await until(() => expect(waiting(p)).toEqual(["m3"]));
    net.cloud.take("s1", "m3");
    expect(await p.store.withdraw("s1", "m3")).toBe(false);
    await until(() => expect(texts(p)).toEqual(["m1", "", "m3"]));
    // One that never left this PC.
    net.cloud.down = true;
    void p.store.send("s1", message("m4"));
    await until(() => expect(waiting(p)).toEqual(["m4"]));
    expect(await p.store.withdraw("s1", "m4")).toBe(true);
    net.cloud.down = false;
    await until(() => expect(waiting(p)).toEqual([]));
    await new Promise((r) => setTimeout(r, 30));
    expect(net.cloud.waiting("s1")).toEqual([]);
  });

  it("closes a question everywhere with the first answer, before the computer wakes up", async () => {
    const work1 = pc("Trabajo");
    const home = pc("Casa");
    await work1.store.create(START, message("m1"));
    for (const p of [work1, home]) p.store.watch("s1");
    work("m1", "r1");
    const questions = [{ question: "¿Cuál?", header: "Base", options: [{ label: "A", description: "" }], multiSelect: false }];
    net.cloud.event("s1", "question", { id: "q1", questions });
    net.cloud.event("s1", "status", { status: "needs_input" });
    for (const p of [work1, home]) await until(() => expect(p.store.getSession("s1")!.question?.id).toBe("q1"));
    const answers = [{ question: "¿Cuál?", answer: "A" }];
    await home.store.answer("s1", "q1", answers as never);
    await until(() => expect(work1.store.getSession("s1")!.question).toBeNull());
    // Too late: the other's is the good one.
    await work1.store.answer("s1", "q1", [{ question: "¿Cuál?", answer: "B" }] as never);
    expect(net.cloud.asked("s1", "answer").map((a) => a.data.answers)).toEqual([answers]);
  });

  it("brings the pictures of the conversation", async () => {
    const one = pc("Trabajo");
    const two = pc("Casa");
    const picture = { id: "f1", name: "foto.png", type: "image/png", data: btoa("png!") };
    await one.store.create(START, { ...message("m1", ""), files: [picture] });
    for (const p of [one, two]) p.store.watch("s1");
    await until(() => expect(two.store.getSession("s1")!.waiting[0]?.files[0].preview).toBe(`data:image/png;base64,${picture.data}`));
    net.cloud.take("s1", "m1");
    for (const p of [one, two]) await until(() => expect(p.store.getSession("s1")!.view.messages[0].images![0].dataUrl).toBe(`data:image/png;base64,${picture.data}`));
    // The one that sent it had it already, and nobody asks twice.
    expect(net.cloud.requests.filter((r) => r.includes("/files/"))).toHaveLength(1);
    expect(two.store.getSession("s1")).toBe(two.store.getSession("s1"));
  });

  it("asks for each picture once, also when an open conversation has more than it keeps", async () => {
    const one = pc("Trabajo");
    const files = ["f1", "f2", "f3"].map((id) => ({ id, name: `${id}.png`, type: "image/png", data: btoa(`png ${id}`) }));
    await one.store.create(START, { ...message("m1", ""), files });
    net.cloud.take("s1", "m1");
    const asked = () => net.cloud.requests.filter((r) => r.includes("/files/")).length;
    const store = new CloudSessions({ api: cloudSessionsApi, copies: new Disk(), device: () => "Casa", times: TIMES, filesKept: 40 });
    stops.push(store.start());
    const leave = store.watch("s1");
    const shown = () => store.getSession("s1")?.view.messages[0]?.images?.filter((i) => i.dataUrl).length;
    await until(() => expect(shown()).toBe(3));
    for (let i = 0; i < 10; i++) {
      store.getSession("s1");
      net.cloud.event("s1", "preview", { text: `paso ${i}` });
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(shown()).toBe(3);
    expect(asked()).toBe(3);
    leave();
  });

  it("keeps the same row while nothing in it changes", async () => {
    const p = pc("Casa");
    await p.store.create(START, message("m1"));
    await p.store.create({ ...START, id: "s2" }, message("m2"));
    const rowOf = (id: string) => p.store.getList().rows.find((r) => r.id === id);
    await until(() => expect([rowOf("s1")?.rev, rowOf("s2")?.rev].every((n) => n! > 0)).toBe(true));
    const [before, other] = [rowOf("s1"), rowOf("s2")];
    net.cloud.event("s2", "status", { status: "working" });
    await until(() => expect(rowOf("s2")!.status).toBe("working"));
    expect(rowOf("s1")).toBe(before);
    expect(rowOf("s2")).not.toBe(other);
  });

  it("tells that the other device closed it", async () => {
    const one = pc("Trabajo");
    const two = pc("Casa");
    await one.store.create(START, message("m1"));
    one.store.watch("s1");
    const leave = two.store.watch("s1");
    await until(() => expect(one.store.getSession("s1")!.others).toEqual(["Casa"]));
    leave();
    // Back at once: it never closed.
    two.store.watch("s1");
    two.stop();
    await until(() => expect(one.store.getSession("s1")!.others).toEqual([]));
  });
});

describe("an account without the cloud", () => {
  const none = [
    ["a server without it", () => new Response("404 page not found", { status: 404 })],
    ["a server with it off", () => new Response(JSON.stringify({ error: "cloud_disabled" }), { status: 503 })],
    ["an account that isn't allowed", () => new Response(JSON.stringify({ error: "not_allowed" }), { status: 403 })],
  ] as const;
  it.each(none)("shows nothing: %s", async (_name, answer) => {
    net.cloud.everything = answer;
    const errors = [vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    const p = pc("Casa");
    await until(() => expect(p.store.getList()).toMatchObject({ access: "no", rows: [] }));
    await new Promise((r) => setTimeout(r, 30));
    // It isn't asked again and again.
    expect(net.cloud.requests).toEqual(["GET /sessions/stream"]);
    for (const e of errors) {
      expect(e).not.toHaveBeenCalled();
      e.mockRestore();
    }
  });

  it("isn't asked about the cloud each time the window is looked at", async () => {
    net.cloud.everything = () => new Response(JSON.stringify({ error: "not_allowed" }), { status: 403 });
    const p = pc("Casa");
    await until(() => expect(p.store.getList().access).toBe("no"));
    const asked = net.cloud.requests.length;
    p.store.kick();
    await new Promise((r) => setTimeout(r, 30));
    expect(net.cloud.requests).toHaveLength(asked);
    // Signed in to another account, or opened to this one: it is.
    net.cloud.everything = null;
    p.store.askAgain();
    await until(() => expect(p.store.getList().access).toBe("yes"));
  });

  it("isn't taken for one while the server is replaced", async () => {
    const p = pc("Casa");
    await p.store.create(START, message("m1"));
    p.store.watch("s1");
    work("m1", "r1", "hola");
    await until(() => expect(texts(p)).toEqual(["m1", "hola"]));
    net.cloud.everything = () => new Response("404 page not found", { status: 404 });
    net.cloud.cut();
    await until(() => expect(p.store.getSession("s1")!.offline).toBe(true));
    expect(p.store.getList()).toMatchObject({ access: "yes", rows: [{ id: "s1" }] });
    expect(texts(p)).toEqual(["m1", "hola"]);
    net.cloud.everything = null;
    await until(() => expect(p.store.getSession("s1")!.offline).toBe(false));
  });

  it("knows a refusal from a bad moment", () => {
    const error = (status: number, code?: string) => new CloudError("x", status, code);
    for (const e of [error(400, "invalid_text"), error(409, "id_taken"), error(410, "deleted"), error(404, "not_found"), error(429, "daily_limit"), error(403, "not_allowed")]) expect(isRefusal(e)).toBe(true);
    for (const e of [error(401), error(404), error(408), error(429, "too_many_requests"), error(429), error(500), error(502), new TypeError("x")]) expect(isRefusal(e)).toBe(false);
  });
});

describe("a session that brings the user's changes", () => {
  const repo = { url: "https://github.com/acme/app", branch: "nyxs/wip-x" };

  it("shows at once, and is made once they are there", async () => {
    const p = pc("Casa");
    let ready: (r: { repo: typeof repo }) => void = () => {};
    const made = p.store.create(START, message("m1"), () => new Promise((r) => (ready = r)));
    p.store.watch("s1");
    await until(() => expect(p.store.getSession("s1")!.waiting).toMatchObject([{ id: "m1", preparing: true }]));
    expect(p.store.getList().rows).toHaveLength(1);
    await p.store.flush();
    expect(p.disk.files.has("pending")).toBe(false);
    expect(net.cloud.requests).not.toContain("POST /sessions");
    ready({ repo });
    await made;
    expect(net.cloud.sessions.get("s1")!.row.repo).toEqual(repo);
  });

  it("one more repository is known by every device, and wakes nobody", async () => {
    const [home, work] = [pc("Casa"), pc("Trabajo")];
    await home.store.create({ ...START, repo, repos: [{ url: "https://github.com/acme/api" }] }, message("m1"));
    const { wakes } = net.cloud;
    await home.store.addRepo("s1", { url: "https://github.com/acme/web" });
    const urls = ["https://github.com/acme/api", "https://github.com/acme/web"];
    for (const { store } of [home, work]) await until(() => expect(store.getList().rows[0]?.repos?.map((r) => r.url)).toEqual(urls));
    expect(net.cloud.wakes).toBe(wakes);
  });

  it("gives back all that was written to it when they can't go", async () => {
    const p = pc("Casa", new Disk(), { answer: 5 });
    let deny: (e: Error) => void = () => {};
    const made = p.store.create(START, message("m1"), () => new Promise((_, reject) => (deny = reject)));
    const second = p.store.send("s1", message("m2"));
    const ends = Promise.allSettled([made, second]);
    // Longer than anybody waits for an answer: it isn't on its way, so it isn't taken for sent.
    await new Promise((r) => setTimeout(r, 40));
    deny(new Error("denied"));
    expect((await ends).map((e) => e.status)).toEqual(["rejected", "rejected"]);
  });

  it("gives back all that was written to it when the server refuses it", async () => {
    const p = pc("Casa");
    net.cloud.refuse.push({ match: /^POST \/sessions$/, answer: () => new Response(JSON.stringify({ error: "daily_limit", limit: 2 }), { status: 429 }) });
    const ends = await Promise.allSettled([p.store.create(START, message("m1")), p.store.send("s1", message("m2"))]);
    expect(ends.map((e) => e.status)).toEqual(["rejected", "rejected"]);
    expect(p.store.has("s1")).toBe(false);
  });

  it("comes back to its box, unsent, when Nyxs closes while they go", async () => {
    const before = pc("Casa");
    const from = { workspace: "/code/app", branch: "nyxs/wip-x" };
    void before.store.create(START, message("m1", "uno"), () => new Promise(() => {}), from).catch(() => undefined);
    void before.store.send("s1", message("m2", "dos")).catch(() => undefined);
    await before.store.flush();
    before.stop();

    const unmade = vi.fn();
    const after = pc("Casa", before.disk, {}, unmade);
    await until(() => expect(unmade).toHaveBeenCalledWith([{ from, message: message("m1", "uno") }, { from, message: message("m2", "dos") }]));
    await after.store.flush();
    expect([net.cloud.sessions.size, after.store.exists("s1")]).toEqual([0, false]);
    // Once: it is in the box now.
    after.stop();
    pc("Casa", before.disk, {}, unmade);
    await new Promise((r) => setTimeout(r, 30));
    expect(unmade).toHaveBeenCalledTimes(1);
    expect(net.cloud.requests.filter((r) => r.startsWith("POST"))).toEqual([]);
  });

  it("isn't made when they can't go", async () => {
    const p = pc("Casa");
    await expect(p.store.create(START, message("m1"), () => Promise.reject(new Error("denied")))).rejects.toThrow("denied");
    expect(p.store.getList().rows).toEqual([]);
    expect(p.store.has("s1")).toBe(false);
    expect(net.cloud.requests).not.toContain("POST /sessions");
  });
});

describe("a list read before a session was made", () => {
  it("doesn't take it for deleted", async () => {
    let frames: (f: { event: string; data: string }[]) => void = () => {};
    const api = {
      ...cloudSessionsApi,
      stream: (path: string, on: typeof frames, signal: AbortSignal) => (path === "/sessions/stream" ? new Promise<void>((r) => ((frames = on), signal.addEventListener("abort", () => r()))) : cloudSessionsApi.stream(path, on, signal)),
    };
    const store = new CloudSessions({ api, copies: new Disk(), device: () => "Casa", times: TIMES });
    stops.push(store.start());
    const index = (ids: string[]) => frames([{ event: "index", data: JSON.stringify({ sessions: ids.map((id) => net.cloud.sessions.get(id)!.row) }) }]);
    await new Promise((r) => setTimeout(r, 10));
    // Asked for before the session, and here after it.
    await store.create(START, message("m1"));
    index([]);
    expect(store.exists("s1")).toBe(true);
    expect(store.getList().rows.map((r) => r.id)).toEqual(["s1"]);
    // The server has said it: from here on, not being there is having been deleted.
    index(["s1"]);
    index([]);
    expect(store.exists("s1")).toBe(false);
  });
});
