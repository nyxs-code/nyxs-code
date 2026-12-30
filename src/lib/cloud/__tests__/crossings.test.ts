import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/components/Message";
import type { Chat } from "@/lib/chatStore";
import type { CloudCopies } from "@/lib/cloud/cloudCopies";
import type { Brought, CrossingFailure, CrossingsHere } from "@/lib/cloud/crossings";
import { FakeCloud } from "./fakeCloud";

const net = vi.hoisted(() => ({ cloud: null as unknown as FakeCloud }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (url: string, init: RequestInit) => net.cloud.fetch(url, init as never) }));
vi.mock("@/lib/auth", () => ({ AUTH_BASE: "https://api.test", getToken: async () => "tok", checkSession: async () => {} }));

const { Crossings } = await import("@/lib/cloud/crossings");
const { crossingsApi } = await import("@/lib/cloud/cloudSessionsApi");
const { exportHistory } = await import("@/lib/cloud/sessionHistory");

const until = (check: () => void) => vi.waitFor(check, { timeout: 4000, interval: 3 });
const quiet = (ms = 40) => new Promise((r) => setTimeout(r, ms));

const messages: ChatMessage[] = [
  { id: "u1", role: "user", content: "hola" },
  { id: "a1", role: "assistant", content: "Hecho", responseMessages: [{ role: "assistant", content: "Hecho" }] as never },
];
const chat: Chat = { id: "local-1", title: "El login", workspace: "/code/app", messages };
const HISTORY = exportHistory(chat);

/** A PC: its disk, its sessions alive and what it was asked to do. It can be closed and opened. */
class Pc {
  files = new Map<string, string>();
  /** The local sessions that can go on. */
  alive = new Set<string>(["local-1"]);
  moved = new Map<string, string>();
  brought: Brought[] = [];
  failures: CrossingFailure[] = [];
  carried: string[] = [];
  uncarried: string[] = [];
  /** The ones that were in the cloud before this PC asked. */
  already: string[] = [];
  trees = new Set<string>();
  /** And the pushes of one folder alone. */
  pushFailsIn: string | null = null;
  pushFails: string | null = null;
  fetchFails: string | null = null;
  /** The disk is full: the next ones of these fail. */
  arrivalFails = 0;
  /** Nothing can be written while this says so. */
  diskFull: () => boolean = () => false;
  pushing: (() => void) | null = null;
  holdPush = false;
  crossings!: InstanceType<typeof Crossings>;
  private copies: CloudCopies = {
    list: async () => [...this.files.keys()],
    read: async (name) => this.files.get(name) ?? "",
    write: async (name, text) => {
      if (this.diskFull()) throw new Error("the disk is full");
      this.files.set(name, text);
    },
    remove: async (name) => void this.files.delete(name),
  };
  clones: string[] = [];
  cloneFails: string | null = null;
  holdClone = false;
  private here: CrossingsHere = {
    clone: async (url, parent) => {
      this.clones.push(url);
      if (this.holdClone) await new Promise(() => {});
      if (this.cloneFails) throw new Error(this.cloneFails);
      return `${parent}/app`;
    },
    device: () => "Casa",
    deviceId: () => "pc-1",
    carry: async (ws, branch) => {
      if (this.pushFailsIn === ws) throw new Error("denied");
      if (this.holdPush) await new Promise<void>((r) => (this.pushing = r));
      if (this.pushFails) throw new Error(this.pushFails);
      this.carried.push(branch);
    },
    uncarry: async (_ws, branch) => void this.uncarried.push(branch),
    place: async ({ workspace, session, branch }) => {
      if (this.fetchFails) throw new Error(this.fetchFails);
      const path = workspace === "/code/app" ? `/wt/${session}` : `/wt${workspace}/${session}`;
      this.trees.add(path);
      return { path, branch };
    },
    unplace: async ({ worktree }) => void this.trees.delete(worktree.path),
    moved: async ({ local, session, already }) => {
      if (already) this.already.push(session);
      this.alive.delete(local);
      this.moved.set(local, session);
    },
    arrived: async (b) => {
      if (this.arrivalFails-- > 0) throw new Error("the disk is full");
      this.alive.add(b.chat.id);
      this.brought = [...this.brought.filter((x) => x.chat.id !== b.chat.id), b];
    },
    failed: (why) => void this.failures.push(why),
  };
  async open(): Promise<void> {
    this.crossings = new Crossings({ api: crossingsApi, copies: this.copies, here: this.here, retry: { min: 4, max: 10 } });
    await this.crossings.start();
  }
  close(): void {
    this.crossings.stop();
  }
  out(id = "cloud-1", branch?: string): Promise<void> {
    const repo = { url: "https://github.com/acme/app", branch: "main" };
    return this.crossings.out({ id, local: "local-1", workspace: "/code/app", home: "/code/app", session: { title: "El login", settings: {}, repo }, branch }, HISTORY);
  }
  back(id = "h1", local = "local-2", cloneIn?: string): Promise<void> {
    return this.crossings.back({ ...(cloneIn ? { cloneIn } : {}), id, session: "cloud-1", title: "El login", repo: { url: "https://github.com/acme/app" }, workspace: "/code/app", after: net.cloud.sessions.get("cloud-1")!.events.length, local });
  }
  /** Nothing is left of any passage. */
  rested(): void {
    expect(this.crossings.get()).toEqual([]);
    expect([...this.files.keys()]).toEqual([]);
  }
}

