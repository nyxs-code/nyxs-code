// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CloudOpenSession, CloudWaiting } from "@/lib/cloud/cloudSessions";
import type { CloudStart } from "@/lib/cloud/cloudPlace";
import type { SessionMenuTarget } from "@/components/sidebar/SessionMenu";
import { FakeCloud } from "@/lib/cloud/__tests__/fakeCloud";

const back = vi.hoisted(() => ({
  cloud: null as unknown as FakeCloud,
  start: null as unknown as CloudStart | null,
  items: [] as { key: string }[] | null,
  ended: false,
  /** What a clone without an account would get. */
  repo: 200,
}));
vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: async (url: string, init: RequestInit) => (url.startsWith("https://github.com/") ? new Response("", { status: back.repo }) : back.cloud.fetch(url, init as never)),
}));
vi.mock("@/lib/auth", async (load) => ({ ...(await load<object>()), getToken: async () => "tok", checkSession: async () => {}, isSessionEnded: () => back.ended }));
vi.mock("@/lib/ipc", async (load) => ({
  ...(await load<object>()),
  invoke: async (cmd: string, args: { workspace?: string; folders?: string[] }) => (cmd === "cloud_repo_start" ? back.start && (args.workspace === "/code/api" ? { ...back.start, url: "https://github.com/acme/api" } : back.start) : cmd === "worktree_supported" ? true : cmd === "git_remote_urls" ? args.folders!.map((f) => `https://github.com/acme/${f.split("/").at(-1)}`) : null),
}));
vi.mock("@/lib/cloud/useCloudSync", () => ({ useCloudSyncState: () => ({ items: back.items, ledger: { pending: {} } }) }));
vi.mock("@/lib/cloud/deviceName", async (load) => ({ ...(await load<object>()), deviceName: () => "Casa", useDeviceName: () => "Casa" }));
vi.mock("@/lib/fsWatch", async (load) => ({ ...(await load<object>()), subscribeSourceChange: () => () => {} }));

const { WorkspaceChips, LockedMachineChip } = await import("@/components/ui/chat-input/WorkspaceChips");
const { SessionRepos } = await import("@/components/ui/chat-input/SessionRepos");
const { SessionMenu } = await import("@/components/sidebar/SessionMenu");
const { CloudStartNotices } = await import("@/components/cloud/CloudStartNotices");
const { CloudTail } = await import("@/components/cloud/CloudTail");
const { CloudPresence } = await import("@/components/cloud/CloudPresence");
const { resetCloudPlace, setAddedRepos, useCloudPlace, isCarrying } = await import("@/lib/cloud/cloudPlace");
const { CloudSessions } = await import("@/lib/cloud/cloudSessions");
const { cloudSessionsApi } = await import("@/lib/cloud/cloudSessionsApi");
const { setCloudSessions } = await import("@/lib/cloud/cloudAccount");
const { failureText } = await import("@/lib/cloud/cloudTexts");
const { returnToDraft } = await import("@/components/ui/chat-input/storage");
const { useInputDraft } = await import("@/components/ui/chat-input/useInputDraft");
const { emptyView } = await import("@/lib/cloud/sessionEvents");
const { loadSettings } = await import("@/lib/settings");
const { getTranslations } = await import("@/lib/i18n");
const tr = getTranslations("en-US");
const t = tr.cloudSessions;
const addToken = vi.fn();

const WS = "/code/app";
const model = (provider: "anthropic" | "ollama", id: string) => ({ models: [{ id, apiModel: id, name: id, description: "", provider }], enabled: [id] });
const loaded = loadSettings();
const settings = {
  ...loaded,
  anthropic: { ...loaded.anthropic, apiKey: "sk", ...model("anthropic", "anthropic:claude-sonnet-5-5") },
  ollama: { ...loaded.ollama, ...model("ollama", "ollama:llama") },
};
const copies = { list: async () => [], read: async () => "", write: async () => {}, remove: async () => {} };
let stop = () => {};
let store: InstanceType<typeof CloudSessions>;

beforeEach(() => {
  back.cloud = new FakeCloud();
  back.start = { url: "https://github.com/acme/app", branch: "main", unsent: 3, secrets: 0 };
  back.items = [{ key: "ANTHROPIC_API_KEY" }, { key: "GITHUB_TOKEN" }];
  back.ended = false;
  localStorage.clear();
  resetCloudPlace();
  store = new CloudSessions({ api: cloudSessionsApi, copies, device: () => "Casa" });
  setCloudSessions(store);
  stop = store.start();
});
afterEach(() => {
  cleanup();
  stop();
  setCloudSessions(null);
});

