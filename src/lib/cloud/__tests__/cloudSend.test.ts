import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendPayload } from "@/components/ui/claude-style-chat-input";
import type { CloudSendEnv } from "@/lib/cloud/cloudSend";
import type { CloudStart } from "@/lib/cloud/cloudPlace";
import type { Settings } from "@/lib/settings";
import { FakeCloud } from "./fakeCloud";

const back = vi.hoisted(() => ({
  cloud: null as unknown as FakeCloud,
  start: null as unknown as CloudStart | null,
  calls: [] as { cmd: string; args: Record<string, unknown> }[],
  carry: async () => {},
  hasBranch: true,
  keys: [] as string[],
  user: {} as object,
  apiUnsent: 0,
  apiFails: false,
}));
const API = "/code/api";
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (url: string, init: RequestInit) => back.cloud.fetch(url, init as never) }));
vi.mock("@/lib/auth", async (load) => ({ ...(await load<object>()), getToken: async () => "tok", checkSession: async () => {}, isSessionEnded: () => false }));
vi.mock("@/lib/gitErrors", () => ({ runGit: async (_cwd: string, args: string[]) => ({ code: 0, stdout: args.at(-1) === "user.name" ? "Ana\n" : "ana@acme.dev\n", stderr: "" }) }));
vi.mock("@/lib/settingsRuntime", async (load) => ({ ...(await load<object>()), getPerSourceSnapshot: () => ({ user: back.user }) }));
vi.mock("@/lib/ipc", async (load) => ({
  ...(await load<object>()),
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    back.calls.push({ cmd, args });
    if (cmd === "cloud_repo_start") return args.workspace === API ? { url: "https://github.com/acme/api", branch: "dev", unsent: back.apiUnsent, secrets: 0 } : back.start;
    if (cmd === "cloud_repo_carry") return args.workspace === API && back.apiFails ? Promise.reject(new Error("denied")) : back.carry();
    if (cmd === "cloud_repo_has_branch") return back.hasBranch;
    if (cmd === "cloud_repo_unsent_secrets") return back.keys;
    return null;
  },
}));
const storage = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });

const { cloudMessage, sendToCloudSession, startInCloud, cloudSessionSettings, refusedInCloud, wipBranch } = await import("@/lib/cloud/cloudSend");
const { setAddedRepos, setCloudChosen, setCloudRepo, setCarrying, isCarrying, resetCloudPlace } = await import("@/lib/cloud/cloudPlace");
const { CloudSessions } = await import("@/lib/cloud/cloudSessions");
const { cloudSessionsApi } = await import("@/lib/cloud/cloudSessionsApi");
const { cloudSessions, setCloudSessions, isCloudSession } = await import("@/lib/cloud/cloudAccount");

const WS = "/code/app";
const MODEL = { id: "anthropic:opus", apiModel: "opus", name: "Opus", description: "", provider: "anthropic" as const };
const LOCAL = { ...MODEL, id: "ollama:llama", provider: "ollama" as const };
const settings = {
  anthropic: { apiKey: "sk-secret", models: [MODEL, { ...MODEL, id: "anthropic:old" }], enabled: [MODEL.id] },
  ollama: { apiKey: "", models: [LOCAL], enabled: [LOCAL.id] },
} as unknown as Settings;
const payload = (message: string, over: Partial<SendPayload> = {}): SendPayload => ({ message, files: [], pastedContent: [], model: MODEL.id, isThinkingEnabled: false, ...over });

let store: InstanceType<typeof CloudSessions>;
let stop = () => {};
let env: CloudSendEnv;
const sent = () => back.cloud.asked("new-one", "message").map((a) => a.data);
const called = (cmd: string) => back.calls.filter((c) => c.cmd === cmd).map((c) => c.args);