let pc: Pc;
/** The cloud sessions that can go on, whoever they are from. */
const aliveThere = () => [...net.cloud.sessions.values()].filter((k) => !k.row.readOnly).map((k) => k.row.id);

beforeEach(async () => {
  net.cloud = new FakeCloud();
  pc = new Pc();
  await pc.open();
});
afterEach(() => pc.close());

describe("continuing in the cloud", () => {
  it("leaves the local one only when the cloud has it, with the changes in their branch", async () => {
    await pc.out("cloud-1", "nyxs/wip-x");
    await until(() => expect(pc.moved.get("local-1")).toBe("cloud-1"));
    const kept = net.cloud.sessions.get("cloud-1")!;
    expect(kept.history).toBe(HISTORY);
    expect(kept.row).toMatchObject({ title: "El login", repo: { url: "https://github.com/acme/app", branch: "nyxs/wip-x" }, handoffFrom: "local-1_pc-1" });
    expect([pc.carried, pc.uncarried]).toEqual([["nyxs/wip-x"], []]);
    await until(() => pc.rested());
    expect(pc.failures).toEqual([]);
  });

  it("holds the local one while it isn't known, and asks with the same id after closing Nyxs", async () => {
    net.cloud.loseAnswers = { match: /import$/, times: 1000 };
    await pc.out();
    await until(() => expect(net.cloud.sessions.size).toBe(1));
    // It is there, and this PC doesn't know.
    expect(pc.crossings.of("local-1")).toMatchObject({ step: "passing", cancelling: false });
    expect(pc.moved.size).toBe(0);
    pc.close();
    net.cloud.loseAnswers = null;
    await pc.open();
    expect(pc.crossings.of("local-1")).toBeDefined();
    await until(() => expect(pc.moved.get("local-1")).toBe("cloud-1"));
    expect(aliveThere()).toEqual(["cloud-1"]);
    expect(pc.alive.size).toBe(0);
    await until(() => pc.rested());
  });

  it("goes on here as if nothing when the cloud says no", async () => {
    net.cloud.refuse.push({ match: /import$/, answer: () => new Response(JSON.stringify({ error: "conversations_full" }), { status: 429 }) });
    net.cloud.everything = null;
    // The refusal comes before its body is looked at.
    await pc.out("cloud-1", "nyxs/wip-x");
    await until(() => expect(pc.failures).toMatchObject([{ kind: "out", code: "refused", detail: "conversations_full" }]));
    expect(pc.uncarried).toEqual(["nyxs/wip-x"]);
    expect([...pc.alive]).toEqual(["local-1"]);
    expect(net.cloud.sessions.size).toBe(0);
    pc.rested();
  });

  it("asks nobody anything when the push fails", async () => {
    pc.pushFails = "denied";
    await pc.out("cloud-1", "nyxs/wip-x");
    await until(() => expect(pc.failures).toMatchObject([{ code: "push", detail: "denied", url: "https://github.com/acme/app" }]));
    expect(net.cloud.requests).toEqual([]);
    expect(pc.uncarried).toEqual([]);
    pc.rested();
  });

  it("is as it was when Nyxs closed while the changes went", async () => {
    pc.holdPush = true;
    await pc.out("cloud-1", "nyxs/wip-x");
    await until(() => expect(pc.pushing).not.toBeNull());
    pc.close();
    pc.pushing!();
    await quiet();
    await pc.open();
    await until(() => pc.rested());
    expect([...pc.alive]).toEqual(["local-1"]);
    expect(pc.failures).toEqual([]);
    expect(pc.uncarried).toEqual(["nyxs/wip-x"]);
    expect(net.cloud.sessions.size).toBe(0);
  });

  it("cancelled without knowing, deletes the cloud's before this one goes on", async () => {
    net.cloud.loseAnswers = { match: /import$/, times: 1000 };
    await pc.out();
    await until(() => expect(net.cloud.sessions.size).toBe(1));
    net.cloud.down = true;
    pc.crossings.cancel("local-1");
    await quiet();
    // Without a connection nobody knows: it stays held.
    expect(pc.crossings.of("local-1")).toMatchObject({ cancelling: true });
    pc.close();
    await pc.open();
    expect(pc.crossings.of("local-1")).toMatchObject({ cancelling: true });
    net.cloud.down = false;
    await until(() => pc.rested());
    expect(aliveThere()).toEqual([]);
    expect([...pc.alive]).toEqual(["local-1"]);
    expect(pc.failures).toEqual([]);
  });

  it("cancelled as the server says it was there already, goes on there and deletes nothing", async () => {
    await pc.out("cloud-1");
    await until(() => expect(pc.moved.get("local-1")).toBe("cloud-1"));
    await until(() => pc.rested());
    // As if this PC had lost its disk: the local one is alive, and so is the cloud's.
    pc.alive.add("local-1");
    pc.moved.clear();
    net.cloud.refuse.push({
      match: /import$/,
      answer: () => {
        pc.crossings.cancel("local-1");
        return new Response(JSON.stringify({ error: "already_in_cloud", session: "cloud-1" }), { status: 409 });
      },
    });
    await pc.out("cloud-2", "nyxs/wip-x");
    await until(() => pc.rested());
    expect(aliveThere()).toEqual(["cloud-1"]);
    expect(pc.alive.size).toBe(0);
    expect(pc.moved.get("local-1")).toBe("cloud-1");
    expect(pc.already).toEqual(["cloud-1"]);
  });

  it("stays in the cloud once it is there, also when this PC can't write it down", async () => {
    let tries = 0;
    pc.diskFull = () => net.cloud.sessions.size > 0 && tries++ < 3;
    await pc.out("cloud-1", "nyxs/wip-x");
    await until(() => expect(pc.moved.get("local-1")).toBe("cloud-1"));
    await until(() => pc.rested());
    expect(pc.failures).toEqual([]);
    expect(pc.uncarried).toEqual([]);
    expect(aliveThere()).toEqual(["cloud-1"]);
  });

  it("finds the one an attempt it doesn't remember made", async () => {
    await pc.out("cloud-1");
    await until(() => expect(pc.moved.get("local-1")).toBe("cloud-1"));
    await until(() => pc.rested());
    await pc.out("cloud-2");
    await until(() => pc.rested());
    expect(pc.moved.get("local-1")).toBe("cloud-1");
    expect(aliveThere()).toEqual(["cloud-1"]);
  });
});

