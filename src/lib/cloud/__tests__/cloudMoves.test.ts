import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SetStateAction } from "react";
import type { ConfirmOptions } from "@/components/ConfirmDialog";
import type { ChatMessage } from "@/components/Message";
import type { SendPayload } from "@/components/ui/claude-style-chat-input";
import type { Chat } from "@/lib/chatStore";
import type { MovesEnv } from "@/lib/cloud/cloudMoves";
import type { CloudStart } from "@/lib/cloud/cloudPlace";
import type { SessionSummary } from "@/lib/sessionStorage";
import { FakeCloud } from "./fakeCloud";

const SCRATCH = "C:/home/.nyxs/scratch/scratch-2026-12-19-3fa2b1";
const back = vi.hoisted(() => ({
  cloud: null as unknown as FakeCloud,
  files: new Map<string, string>(),
  start: {} as Record<string, unknown>,
  calls: [] as { cmd: string; args: Record<string, unknown> }[],
  saved: new Map<string, { workspace: string; chat: unknown }>(),
  metas: new Map<string, Record<string, unknown>>(),
  picked: null as string | null,
  keys: [] as string[],
  trees: [] as string[],
}));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (url: string, init: RequestInit) => back.cloud.fetch(url, init as never) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => back.picked }));
vi.mock("@/lib/auth", async (load) => ({ ...(await load<object>()), getToken: async () => "tok", checkSession: async () => {}, isSessionEnded: () => false }));
vi.mock("@/lib/gitErrors", () => ({ runGit: async (_dir: string, args: string[]) => ({ code: 0, stdout: args[0] === "rev-parse" ? "abc\n" : "", stderr: "" }) }));
vi.mock("@/lib/ipc", async (load) => ({
  ...(await load<object>()),
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    back.calls.push({ cmd, args });
    if (cmd === "cloud_repo_start") return back.start[args.workspace as string] ?? null;
    if (cmd === "cloud_repo_has_branch") return true;
    if (cmd === "cloud_repo_unsent_secrets") return back.keys;
    if (cmd === "cloud_repo_bring") return { branch: args.branch, base: `origin/${args.branch as string}` };
    if (cmd === "cloud_repo_clone") return `${args.parent as string}/app`;
    if (cmd === "nyxs_scratch_new") return SCRATCH;
    if (cmd === "nyxs_chat_image_bytes") return new Uint8Array([1, 2, 3]).buffer;
    if (cmd === "nyxs_generated_image_save") return "C:\\Users\\Ana López\\pic (1).png";
    return null;
  },
}));
vi.mock("@/lib/cloud/cloudCopies", async (load) => ({
  ...(await load<object>()),
  cloudCopies: {
    list: async () => [...back.files.keys()],
    read: async (n: string) => back.files.get(n) ?? "",
    write: async (n: string, t: string) => void back.files.set(n, t),
    remove: async (n: string) => void back.files.delete(n),
  },
}));
vi.mock("@/lib/worktree", () => ({
  createSessionWorktree: async (_ws: string, id: string, branch: string) => {
    back.trees.push(id);
    return { path: `/wt/${id}`, branch };
  },
  removeSessionWorktree: async () => {},
}));
vi.mock("@/lib/sessionStorage", () => ({
  saveSession: async (workspace: string, chat: Chat) => void back.saved.set(chat.id, { workspace, chat }),
  patchSessionMeta: async (_ws: string, id: string, patch: object) => void back.metas.set(id, { ...back.metas.get(id), ...patch }),
  setSessionArchived: async (_ws: string, id: string, archived: boolean) => void back.metas.set(id, { ...back.metas.get(id), archived }),
}));
vi.mock("@/lib/sessionActions", () => ({
  chatOf: async (id: string, _ws: string, env: { liveChats: () => Chat[] }) => env.liveChats().find((c) => c.id === id) ?? null,
  endChatAgent: (id: string, env: { abortTurn: (id: string) => void; streaming: (id: string) => boolean }) => env.streaming(id) && env.abortTurn(id),
}));
const storage = new Map<string, string>();
const local = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) };
vi.stubGlobal("localStorage", local);
vi.stubGlobal("sessionStorage", local);