beforeEach(async () => {
  back.cloud = new FakeCloud();
  back.start = { url: "https://github.com/acme/app", branch: "main", unsent: 0, secrets: 0 };
  back.calls = [];
  back.carry = async () => {};
  back.hasBranch = true;
  back.keys = [];
  back.user = {};
  back.apiUnsent = 0;
  back.apiFails = false;
  resetCloudPlace();
  setAddedRepos([]);
  setCloudChosen(true);
  store = new CloudSessions({ api: cloudSessionsApi, copies: { list: async () => [], read: async () => "", write: async () => {}, remove: async () => {} }, device: () => "Casa" });
  setCloudSessions(store);
  stop = store.start();
  await vi.waitFor(() => expect(store.getList().access).toBe("yes"));
  env = {
    settings,
    effectiveModel: MODEL.id,
    permissionMode: "acceptEdits",
    effort: "high",
    fileCommands: [],
    newId: () => "new-one",
    open: vi.fn(),
    close: vi.fn(),
    refill: vi.fn(),
    failed: vi.fn(),
    allowKeys: vi.fn(async () => true),
  };
});
afterEach(() => {
  stop();
  setCloudSessions(null);
});

describe("starting a session in the cloud", () => {
  it("sends the message as it was written, with what the turn needs and no key", async () => {
    back.user = { permissions: { deny: ["Bash(rm *)"], allow: ["Bash"] }, mcpServers: { x: { env: { T: "sk-mcp" } } }, env: { A: "sk-env" } };
    expect(await startInCloud(payload("Arregla el login", { pastedContent: [{ id: "p", content: "un log", timestamp: new Date() }] }), undefined, WS, env)).toBe(true);
    expect(env.open).toHaveBeenCalledWith("new-one");
    expect(sent()).toMatchObject([{ text: expect.stringMatching(/Arregla el login[\s\S]*un log/), model: { id: MODEL.id, provider: "anthropic" }, effort: "high", mode: "auto" }]);
    const made = back.cloud.sessions.get("new-one")!;
    expect(made.row).toMatchObject({ title: "Arregla el login", repo: { url: "https://github.com/acme/app", branch: "main" } });
    expect(made.settings).toMatchObject({ permissionMode: "auto", model: MODEL.id, git: { name: "Ana", email: "ana@acme.dev" }, nyxs: { permissions: { deny: ["Bash(rm *)"] } } });
    const text = JSON.stringify(made.settings);
    expect(text).not.toContain("sk-");
    // Only the models the user picks from.
    expect(text).not.toContain("anthropic:old");
    expect(called("cloud_repo_carry")).toEqual([]);
  });

  it("takes along the size to compact at, and each message the one of then", async () => {
    back.user = { claudeCodeCompactWindow: 400_000 } as never;
    await startInCloud(payload("uno"), undefined, WS, env);
    expect(back.cloud.sessions.get("new-one")!.settings).toMatchObject({ nyxs: { claudeCodeCompactWindow: 400_000 } });
    back.user = { claudeCodeCompactWindow: "auto" } as never;
    expect(await cloudMessage(payload("dos"), undefined, env)).toMatchObject({ compactWindow: "auto" });
    back.user = {};
    expect(await cloudMessage(payload("tres"), undefined, env)).not.toHaveProperty("compactWindow");
  });

  it("isn't for a session that works here", async () => {
    setCloudChosen(false);
    expect(await startInCloud(payload("x"), undefined, WS, env)).toBe(false);
    setCloudChosen(true);
    expect(await startInCloud(payload("x"), undefined, "ssh://casa/app", env)).toBe(false);
    expect(await sendToCloudSession(payload("x"), undefined, "a-local-one", env)).toBe(false);
    expect(back.cloud.requests.filter((r) => r.startsWith("POST"))).toEqual([]);
  });

  it("never falls back to this PC when the chat box said the cloud and the remote can't be read", async () => {
    back.start = null;
    const p = payload("x");
    expect(await startInCloud(p, undefined, WS, env)).toBe(true);
    expect(env.failed).toHaveBeenCalledWith({ kind: "refused", code: "no_remote" });
    expect(env.refill).toHaveBeenCalledWith(p, null);
    expect(back.cloud.sessions.size).toBe(0);
  });

  it("takes the changes along only when the user asked, in a branch of their own", async () => {
    back.start!.unsent = 2;
    await startInCloud(payload("uno"), undefined, WS, { ...env, newId: () => "first" });
    expect(called("cloud_repo_carry")).toEqual([]);
    setCarrying(WS, true);
    await startInCloud(payload("Añade el botón"), undefined, WS, env);
    const [{ branch }] = called("cloud_repo_carry") as { branch: string }[];
    expect(branch).toMatch(/^nyxs\/wip-anade-el-boton-[a-z0-9]{8}$/);
    expect(back.cloud.sessions.get("new-one")!.row.repo).toEqual({ url: "https://github.com/acme/app", branch });
    // For that session, not for the ones after.
    expect(isCarrying(WS)).toBe(false);
  });

  it("makes no session when the push fails: the message goes back and git's reason shows", async () => {
    back.start!.unsent = 2;
    setCarrying(WS, true);
    back.carry = () => Promise.reject(new Error("remote: Permission to acme/app.git denied"));
    const p = payload("hola");
    await startInCloud(p, undefined, WS, env);
    expect(env.failed).toHaveBeenCalledWith({ kind: "carry", message: "remote: Permission to acme/app.git denied", url: "https://github.com/acme/app" });
    expect(env.refill).toHaveBeenCalledWith(p, null);
    expect(env.close).toHaveBeenCalledWith("new-one");
    expect(isCloudSession("new-one")).toBe(false);
    expect(back.cloud.sessions.size).toBe(0);
    expect(called("cloud_repo_uncarry")).toEqual([]);
    expect(isCarrying(WS)).toBe(true);
  });

  it("asks before the user's commits take files with keys to the repository", async () => {
    back.start!.unsent = 2;
    back.keys = ["config/prod.pem"];
    setCarrying(WS, true);
    const p = payload("hola");
    await startInCloud(p, undefined, WS, { ...env, allowKeys: async () => false });
    expect(env.refill).toHaveBeenCalledWith(p, null);
    expect([called("cloud_repo_carry"), back.cloud.sessions.size, isCarrying(WS)]).toEqual([[], 0, true]);
    await startInCloud(p, undefined, WS, env);
    expect(env.allowKeys).toHaveBeenCalledWith(["config/prod.pem"], "https://github.com/acme/app");
    expect(called("cloud_repo_carry")).toMatchObject([{ allowed: ["config/prod.pem"] }]);
    expect(back.cloud.sessions.size).toBe(1);
  });

  it("takes its branch back when the server refuses the session", async () => {
    back.start!.unsent = 2;
    setCarrying(WS, true);
    back.cloud.refuse.push({ match: /^POST/, answer: () => new Response(JSON.stringify({ error: "daily_limit", limit: 300 }), { status: 429 }) });
    await startInCloud(payload("hola"), undefined, WS, env);
    expect(env.failed).toHaveBeenCalledWith({ kind: "refused", code: "daily_limit", limit: 300 });
    expect(called("cloud_repo_uncarry")).toEqual([{ workspace: WS, branch: (called("cloud_repo_carry")[0] as { branch: string }).branch }]);
  });

  it("starts from the default branch when this one was deleted there", async () => {
    back.hasBranch = false;
    await startInCloud(payload("hola"), undefined, WS, env);
    expect(back.cloud.sessions.get("new-one")!.row.repo).toEqual({ url: "https://github.com/acme/app" });
  });

  it("doesn't send to a model the cloud hasn't", async () => {
    const p = payload("hola", { model: LOCAL.id });
    expect(await startInCloud(p, undefined, WS, env)).toBe(true);
    expect(env.refill).toHaveBeenCalledWith(p, null);
    expect(env.failed).toHaveBeenCalledWith({ kind: "model", provider: "ollama" });
    expect(back.cloud.sessions.size).toBe(0);
  });

  it("can't start with a goal there", async () => {
    expect(await refusedInCloud("goal", WS, env)).toBe(true);
    expect(env.failed).toHaveBeenCalledWith({ kind: "command", name: "goal" });
    expect(await refusedInCloud("settings", WS, env)).toBe(false);
    setCloudChosen(false);
    expect(await refusedInCloud("goal", WS, env)).toBe(false);
  });
});