function NewSession({ workspace = WS as string | null, model = "anthropic:claude-sonnet-5-5", onSelect = (_path: string | null) => {}, recent = [WS] }) {
  const place = useCloudPlace(workspace);
  return (
    <CloudStartNotices workspace={workspace} place={place} model={model} settings={settings} setSettings={() => {}} onConnectProvider={() => {}} onAddGithubToken={addToken}>
      {() => <WorkspaceChips workspace={workspace} recentWorkspaces={recent} onSelect={onSelect} cloud={place} />}
    </CloudStartNotices>
  );
}
const offeredHere = () => waitFor(() => expect(store.getList().access).toBe("yes"));
const openMenu = async (user: ReturnType<typeof userEvent.setup>, name: RegExp = /This computer/) => user.click(await screen.findByRole("button", { name }));
const offered = () => waitFor(() => expect(store.getList().access).toBe("yes"));

describe("choosing the cloud for a new session", () => {
  it("picks it under this computer, hides the Worktree switch and remembers it", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<NewSession />);
    await offered();
    await screen.findByText("Worktree");
    await openMenu(user);
    const rows = screen.getAllByRole("button").map((b) => b.textContent);
    expect(rows.indexOf(t.name)).toBe(rows.lastIndexOf("This computer") + 1);
    await user.click(screen.getByRole("button", { name: t.name }));
    await screen.findByRole("button", { name: t.name });
    expect(screen.queryByText("Worktree")).toBeNull();
    unmount();
    resetCloudPlace();
    render(<NewSession />);
    await screen.findByRole("button", { name: t.name });
    await openMenu(user, new RegExp(t.name));
    await user.click(screen.getByRole("button", { name: "This computer" }));
    await screen.findByText("Worktree");
  });

  /** The box with a folder that changes as the user picks, as the app's. */
  function Picking({ from, recent }: { from: string | null; recent?: string[] }) {
    const [workspace, setWorkspace] = useState(from);
    return <NewSession workspace={workspace} onSelect={setWorkspace} {...(recent ? { recent } : {})} />;
  }

  it("starts from scratch from a folder without a remote, and comes back to it", async () => {
    back.start = null;
    // Of the session before: it isn't from scratch with them.
    setAddedRepos([{ url: "https://github.com/acme/web" }]);
    const user = userEvent.setup();
    render(<Picking from={WS} />);
    await offered();
    await openMenu(user);
    await user.click(await screen.findByText(t.startsFromScratch));
    expect(screen.queryByText("web")).toBeNull();
    expect(await screen.findByRole("button", { name: tr.chatInput.startFromScratch })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "app" })).toBeNull();
    await openMenu(user, new RegExp(t.name));
    await user.click(screen.getByRole("button", { name: "This computer" }));
    expect(await screen.findByRole("button", { name: "app" })).toBeTruthy();
  });

  it("takes no folder, and offers the repositories of the user's instead of their folders", async () => {
    const user = userEvent.setup();
    render(<Picking from={null} />);
    await offered();
    await openMenu(user);
    await user.click(screen.getByRole("button", { name: t.name }));
    await user.click(await screen.findByRole("button", { name: tr.chatInput.startFromScratch }));
    expect(screen.getByRole("menuitemradio", { name: tr.chatInput.startFromScratch }).getAttribute("aria-checked")).toBe("true");
    await user.click(await screen.findByRole("menuitemradio", { name: /acme\/app/ }));
    // It stands for its folder here, whose changes can go along.
    expect(await screen.findByText(t.carry)).toBeTruthy();
    expect(screen.getByRole("button", { name: "app" })).toBeTruthy();
  });

  it("starts from the address of a repository this PC doesn't have, and remembers it", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Picking from={WS} />);
    await offered();
    await openMenu(user);
    await user.click(screen.getByRole("button", { name: t.name }));
    await user.click(await screen.findByRole("button", { name: "app" }));
    await user.type(screen.getByRole("textbox", { name: tr.github.searchRepos }), "https://github.com/acme/api.git");
    await user.click(screen.getByText(t.useRepo.replace("{repo}", "acme/api")));
    expect(await screen.findByRole("button", { name: "api" })).toBeTruthy();
    unmount();
    resetCloudPlace();
    render(<Picking from={null} />);
    expect(await screen.findByRole("button", { name: "api" })).toBeTruthy();
  });

  it("adds other repositories, makes one of them the main one and takes them away", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Picking from={WS} recent={[WS, "/code/api"]} />);
    await offered();
    await openMenu(user);
    await user.click(screen.getByRole("button", { name: t.name }));
    await user.click(await screen.findByRole("button", { name: "app" }));
    const add = t.addNamed.replace("{name}", "api");
    expect(screen.queryByRole("button", { name: t.addNamed.replace("{name}", "app") })).toBeNull();
    await user.click(await screen.findByRole("button", { name: add }));
    // The menu stays, to add more.
    expect(screen.getByRole("menuitemcheckbox", { name: /acme\/api/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: /acme\/app/ }).textContent).toContain(t.mainRepo);
    await waitFor(() => expect(screen.getAllByRole("button", { name: t.carry })).toHaveLength(2));
    await user.click(screen.getByRole("menuitemcheckbox", { name: /acme\/api/ }));
    expect(await screen.findByRole("button", { name: "api" })).toBeTruthy();
    expect(screen.getByRole("button", { name: tr.chatInput.removeFolder.replace("{name}", "app") })).toBeTruthy();
    unmount();
    resetCloudPlace();
    render(<Picking from="/code/api" recent={[WS, "/code/api"]} />);
    await user.click(await screen.findByRole("button", { name: tr.chatInput.removeFolder.replace("{name}", "app") }));
    expect(screen.queryByText("app")).toBeNull();
  });

  it("adds one to a session under way, and shows the ones it has", async () => {
    const user = userEvent.setup();
    await offeredHere();
    await store.create({ id: "s1", title: "x", settings: {}, repo: { url: "https://github.com/acme/app" } }, { id: "m1", text: "hola" });
    render(<SessionRepos id="s1" recentWorkspaces={[WS, "/code/api"]} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "app" }).hasAttribute("disabled")).toBe(false));
    await user.click(screen.getByRole("button", { name: "app" }));
    expect(screen.getByRole("menuitemcheckbox", { name: /acme\/app/ }).textContent).toContain(t.mainRepo);
    await user.click(await screen.findByRole("button", { name: t.addNamed.replace("{name}", "api") }));
    await waitFor(() => expect(back.cloud.sessions.get("s1")!.row.repos).toEqual([{ url: "https://github.com/acme/api" }]));
    await waitFor(() => expect(screen.getByRole("menuitemcheckbox", { name: /acme\/api/ }).getAttribute("aria-checked")).toBe("true"));
    // It may have the agent's work: it can't be taken away.
    expect(screen.queryByRole("button", { name: tr.chatInput.removeFolder.replace("{name}", "api") })).toBeNull();
    back.cloud.refuse.push({ match: /repos$/, answer: () => new Response(JSON.stringify({ error: "too_many_repos", limit: 10 }), { status: 429 }) });
    await user.type(screen.getByRole("textbox", { name: tr.github.searchRepos }), "https://github.com/acme/web");
    await user.keyboard("{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe(t.tooManyRepos.replace("{n}", "10"));
  });

  it("signs in from it when the session ended", async () => {
    const asked = vi.fn();
    window.addEventListener("nyxs:sign-in", asked);
    const user = userEvent.setup();
    const { rerender } = render(<NewSession />);
    await offered();
    back.ended = true;
    rerender(<NewSession />);
    await openMenu(user);
    await user.click(await screen.findByText(t.signIn));
    expect(asked).toHaveBeenCalledOnce();
  });

  it.each([404, 503])("isn't there for an account without it (%s)", async (status) => {
    stop();
    back.cloud.everything = () => new Response(JSON.stringify({ error: status === 503 ? "cloud_disabled" : undefined }), { status });
    store = new CloudSessions({ api: cloudSessionsApi, copies, device: () => "Casa" });
    setCloudSessions(store);
    stop = store.start();
    const user = userEvent.setup();
    render(<NewSession />);
    await waitFor(() => expect(store.getList().access).toBe("no"));
    await openMenu(user);
    expect(screen.queryByText(t.name)).toBeNull();
  });
});