const { bringHere, continueInCloud, resetMoves, startMoves } = await import("@/lib/cloud/cloudMoves");
const { isAway } = await import("@/lib/cloud/away");
const { CloudSessions } = await import("@/lib/cloud/cloudSessions");
const { cloudSessionsApi } = await import("@/lib/cloud/cloudSessionsApi");
const { setCloudSessions } = await import("@/lib/cloud/cloudAccount");
const { loadDraft, saveDraft } = await import("@/components/ui/chat-input/storage");
const { returnUnmade } = await import("@/lib/cloud/returned");
const { sessionFolders, setSessionFolders } = await import("@/lib/sessionFolders");
const { exportHistory } = await import("@/lib/cloud/sessionHistory");
const { getTranslations } = await import("@/lib/i18n");

const tr = getTranslations("en-US");
const t = tr.cloudSessions;
const WS = "/code/app";
const REPO = "https://github.com/acme/app";
const START: CloudStart = { url: REPO, branch: "main", unsent: 0, secrets: 0 };
const until = (check: () => void) => vi.waitFor(check, { timeout: 4000, interval: 5 });
const messages: ChatMessage[] = [
  { id: "u1", role: "user", content: "hola" },
  { id: "a1", role: "assistant", content: "Mira: ![captura](shots/a.png)" },
];
const payload = (message: string): SendPayload => ({ message, files: [], pastedContent: [], model: "", isThinkingEnabled: false });

/** The app, as far as a passage sees it. */
let app: { chats: Chat[]; sessions: SessionSummary[]; activeId: string | null; asked: ConfirmOptions[]; answers: (boolean | "other")[]; streaming: Set<string>; queued: SendPayload[]; stopped: string[]; folders: Map<string, string> };
let store: InstanceType<typeof CloudSessions>;
let stop = () => {};
let n = 0;
/** How many times Settings opened on the cloud's GitHub token. */
let tokens = 0;
let tokenFor: string | undefined;

const env = (): MovesEnv =>
  ({
    actions: {
      t: tr,
      workspace: WS,
      sessions: app.sessions,
      chats: app.chats,
      liveChats: () => app.chats,
      activeId: app.activeId,
      confirm: async (o: ConfirmOptions) => {
        app.asked.push(o);
        const answer = app.answers.shift() ?? true;
        if (answer !== "other") return answer;
        o.alternative!.onClick();
        return false;
      },
      setChats: (a: SetStateAction<Chat[]>) => void (app.chats = typeof a === "function" ? a(app.chats) : a),
      refreshSessions: () => {},
      hydrated: new Set<string>(),
      streaming: (id: string) => app.streaming.has(id),
      abortTurn: (id: string) => {
        app.stopped.push(id);
        app.streaming.delete(id);
      },
    },
    send: { settings: { anthropic: { models: [], enabled: [] } }, effectiveModel: "", permissionMode: "auto", newId: () => `new-${++n}` },
    turnEnded: async () => {},
    takeQueued: () => app.queued.splice(0),
    open: (id: string) => void (app.activeId = id),
    folderOf: (key: string) => app.folders.get(key),
    openFolder: async () => true,
    addGithubToken: (url?: string) => void ((tokenFor = url), tokens++),
  }) as unknown as MovesEnv;

async function openApp(): Promise<void> {
  store = new CloudSessions({ api: cloudSessionsApi, copies: { list: async () => [], read: async () => "", write: async () => {}, remove: async () => {} }, device: () => "Casa", times: { retryMin: 5, retryMax: 10 } });
  setCloudSessions(store);
  stop = store.start();
  await until(() => expect(store.getList().access).toBe("yes"));
  startMoves(env);
}

beforeEach(async () => {
  back.cloud = new FakeCloud();
  back.files.clear();
  back.saved.clear();
  back.metas.clear();
  back.calls = [];
  back.trees = [];
  back.picked = null;
  back.keys = [];
  back.start = { [WS]: { ...START } };
  storage.clear();
  n = 0;
  app = {
    chats: [{ id: "local-1", title: "El login", workspace: WS, messages }],
    sessions: [{ id: "local-1", title: "El login", workspace: WS, createdAt: 0, modifiedAt: 0, messageCount: 2 }],
    activeId: "local-1",
    asked: [],
    answers: [],
    streaming: new Set(),
    queued: [],
    stopped: [],
    folders: new Map([["github.com/acme/app", WS]]),
  };
  for (const id of ["local-1", "new-1", "s1"]) saveDraft(id, { message: "", files: [], pastedContent: [], elements: [] });
  await openApp();
});
afterEach(() => {
  resetMoves();
  stop();
  setCloudSessions(null);
});