describe("with several repositories", () => {
  const WEB = "https://github.com/acme/web";
  it("starts each one where it is, with the changes of the ones the user asked for", async () => {
    // The main one, by another address, is there once.
    setAddedRepos([{ url: "https://github.com/acme/api", folder: API }, { url: WEB }, { url: "git@github.com:acme/app.git" }]);
    await startInCloud(payload("hola"), undefined, WS, { ...env, newId: () => "first" });
    expect(back.cloud.sessions.get("first")!.row).toMatchObject({ repo: { url: "https://github.com/acme/app", branch: "main" }, repos: [{ url: "https://github.com/acme/api", branch: "dev" }, { url: WEB }] });
    back.start!.unsent = 2;
    back.apiUnsent = 1;
    setCarrying(API, true);
    await startInCloud(payload("hola"), undefined, WS, env);
    const [gone] = called("cloud_repo_carry") as { workspace: string; branch: string }[];
    expect(gone.workspace).toBe(API);
    expect(back.cloud.sessions.get("new-one")!.row).toMatchObject({ repo: { branch: "main" }, repos: [{ url: "https://github.com/acme/api", branch: gone.branch }, { url: WEB }] });
    expect(isCarrying(API)).toBe(false);
  });

  it("takes back the branch of one when another can't go", async () => {
    setAddedRepos([{ url: "https://github.com/acme/api", folder: API }]);
    back.start!.unsent = back.apiUnsent = 1;
    back.apiFails = true;
    for (const ws of [WS, API]) setCarrying(ws, true);
    await startInCloud(payload("hola"), undefined, WS, env);
    expect(env.failed).toHaveBeenCalledWith({ kind: "carry", message: "denied", url: "https://github.com/acme/api" });
    expect(called("cloud_repo_uncarry").map((c) => c.workspace)).toEqual([WS]);
    expect(back.cloud.sessions.size).toBe(0);
    expect([isCarrying(WS), isCarrying(API)]).toEqual([true, true]);
  });
});