describe("a session with several repositories", () => {
  const [APP, API, WEB] = ["app", "api", "web"].map((name) => `https://github.com/acme/${name}`);
  const out = () =>
    pc.crossings.out(
      {
        id: "cloud-1", local: "local-1", workspace: "/code/app", home: "/code/app", branch: "nyxs/wip-x",
        session: { title: "El login", settings: {}, repo: { url: APP }, repos: [{ url: API }, { url: WEB, branch: "main" }] },
        more: [{ url: API, workspace: "/code/api", branch: "nyxs/wip-y" }, { url: WEB, workspace: "/code/web" }],
      },
      HISTORY,
    );

  it("goes with the changes of each in a branch of its own", async () => {
    await out();
    await until(() => expect(pc.moved.get("local-1")).toBe("cloud-1"));
    expect(net.cloud.sessions.get("cloud-1")!.row).toMatchObject({ repo: { url: APP, branch: "nyxs/wip-x" }, repos: [{ url: API, branch: "nyxs/wip-y" }, { url: WEB, branch: "main" }] });
    expect(pc.carried).toEqual(["nyxs/wip-x", "nyxs/wip-y"]);
    await until(() => pc.rested());
  });

  it("takes back the ones that went when another can't", async () => {
    pc.pushFailsIn = "/code/api";
    await out();
    await until(() => expect(pc.failures).toMatchObject([{ code: "push", url: API }]));
    expect(pc.uncarried).toEqual(["nyxs/wip-x"]);
    expect(net.cloud.requests).toEqual([]);
    pc.rested();
  });

  const back = () =>
    pc.crossings.back({ id: "h1", session: "cloud-1", title: "El login", repo: { url: APP }, workspace: "/code/app", more: [{ url: API, workspace: "", cloneIn: "/other" }], after: 0, local: "local-2" });
  const HANDED = { branch: "nyxs/s", sha: "abc", left: 0, history: HISTORY, repos: [{ url: `${API}.git`, branch: "nyxs/s", sha: "def" }] };

  it("comes back with a worktree in each, cloning what isn't here", async () => {
    await out();
    await until(() => pc.rested());
    await back();
    await until(() => expect(net.cloud.sessions.get("cloud-1")!.row.handoff).toBeTruthy());
    expect(pc.clones).toEqual([API]);
    net.cloud.handed("cloud-1", HANDED);
    await until(() => expect(pc.brought).toHaveLength(1));
    expect(pc.brought[0].chat).toMatchObject({ worktree: { path: "/wt/local-2" }, repos: [{ workspace: "/other/app", path: "/wt/other/app/local-2", branch: "nyxs/s" }] });
    expect(pc.trees.size).toBe(2);
    await until(() => pc.rested());
  });

  it("names the repository the cloud couldn't push, and leaves nothing here", async () => {
    await out();
    await until(() => pc.rested());
    await back();
    await until(() => expect(net.cloud.sessions.get("cloud-1")!.row.handoff).toBeTruthy());
    net.cloud.handed("cloud-1", { error: "denied", detail: "403", url: API });
    await until(() => expect(pc.failures).toMatchObject([{ kind: "in", code: "denied", url: API }]));
    expect([pc.trees.size, aliveThere()]).toEqual([0, ["cloud-1"]]);
  });
});