describe("the notices over the box", () => {
  const choose = async (user: ReturnType<typeof userEvent.setup>) => {
    await offered();
    await openMenu(user);
    await user.click(await screen.findByRole("button", { name: t.name }));
  };
  const text = () => screen.getAllByRole("status").map((s) => s.textContent);

  it("says what the cloud won't see, and takes it along only when asked", async () => {
    const user = userEvent.setup();
    render(<NewSession />);
    expect(screen.queryByRole("status")).toBeNull();
    await choose(user);
    const all = t.unsent.replace("{place}", "GitHub").replace("{files}", "3 files that aren't there");
    await waitFor(() => expect(text()).toEqual([all + t.carry]));
    expect(isCarrying(WS)).toBe(false);
    await user.click(screen.getByRole("button", { name: t.carry }));
    expect(text()[0]).toContain(t.carryingMany.replace("{n}", "3").replace("{branch}", "nyxs/wip-…"));
    expect(isCarrying(WS)).toBe(true);
    await user.click(screen.getByRole("button", { name: t.undo }));
    expect(isCarrying(WS)).toBe(false);
  });

  it("names another remote, and the files with keys that stay", async () => {
    back.start = { url: "https://gitlab.com/a/b", branch: null, unsent: 1, secrets: 2 };
    const user = userEvent.setup();
    render(<NewSession />);
    await choose(user);
    await waitFor(() => expect(text()[0]).toContain(t.remoteHere));
    expect(text()[0]).toContain(t.unsentOne);
    await user.click(screen.getByRole("button", { name: t.carry }));
    expect(text()[0]).toContain(t.secretsMany.replace("{n}", "2"));
  });

  it("offers to add the model's key, and says when the model can't go", async () => {
    back.start = { url: "https://github.com/a/b", branch: "main", unsent: 0, secrets: 0 };
    back.items = [];
    const user = userEvent.setup();
    const { rerender } = render(<NewSession />);
    await choose(user);
    await waitFor(() => expect(text()[0]).toContain(t.noKey.replace("{provider}", "Anthropic")));
    await user.click(screen.getByRole("button", { name: t.addKey }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    rerender(<NewSession model="ollama:llama" />);
    expect(text()[0]).toBe(t.notInCloud.replace("{provider}", "Ollama"));
    back.items = [{ key: "ANTHROPIC_API_KEY" }, { key: "GITHUB_TOKEN" }];
    rerender(<NewSession />);
    expect(screen.queryByText(t.addKey)).toBeNull();
  });

  it("shows one at a time: what keeps it from working there goes first", async () => {
    back.items = [{ key: "ANTHROPIC_API_KEY" }];
    back.repo = 404;
    back.start = { url: "https://github.com/acme/private", branch: "main", unsent: 3, secrets: 0 };
    const user = userEvent.setup();
    const { rerender } = render(<NewSession />);
    await choose(user);
    await waitFor(() => expect(text()).toEqual([t.githubPrivate + tr.cloud.addToken]));
    back.items = [];
    rerender(<NewSession />);
    expect(text()).toEqual([expect.stringContaining("Anthropic")]);
    back.items = [{ key: "ANTHROPIC_API_KEY" }, { key: "GITHUB_TOKEN" }];
    rerender(<NewSession />);
    expect(text()).toEqual([expect.stringContaining("3 files")]);
  });

  it("says a public repository can be read and not pushed to, after the files", async () => {
    back.items = [{ key: "ANTHROPIC_API_KEY" }];
    back.repo = 200;
    back.start = { url: "https://github.com/acme/public", branch: "main", unsent: 0, secrets: 0 };
    render(<NewSession />);
    await choose(userEvent.setup());
    await waitFor(() => expect(text()).toEqual([t.githubPublic + tr.cloud.addToken]));
    fireEvent.click(screen.getByRole("button", { name: tr.cloud.addToken }));
    expect(addToken).toHaveBeenCalledOnce();
  });
});

describe("a session's menu", () => {
  const target = (over: Partial<SessionMenuTarget> = {}): SessionMenuTarget => ({
    id: "s", saved: true, isActive: false, working: false, hasMessages: true, workspace: WS, worktree: false, pinned: false, unread: false, sectionId: null, ...over,
  });
  const open = (over?: Partial<SessionMenuTarget>) => {
    const onAction = vi.fn();
    render(<SessionMenu target={target(over)} x={0} y={0} above={0} canSplit={false} canRewind={false} canCross projects={[]} sections={[]} onAction={onAction} onClose={() => {}} />);
    return onAction;
  };
  const item = (name: string) => screen.queryByRole("menuitem", { name: new RegExp(name) });

  it("offers to go on in the cloud, or says why it can't", async () => {
    await offeredHere();
    const onAction = open();
    await waitFor(() => expect(item(t.toCloud)?.getAttribute("aria-disabled")).toBeNull());
    await userEvent.click(item(t.toCloud)!);
    expect(onAction).toHaveBeenCalledWith({ cross: "cloud" });
    cleanup();
    back.start = null;
    open();
    await waitFor(() => expect(item(t.toCloud)?.textContent).toContain(t.noRemote));
    expect(item(t.toCloud)!.getAttribute("aria-disabled")).toBe("true");
  });

  it("isn't there for one that went already, of another machine, or without the cloud", async () => {
    await offeredHere();
    open({ gone: true });
    expect(item(t.toCloud)).toBeNull();
    cleanup();
    open({ workspace: "ssh://casa/app" });
    expect(item(t.toCloud)).toBeNull();
    cleanup();
    back.cloud.everything = () => new Response(JSON.stringify({ error: "not_allowed" }), { status: 403 });
    stop();
    store = new CloudSessions({ api: cloudSessionsApi, copies, device: () => "Casa" });
    setCloudSessions(store);
    stop = store.start();
    await waitFor(() => expect(store.getList().access).toBe("no"));
    open();
    expect(item(t.toCloud)).toBeNull();
  });

  it("offers to bring one of the cloud, unless another device is at it", async () => {
    await offeredHere();
    await store.create({ id: "s", title: "El login", settings: {} }, { id: "m1", text: "hola" });
    await waitFor(() => expect(store.getList().rows[0]?.rev).toBeGreaterThan(0));
    const onAction = open({ cloud: true });
    await userEvent.click(item(t.bringHere)!);
    expect(onAction).toHaveBeenCalledWith({ cross: "here" });
    await act(async () => void (await back.cloud.fetch("https://x/api/cloud/sessions/s/handoff", { method: "POST", body: JSON.stringify({ id: "h", device: "Trabajo" }) })));
    await waitFor(() => expect(item(t.bringHere)?.textContent).toContain("Trabajo"));
    expect(item(t.bringHere)!.getAttribute("aria-disabled")).toBe("true");
  });
});

describe("under the conversation", () => {
  const item = (over: Partial<CloudWaiting> = {}): CloudWaiting => ({ id: "m1", text: "hola", files: [], at: 0, ...over });
  const session = (over: Partial<CloudOpenSession> = {}): CloudOpenSession => ({
    id: "s1",
    view: emptyView(),
    row: undefined,
    ready: true,
    working: false,
    waiting: [item()],
    others: [],
    offline: false,
    question: null,
    machine: { state: "awake", detail: null, progress: null, waking: false },
    ...over,
  });
  const shown = (over: Partial<CloudOpenSession>) => {
    cleanup();
    return render(<CloudTail session={session(over)} />).container.textContent;
  };
  const machine = (over: object) => ({ machine: { state: "asleep" as const, detail: null, progress: null, waking: true, ...over } });

  it("says a message is queued only with the agent at work, and who wrote it", () => {
    expect(shown({ working: true })).toContain(t.queued);
    expect(shown({ working: true, waiting: [item({ device: "Trabajo" })] })).toContain(`${t.queued} · from Trabajo`);
    expect(shown({})).not.toContain(t.queued);
    expect(shown({ waiting: [item({ device: "Trabajo" })] })).toContain("from Trabajo");
  });

  it("says what a message waits for", () => {
    expect(shown(machine({}))).toContain(t.waking);
    expect(shown(machine({ state: "restoring", progress: 42 }))).toContain(t.restoring.replace("{n}", "42"));
    expect(shown(machine({ detail: "box_full" }))).toContain(t.full);
    expect(shown({ waiting: [item({ preparing: true, unsent: true })], machine: null })).toContain(t.carrying);
    // Nobody asked for anything: a sleeping computer is no news.
    expect(shown({ ...machine({ waking: false }), waiting: [] })).toBe("");
  });

  it("says why the session stopped, unless it is being tried again", () => {
    const row = (detail: string) => ({ row: { status: "failed", detail, questions: [] } as never, waiting: [] });
    expect(shown(row("stopped"))).toContain(t.computerStopped);
    expect(shown(row("conversations_full"))).toContain(t.conversationsFull);
    expect(shown(row("disk_missing"))).toContain(t.diskMissing);
    expect(shown(row("disk_full"))).toContain(t.diskFull);
    // The conversation tells the rest.
    expect(shown(row("the model is overloaded"))).toBe("");
    expect(shown({ ...row("start_failed"), ...machine({}), waiting: [item({ unsent: true })] })).toContain(t.waking);
  });

  it("says why a message was refused and tries it again", async () => {
    const retry = vi.spyOn(store, "retry");
    expect(shown({ waiting: [item({ refused: "disk_full" })] })).toContain(t.diskFull);
    expect(shown({ waiting: [item({ refused: "daily_limit" })] })).toContain(t.dailyLimit.replace("{n}", "300"));
    await userEvent.setup().click(screen.getByRole("button", { name: t.retry }));
    expect(retry).toHaveBeenCalledWith("s1", "m1");
  });

  it("keeps the cloud's chip once the session has started", () => {
    render(<LockedMachineChip workspace="cloud://home/nyxs" />);
    expect(screen.getByText(t.name)).toBeTruthy();
  });
});

describe("a message that didn't go", () => {
  it("comes back to the box it was written in, before what is written there by now", () => {
    const { result, rerender } = renderHook(({ key }) => useInputDraft(key), { initialProps: { key: "new:/code/app" } });
    act(() => result.current.setMessage("otra cosa"));
    // The user is in another session when it fails.
    rerender({ key: "other" });
    expect(result.current.message).toBe("");
    const file = { id: "f", file: new File(["x"], "a.txt"), type: "text/plain", preview: null, uploadStatus: "complete" };
    act(() => returnToDraft("new:/code/app", { message: "arregla el login", files: [file], pastedContent: [], model: "", isThinkingEnabled: false }));
    expect(result.current.message).toBe("");
    rerender({ key: "new:/code/app" });
    expect(result.current.message).toBe("arregla el login\n\notra cosa");
    expect(result.current.files).toEqual([file]);
    // And with its box on screen.
    act(() => returnToDraft("new:/code/app", { message: "uno", files: [], pastedContent: [], model: "", isThinkingEnabled: false }));
    expect(result.current.message).toBe("uno\n\narregla el login\n\notra cosa");
  });

  it.each([
    ["remote: Permission to acme/app.git denied to ana.\nfatal: unable to access 'https://github.com/acme/app.git/': The requested URL returned error: 403", "You don't have permission to push to acme/app."],
    ["fatal: unable to access 'https://github.com/acme/app.git/': Could not resolve host: github.com", "There's no connection to GitHub."],
    ["git push timed out", "There's no connection to GitHub."],
    ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", "Git couldn't sign in to GitHub."],
    ["git@github.com: Permission denied (publickey).", "Git couldn't sign in to GitHub."],
    ["remote: error: GH001: Large files detected.", "GitHub doesn't accept one of the files: it's too big."],
    ["remote: error: GH013: Repository rule violations found\nremote: - Push cannot contain secrets", "GitHub found keys in the files and didn't accept them."],
    ["error: something else", t.carryOther],
  ])("says why in plain words: %s", (message, words) => {
    expect(failureText({ kind: "carry", message, url: "https://github.com/acme/app.git" }, t)).toEqual({ title: t.carryFailed, message: words, detail: message });
  });
});

describe("who else has it open", () => {
  it("names one or two, and counts more", async () => {
    await store.create({ id: "s1", title: "x", settings: {} }, { id: "m1", text: "x" });
    const { container } = render(<CloudPresence id="s1" />);
    await waitFor(() => expect(back.cloud.devicesOn("s1")).toEqual(["Casa"]));
    expect(container.textContent).toBe("");
    const others: (() => void)[] = [];
    const join = async (device: string) => {
      const other = new CloudSessions({ api: cloudSessionsApi, copies, device: () => device });
      others.push(other.start());
      await act(async () => void other.watch("s1"));
    };
    await join("Trabajo");
    await waitFor(() => expect(container.textContent).toBe("Also open on Trabajo"));
    await join("Portátil");
    await waitFor(() => expect(container.textContent).toBe("Also open on Portátil and Trabajo"));
    await join("Sofá");
    await waitFor(() => expect(container.textContent).toBe("Also open on 3 other computers"));
    for (const leave of others) leave();
    await waitFor(() => expect(container.textContent).toBe(""));
  });
});