describe("continuing in the cloud", () => {
  it("stops what it does, leaves with its pictures and opens the new one where it was", async () => {
    back.start[WS] = { ...START, unsent: 2, secrets: 1 };
    app.streaming.add("local-1");
    app.queued = [payload("uno"), payload("dos")];
    saveDraft("local-1", { message: "a medias", files: [], pastedContent: [], elements: [] });
    const going = continueInCloud("local-1");
    await until(() => expect(app.asked).toHaveLength(1));
    const { title, message } = app.asked[0];
    expect(title).toBe(t.toCloudAsk);
    expect(message).toContain("2 files");
    expect(message).toContain(t.secretsOne);
    expect(message).toContain(t.toCloudStops);
    await going;
    expect(app.stopped).toEqual(["local-1"]);
    await until(() => expect(app.activeId).toBe("new-1"));
    const kept = back.cloud.sessions.get("new-1")!;
    expect(kept.row).toMatchObject({ title: "El login", repo: { url: REPO, branch: expect.stringMatching(/^nyxs\/wip-el-login-/) } });
    expect(JSON.parse(kept.history!)).toMatchObject({ from: WS, chat: { messages }, images: { "shots/a.png": { name: "a.png", mime: "image/png", data: "AQID" } } });
    // The local one is over: kept to read, out of Recents, and nothing runs in it.
    expect(back.metas.get("local-1")).toEqual({ cloudLink: { to: "new-1" }, archived: true });
    expect(app.chats[0].cloudLink).toEqual({ to: "new-1" });
    expect(isAway("local-1", app.chats[0].cloudLink)).toBe(true);
    // What was waiting goes along, for the user to send.
    expect(loadDraft("new-1")?.message).toBe("uno\n\ndos\n\na medias");
    expect(loadDraft("local-1")).toBeNull();
  });

  it("takes along the folders it was given that have a repository, with their changes", async () => {
    back.start[WS] = START;
    back.start["/code/api"] = { ...START, url: "https://github.com/acme/api", unsent: 3 };
    back.start["/code/app-copy"] = START;
    setSessionFolders("local-1", ["/code/notes", "/code/api", "/code/app-copy"]);
    await continueInCloud("local-1");
    expect(app.asked[0].message).toContain("3 files");
    await until(() => expect(app.activeId).toMatch(/^new-/));
    const [kept] = back.cloud.sessions.values();
    expect(kept.row).toMatchObject({ repo: { url: REPO, branch: "main" }, repos: [{ url: "https://github.com/acme/api", branch: expect.stringMatching(/^nyxs\/wip-el-login-/) }] });
    expect(back.calls.filter((c) => c.cmd === "cloud_repo_carry").map((c) => c.args.workspace)).toEqual(["/code/api"]);
    setSessionFolders("local-1", []);
  });

  it("changes nothing when the user says no, or there is no remote", async () => {
    app.answers = [false];
    await continueInCloud("local-1");
    back.start = {};
    await continueInCloud("local-1");
    expect(app.asked.map((a) => a.title)).toEqual([t.toCloudAsk, t.toCloudFailed]);
    expect(app.asked[1].message).toContain(t.noRemote);
    expect(back.cloud.sessions.size).toBe(0);
    expect(isAway("local-1", undefined)).toBe(false);
  });

  it("asks before its commits take files with keys to the remote", async () => {
    back.start[WS] = { ...START, unsent: 1 };
    back.keys = ["config/prod.pem"];
    app.answers = [true, false];
    await continueInCloud("local-1");
    expect(app.asked[1]).toMatchObject({ title: t.keysAsk, detail: "config/prod.pem", message: expect.stringContaining("acme/app") });
    expect(back.calls.some((c) => c.cmd === "cloud_repo_carry")).toBe(false);
    expect(isAway("local-1", undefined)).toBe(false);
    app.asked = [];
    await continueInCloud("local-1");
    await until(() => expect(app.activeId).toBe("new-1"));
    // Asked once for the same files.
    expect(app.asked).toHaveLength(2);
    expect(back.calls.find((c) => c.cmd === "cloud_repo_carry")!.args.allowed).toEqual(["config/prod.pem"]);
  });

  it("goes on here when the server doesn't take it, and says why", async () => {
    back.cloud.refuse.push({ match: /import$/, answer: () => new Response(JSON.stringify({ error: "history_too_large" }), { status: 413 }) });
    await continueInCloud("local-1");
    await until(() => expect(app.asked).toHaveLength(2));
    expect(app.asked[1]).toMatchObject({ title: t.toCloudFailed, message: `${t.tooLong} ${t.stillThere}` });
    expect([app.activeId, isAway("local-1", app.chats[0].cloudLink), back.metas.size]).toEqual(["local-1", false, 0]);
  });

  it("lets nothing run in it while nobody knows, also right after opening Nyxs", async () => {
    back.cloud.loseAnswers = { match: /import$/, times: 1000 };
    await continueInCloud("local-1");
    expect(isAway("local-1", undefined)).toBe(true);
    resetMoves();
    startMoves(env);
    expect(await isAway("local-1", undefined)).toBe(true);
    expect(await isAway("another", undefined)).toBe(false);
  });
});