describe("without a folder", () => {
  it("starts from scratch, with no repository and without looking at any folder", async () => {
    for (const none of [null, "C:/home/.nyxs/scratch/scratch-2026-12-19-3fa2b1"]) {
      back.cloud.sessions.clear();
      expect(await startInCloud(payload("Compara precios"), undefined, none, { ...env, newId: () => `new-${none}` })).toBe(true);
      const [made] = back.cloud.sessions.values();
      expect(made.row).toMatchObject({ title: "Compara precios", repo: null });
      expect(made.settings).not.toHaveProperty("folder");
    }
    expect(back.calls.filter((c) => c.cmd.startsWith("cloud_repo"))).toEqual([]);
  });

  it("starts from the chosen repository's default branch when this PC doesn't have it", async () => {
    setCloudRepo("https://github.com/acme/api");
    await startInCloud(payload("hola"), undefined, null, env);
    expect(back.cloud.sessions.get("new-one")!.row.repo).toEqual({ url: "https://github.com/acme/api" });
    // An open folder goes before it.
    await startInCloud(payload("hola"), undefined, WS, { ...env, newId: () => "other" });
    expect(back.cloud.sessions.get("other")!.row.repo).toMatchObject({ url: "https://github.com/acme/app" });
  });

  it("works here when that is what was chosen", async () => {
    setCloudChosen(false);
    expect(await startInCloud(payload("hola"), undefined, null, env)).toBe(false);
  });
});

describe("in a folder of the cloud's computer", () => {
  const FOLDER = "cloud://home/nyxs/app";
  beforeEach(() => setCloudChosen(false));

  it("starts there whatever was chosen, without reading the folder, with the name it's given", async () => {
    expect(await startInCloud(payload("hola"), undefined, FOLDER, { ...env, title: "Revisión diaria" })).toBe(true);
    const made = back.cloud.sessions.get("new-one")!;
    expect(made.settings).toMatchObject({ folder: "/home/nyxs/app" });
    expect(made.row).toMatchObject({ title: "Revisión diaria" });
    expect(made.row.repo).toBeFalsy();
    expect(back.calls.filter((c) => c.cmd.startsWith("cloud_repo"))).toEqual([]);
  });

  it("says why it doesn't start, and never leaves it to this PC", async () => {
    const p = payload("hola", { model: LOCAL.id });
    expect(await startInCloud(p, undefined, FOLDER, env)).toBe(true);
    expect(env.failed).toHaveBeenCalledWith({ kind: "model", provider: "ollama" });
    expect(env.refill).toHaveBeenCalledWith(p, null);
    stop();
    back.cloud.everything = () => new Response(JSON.stringify({ error: "not_allowed" }), { status: 403 });
    setCloudSessions(new CloudSessions({ api: cloudSessionsApi, copies: { list: async () => [], read: async () => "", write: async () => {}, remove: async () => {} }, device: () => "Casa" }));
    stop = cloudSessions().start();
    await vi.waitFor(() => expect(cloudSessions().getList().access).toBe("no"));
    expect(await startInCloud(payload("hola"), undefined, FOLDER, env)).toBe(true);
    expect(env.failed).toHaveBeenLastCalledWith({ kind: "refused", code: "cloud_disabled" });
    expect(back.cloud.sessions.size).toBe(0);
  });

  it("refuses the commands that need a conversation here", async () => {
    for (const name of ["resume", "compact", "goal"]) expect(await refusedInCloud(name, FOLDER, env)).toBe(true);
    expect(await refusedInCloud("settings", FOLDER, env)).toBe(false);
  });
});