describe("bringing to this computer", () => {
  const HANDED = { branch: "nyxs/login-1", sha: "abc", left: 0, history: HISTORY };
  beforeEach(async () => {
    await pc.out();
    await until(() => expect(pc.moved.size).toBe(1));
    await until(() => pc.rested());
    net.cloud.event("cloud-1", "message", { message: messages[0] });
  });
  const asked = () => until(() => expect(net.cloud.sessions.get("cloud-1")!.row.handoff).toMatchObject({ device: "Casa" }));
  const row = () => net.cloud.sessions.get("cloud-1")!.row;

  it("brings the whole conversation and its branch, and the cloud's is over", async () => {
    await pc.back();
    await asked();
    expect(pc.crossings.of("cloud-1")).toMatchObject({ step: "saving" });
    expect(pc.brought).toEqual([]);
    net.cloud.handed("cloud-1", { ...HANDED, left: 1 });
    await until(() => expect(pc.brought).toHaveLength(1));
    expect(pc.brought[0]).toMatchObject({ from: "cloud-1", chat: { id: "local-2", title: "El login", workspace: "/code/app", worktree: { path: "/wt/local-2", branch: "nyxs/login-1" } } });
    expect(pc.brought[0].chat.messages).toEqual(messages);
    expect(row()).toMatchObject({ readOnly: "moved", movedTo: "Casa" });
    await until(() => pc.rested());
  });

  it("returns what the computer hadn't read", async () => {
    net.cloud.fetch("https://x/api/cloud/sessions/cloud-1/messages", { method: "POST", body: JSON.stringify({ id: "m9", text: "y esto", device: "Casa" }) });
    await until(() => expect(net.cloud.waiting("cloud-1")).toEqual(["m9"]));
    await pc.back();
    await asked();
    net.cloud.handed("cloud-1", HANDED);
    await until(() => expect(pc.brought[0]?.messages).toMatchObject([{ id: "m9", text: "y esto" }]));
  });

  it("isn't alive here until the server says so, also after closing Nyxs", async () => {
    net.cloud.loseAnswers = { match: /handoff\/done$/, times: 1000 };
    await pc.back();
    await asked();
    net.cloud.handed("cloud-1", HANDED);
    await until(() => expect(row().readOnly).toBe("moved"));
    expect(pc.alive.has("local-2")).toBe(false);
    pc.close();
    net.cloud.loseAnswers = null;
    await pc.open();
    await until(() => expect(pc.alive.has("local-2")).toBe(true));
    expect(aliveThere()).toEqual([]);
    await until(() => pc.rested());
  });

  it("is saved here however many tries it takes once it is this PC's", async () => {
    pc.arrivalFails = 3;
    await pc.back();
    await asked();
    net.cloud.handed("cloud-1", HANDED);
    await until(() => expect(pc.alive.has("local-2")).toBe(true));
    await until(() => pc.rested());
  });

  it("isn't lost when this PC can't write down that it is its own", async () => {
    await pc.back();
    await asked();
    let tries = 0;
    pc.diskFull = () => row().readOnly === "moved" && tries++ < 3;
    net.cloud.handed("cloud-1", HANDED);
    await until(() => expect(row().readOnly).toBe("moved"));
    await until(() => pc.rested());
    expect(pc.failures).toEqual([]);
    expect([pc.alive.has("local-2"), pc.trees.size]).toEqual([true, 1]);
  });

  it("leaves nothing here when the cloud went on meanwhile", async () => {
    await pc.back();
    await asked();
    net.cloud.down = true;
    net.cloud.cut();
    pc.close();
    // Nobody repeated it for too long.
    net.cloud.letGo(net.cloud.sessions.get("cloud-1")!, "h1");
    net.cloud.down = false;
    await pc.open();
    await until(() => expect(pc.failures).toMatchObject([{ kind: "in", detail: "moved_on" }]));
    expect(aliveThere()).toEqual(["cloud-1"]);
    expect([pc.alive.has("local-2"), pc.trees.size]).toEqual([false, 0]);
    pc.rested();
  });

  it.each(["rejected", "denied", "offline", "failed"])("stays there when the computer can't push: %s", async (error) => {
    await pc.back();
    await asked();
    net.cloud.handed("cloud-1", { error, detail: "what git said" });
    await until(() => expect(pc.failures).toMatchObject([{ kind: "in", code: error, detail: "what git said" }]));
    expect(aliveThere()).toEqual(["cloud-1"]);
    expect(row().handoff).toBeNull();
    pc.rested();
  });

  it("lets go of it when this PC can't have the files", async () => {
    pc.fetchFails = "couldn't fetch";
    await pc.back();
    await asked();
    net.cloud.handed("cloud-1", HANDED);
    await until(() => expect(pc.failures).toMatchObject([{ code: "fetch", detail: "couldn't fetch" }]));
    expect(row()).toMatchObject({ handoff: null });
    expect(aliveThere()).toEqual(["cloud-1"]);
    pc.rested();
  });

  it("can be cancelled until everything is here", async () => {
    await pc.back();
    await asked();
    pc.crossings.cancel("cloud-1");
    await until(() => pc.rested());
    expect(row().handoff).toBeNull();
    expect(pc.failures).toEqual([]);
    expect(aliveThere()).toEqual(["cloud-1"]);
  });

  it("says who is taking it already", async () => {
    await net.cloud.fetch("https://x/api/cloud/sessions/cloud-1/handoff", { method: "POST", body: JSON.stringify({ id: "other", device: "Trabajo" }) });
    await pc.back();
    await until(() => expect(pc.failures).toMatchObject([{ detail: "handing_off", device: "Trabajo" }]));
    expect(row().handoff).toMatchObject({ id: "other" });
    pc.rested();
  });

  it("is the only one left when somebody deleted the cloud's at the end", async () => {
    await pc.back();
    await asked();
    net.cloud.refuse.push({ match: /handoff\/done$/, answer: () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 }) });
    net.cloud.handed("cloud-1", HANDED);
    await until(() => expect(pc.alive.has("local-2")).toBe(true));
  });

  it("brings what the events tell when the conversation doesn't fit in a file, and no branch without a repository", async () => {
    await pc.back();
    await asked();
    net.cloud.handed("cloud-1", { left: 0 });
    await until(() => expect(pc.brought).toHaveLength(1));
    expect(pc.brought[0].chat.worktree).toBeUndefined();
    expect(pc.brought[0].chat.messages.map((m) => m.content)).toEqual(["hola"]);
  });

  it("has what the events tell when the account had no room for the whole conversation", async () => {
    await pc.back();
    await asked();
    net.cloud.refuse.push({ match: /GET .*\/files\//, answer: () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 }) });
    net.cloud.handed("cloud-1", HANDED);
    await until(() => expect(pc.brought[0]?.chat.messages.map((m) => m.content)).toEqual(["hola"]));
    expect(pc.brought[0].chat.worktree).toMatchObject({ branch: "nyxs/login-1" });
  });

  it("clones the repository first when this PC hasn't got it", async () => {
    await pc.back("h1", "local-2", "/code");
    await asked();
    net.cloud.handed("cloud-1", { ...HANDED, left: 2 });
    await until(() => expect(pc.brought).toHaveLength(1));
    expect(pc.clones).toEqual(["https://github.com/acme/app"]);
    expect(pc.brought[0]).toMatchObject({ left: 2, chat: { workspace: "/code/app" } });
    await until(() => pc.rested());
  });

  it("asks the cloud nothing when the clone fails, is given up or Nyxs closes meanwhile", async () => {
    pc.cloneFails = "Repository not found";
    await pc.back("h1", "local-2", "/code");
    await until(() => expect(pc.failures).toMatchObject([{ code: "fetch", detail: "Repository not found" }]));
    pc.holdClone = true;
    await pc.back("h2", "local-2", "/code");
    await until(() => expect(pc.crossings.of("cloud-1")).toMatchObject({ step: "cloning" }));
    pc.crossings.cancel("cloud-1");
    await until(() => pc.rested());
    await pc.back("h3", "local-2", "/code");
    await until(() => expect(pc.clones).toHaveLength(3));
    pc.close();
    await pc.open();
    await until(() => pc.rested());
    expect(net.cloud.requests.filter((r) => r.includes("handoff"))).toEqual([]);
    expect(pc.failures).toHaveLength(1);
  });

  it("goes and comes as many times as asked, with one alive each time", async () => {
    await pc.back();
    await asked();
    net.cloud.handed("cloud-1", HANDED);
    await until(() => expect(pc.alive.has("local-2")).toBe(true));
    await until(() => pc.rested());
    await pc.crossings.out({ id: "cloud-2", local: "local-2", workspace: "/code/app", home: "/code/app", session: { title: "El login", settings: {} } }, HISTORY);
    await until(() => expect(pc.moved.get("local-2")).toBe("cloud-2"));
    expect([aliveThere(), pc.alive.size]).toEqual([["cloud-2"], 0]);
  });
});