describe("a session Nyxs closed before making", () => {
  it("leaves its messages in the box of its folder, in order, and no branch behind", async () => {
    const from = { workspace: "/code/other", branch: "nyxs/wip-x" };
    const file = { id: "f", name: "nota.txt", type: "text/plain", data: btoa("hola") };
    returnUnmade([{ from, message: { id: "m1", text: "uno", files: [file] } }, { from, message: { id: "m2", text: "dos" } }]);
    const draft = loadDraft("new:/code/other")!;
    expect(draft.message).toBe("uno\n\ndos");
    expect(await draft.files[0].file.text()).toBe("hola");
    expect(back.calls.filter((c) => c.cmd === "cloud_repo_uncarry").map((c) => c.args)).toEqual([{ workspace: "/code/other", branch: "nyxs/wip-x" }]);
  });
});

describe("bringing to this computer", () => {
  const history = exportHistory({ id: "x", title: "El login", messages }, { "shots/a.png": { name: "a.png", mime: "image/png", data: "AQID" } });
  const hand = async (more: object = {}) => {
    await until(() => expect(back.cloud.sessions.get("s1")!.row.handoff).toBeTruthy());
    back.cloud.handed("s1", { branch: "nyxs/login", sha: "abc", left: 0, history, ...more });
  };
  const make = async (repo: object | null = { url: REPO }) => {
    await store.create({ id: "s1", title: "El login", settings: {}, ...(repo ? { repo } : {}) } as never, { id: "m1", text: "hola" });
    back.cloud.take("s1", "m1");
    await until(() => expect(store.getList().rows[0]?.rev).toBeGreaterThan(0));
    app.activeId = "s1";
  };

  it("opens it here in its own copy, with the pictures in this PC and what wasn't read in the box", async () => {
    await make();
    await store.send("s1", { id: "m2", text: "y esto" });
    await bringHere("s1");
    expect(app.asked[0]).toMatchObject({ title: t.bringAsk, message: t.bringDesc });
    await hand({ left: 2 });
    await until(() => expect(app.activeId).toBe("new-1"));
    const { workspace, chat } = back.saved.get("new-1") as { workspace: string; chat: Chat };
    expect(workspace).toBe(WS);
    expect(chat).toMatchObject({ title: "El login", worktree: { path: "/wt/new-1", branch: "nyxs/login" }, cloudLink: { from: "s1" } });
    expect(chat.messages[1].content).toBe("Mira: ![captura](C:/Users/Ana%20L%C3%B3pez/pic%20%281%29.png)");
    expect(loadDraft("new-1")?.message).toBe("y esto");
    await until(() => expect(back.cloud.sessions.get("s1")!.row).toMatchObject({ readOnly: "moved", archived: true }));
    await until(() => expect(app.asked.at(-1)).toMatchObject({ title: t.leftTitle, message: t.leftMany.replace("{n}", "2") }));
    expect(isAway("new-1", chat.cloudLink)).toBe(false);
  });

  it("comes with its other repositories, as folders of the session", async () => {
    const api = "https://github.com/acme/api";
    await store.create({ id: "s1", title: "El login", settings: {}, repo: { url: REPO }, repos: [{ url: api }] }, { id: "m1", text: "hola" });
    back.cloud.take("s1", "m1");
    await until(() => expect(store.getList().rows[0]?.rev).toBeGreaterThan(0));
    app.folders.set("github.com/acme/api", "/code/api");
    await bringHere("s1");
    await hand({ repos: [{ url: api, branch: "nyxs/login", sha: "abc" }] });
    await until(() => expect(back.saved.size).toBe(1));
    const [[id, { chat }]] = back.saved as Map<string, { chat: Chat }>;
    expect(chat.repos).toMatchObject([{ url: api, workspace: "/code/api", branch: "nyxs/login" }]);
    expect(sessionFolders(id)).toEqual([chat.repos![0].path]);
    expect(back.calls.filter((c) => c.cmd === "cloud_repo_bring").map((c) => c.args.workspace)).toEqual([WS, "/code/api"]);
  });

  it("asks where the repository is, and clones it or says that folder isn't it", async () => {
    await make();
    app.folders.clear();
    back.picked = "/other";
    back.start["/other"] = { ...START, url: "https://github.com/acme/web" };
    await bringHere("s1");
    expect(app.asked.map((a) => a.title)).toEqual([t.bringAsk, t.whereRepo.replace("{repo}", "acme/app"), t.wrongFolder.replace("{repo}", "acme/app")]);
    expect(back.cloud.sessions.get("s1")!.row.handoff).toBeFalsy();
    back.picked = "/code";
    app.answers = [true, "other"];
    await bringHere("s1");
    await hand();
    await until(() => expect(back.saved.size).toBe(1));
    expect([...back.saved.values()][0].workspace).toBe("/code/app");
    expect(back.calls.find((c) => c.cmd === "cloud_repo_clone")?.args).toEqual({ url: REPO, parent: "/code" });
  });

  it("says before that only the conversation comes without a repository", async () => {
    await make(null);
    await bringHere("s1");
    expect(app.asked[0].message).toBe(t.bringNoRepo);
    await hand({ branch: undefined, sha: undefined });
    await until(() => expect(back.saved.size).toBe(1));
    expect(back.trees).toEqual([]);
    // Not in the project that is open: it has none.
    expect([...back.saved.values()][0].workspace).toBe(SCRATCH);
  });

  it("knows the repository of a folder that was there already from its conversation", async () => {
    await make(null);
    back.cloud.event("s1", "chat", { set: { worktree: { path: "/home/nyxs/wt", branch: "nyxs/s1", remote: REPO } } });
    const wakes = back.cloud.wakes;
    app.answers = [false];
    await bringHere("s1");
    expect(app.asked[0].message).toBe(t.bringDesc);
    expect(back.cloud.wakes).toBe(wakes);
  });

  it("names the files with keys that its branch would take to the remote, and goes on only if asked", async () => {
    await make();
    await bringHere("s1");
    const handoff = () => back.cloud.sessions.get("s1")!.row.handoff;
    await until(() => expect(handoff()).toBeTruthy());
    const first = handoff()!.id;
    back.cloud.handed("s1", { error: "secrets_committed", files: [".env", "config/prod.pem"], total: 5 });
    await until(() => expect(app.asked).toHaveLength(2));
    expect(app.asked[1]).toMatchObject({ confirmLabel: t.bringAnyway, detail: ".env\nconfig/prod.pem\n+3", message: expect.stringContaining("acme/app") });
    await until(() => expect(handoff()?.id).not.toBe(first));
    await hand();
    await until(() => expect(app.activeId).toMatch(/^new-/));
    expect(back.cloud.bodies.filter((b) => b.path.endsWith("/handoff")).map((b) => b.body.allowSecrets)).toEqual([undefined, true]);
  });

  it("stays in the cloud when its computer can't push", async () => {
    await make();
    await bringHere("s1");
    await until(() => expect(back.cloud.sessions.get("s1")!.row.handoff).toBeTruthy());
    tokens = 0;
    back.cloud.handed("s1", { error: "denied", detail: "403" });
    await until(() => expect(app.asked).toHaveLength(2));
    expect(app.asked[1]).toMatchObject({ title: t.bringFailed, message: `${t.cloudDenied.replace("{repo}", "acme/app")} ${t.stillThere}`, detail: "403", confirmLabel: tr.cloud.addToken });
    await until(() => expect(tokens).toBe(1));
    expect(tokenFor).toMatch(/^https:\/\/github\.com\/acme\/app/);
    expect([app.activeId, back.saved.size]).toEqual(["s1", 0]);
  });
});