describe("writing to one", () => {
  beforeEach(() => startInCloud(payload("hola"), undefined, WS, env).then(() => undefined));

  it("sends commands as they were typed, and keeps the app's", async () => {
    await sendToCloudSession(payload("Create a git commit…"), "/commit solo los tests", "new-one", env);
    expect(sent().at(-1)).toMatchObject({ text: "/commit solo los tests" });
    const own = { name: "saluda", source: "user" as const, description: "", body: "Di hola a $ARGUMENTS", path: "" };
    await sendToCloudSession(payload("/saluda Ana"), undefined, "new-one", { ...env, fileCommands: [own] });
    expect(sent().at(-1)!.text).toContain("Di hola a Ana");
    await sendToCloudSession(payload("/saluda Ana"), undefined, "new-one", { ...env, fileCommands: [{ ...own, source: "project" }] });
    expect(sent().at(-1)!.text).toBe("/saluda Ana");
    expect(await sendToCloudSession(payload("/settings"), undefined, "new-one", env)).toBe(false);
    const n = sent().length;
    expect(await sendToCloudSession(payload("/compact"), undefined, "new-one", env)).toBe(true);
    expect(env.failed).toHaveBeenCalledWith({ kind: "command", name: "compact" });
    expect(sent()).toHaveLength(n);
  });

  it("sends the files whole, and not more than fit", async () => {
    const file = (name: string, size: number) => ({ id: name, file: new File([new Uint8Array(size)], name, { type: "image/png" }), type: "image/png", preview: null, uploadStatus: "complete" });
    await sendToCloudSession(payload("", { files: [file("a.png", 5)] }), undefined, "new-one", env);
    expect(sent().at(-1)).toMatchObject({ text: "", files: [{ name: "a.png", type: "image/png", size: 5 }] });
    const n = sent().length;
    const many = payload("x", { files: Array.from({ length: 11 }, (_, i) => file(`${i}.png`, 1)) });
    await sendToCloudSession(many, undefined, "new-one", env);
    expect(env.failed).toHaveBeenCalledWith(expect.objectContaining({ code: "files_too_large" }));
    expect(env.refill).toHaveBeenCalledWith(many, "new-one");
    expect(sent()).toHaveLength(n);
  });

  it("is still the cloud's once deleted: nothing runs here for it", async () => {
    store.remove("new-one");
    const p = payload("sigue");
    expect(await sendToCloudSession(p, undefined, "new-one", env)).toBe(true);
    // To the box of a new one: that session's can't be opened any more.
    expect(env.refill).toHaveBeenCalledWith(p, null);
  });
});

describe("what travels with it", () => {
  it("fits, with the chosen model's provider if not all of them do", async () => {
    const big = { ...settings, openai: { apiKey: "", enabled: Array.from({ length: 900 }, (_, i) => `openai:${i}`), models: Array.from({ length: 900 }, (_, i) => ({ ...MODEL, id: `openai:${i}`, description: "x".repeat(300) })) } } as unknown as Settings;
    const out = await cloudSessionSettings({ settings: big, permissionMode: "plan" }, { id: MODEL.id, provider: "anthropic" }, WS);
    expect(Object.keys(out.providers as object)).toEqual(["anthropic"]);
    expect(out.permissionMode).toBe("plan");
  });
  it("names a branch from any title", () => {
    expect(wipBranch("¿Qué tal? — Añade MÁS cosas a la página principal", "ab12")).toBe("nyxs/wip-que-tal-anade-mas-cosas-a-la-p-ab12");
    expect(wipBranch("日本語", "ab12")).toBe("nyxs/wip-session-ab12");
  });
});
