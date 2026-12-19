// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FakeAccount } from "@/lib/cloud/__tests__/fakeAccount";
import type { ProviderId } from "@/lib/models";

const world = vi.hoisted(() => ({
  server: null as unknown as FakeAccount,
  /** Ends the sign-in to Claude Code under way. */
  claude: null as ((out: object) => void) | null,
  /** Codex in the cloud computer: whether it's signed in, and what ends the sign-in under way. */
  codex: { signedIn: false, end: null as ((out: object) => void) | null, start: null as unknown, calls: [] as string[] },
  opened: [] as string[],
}));

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (url: string, init: object) => world.server.fetch(url, init) }));
vi.mock("@/lib/ipc", async (original) => ({
  ...(await original<object>()),
  invoke: async (cmd: string, args: Record<string, string>) => {
    if (cmd === "device_name") return "Trabajo";
    if (cmd.startsWith("cloud_")) return world.server.command(cmd, args);
    if (cmd === "claude_code_setup_token") return new Promise((done) => (world.claude = done));
    if (cmd === "claude_code_setup_token_cancel") world.claude?.({ outcome: "cancelled" });
    if (cmd === "claude_code_status") return { installed: true, loggedIn: true, version: "2.1.353", auth: { email: "yolanda@example.com" } };
    if (cmd === "claude_code_list_models") return { models: [{ value: "opus", displayName: "Opus" }, { value: "haiku", displayName: "Haiku" }] };
    if (cmd === "agent_cli_status") return { installed: true, path: null, version: "0.179.0", loggedIn: true, account: { email: "yolanda@example.com", name: null, plan: null } };
    if (cmd.startsWith("codex_cloud_")) {
      world.codex.calls.push(cmd);
      if (cmd === "codex_cloud_status") return world.codex.signedIn;
      if (cmd === "codex_cloud_login_start") {
        if (world.codex.start instanceof Error) throw world.codex.start;
        return { signedIn: world.codex.signedIn, url: "https://auth.openai.com/oauth/authorize?x" };
      }
      if (cmd === "codex_cloud_login_wait") return new Promise((done) => (world.codex.end = done));
      if (cmd === "codex_cloud_login_cancel") world.codex.end?.({ ok: false, cancelled: true, detail: "" });
      if (cmd === "codex_cloud_logout") world.codex.signedIn = false;
    }
    return null;
  },
}));
vi.mock("@/lib/openExternal", async (original) => ({ ...(await original<object>()), openExternalUrl: (url: string) => void world.opened.push(url) }));
vi.mock("@/lib/auth", () => ({
  AUTH_BASE: "https://api.test",
  AUTH_CHANGED_EVENT: "nyxs:auth-changed",
  getToken: async () => "tok",
  getAuthSnapshot: () => ({ token: "tok", email: "yolanda@example.com", uid: "7" }),
  getCurrentUserId: () => "7",
  checkSession: async () => undefined,
}));
vi.mock("@/lib/githubAuth", () => ({ githubServer: () => undefined, githubTurnedOff: () => false }));
vi.mock("@/lib/cliAccounts", async (original) => ({ ...(await original<object>()), listCliAccounts: async () => [] }));
vi.mock("@/lib/providerModels", () => ({ fetchProviderModels: async () => [], fetchProviderModelsWithRetry: async () => [] }));

const { ProvidersSection } = await import("../ProvidersSection");
const { PROVIDER_PAGE, resolveSection } = await import("../settingsNav");
const { requestSettingHighlight } = await import("@/lib/settingsHighlight");
const { getTranslations } = await import("@/lib/i18n");
const { loadSettings } = await import("@/lib/settings");
const { useCloudSync } = await import("@/lib/cloud/useCloudSync");
const { resetKeySync, syncNow } = await import("@/lib/cloud/keySync");
const { notePlaces, placeNotes } = await import("@/lib/cloud/places");

const tr = getTranslations("es-ES");
const c = tr.cloud;
const s = tr.settings;
const OPENAI = "OPENAI_API_KEY";
const CLAUDE = "CLAUDE_CODE_OAUTH_TOKEN";
const server = () => world.server;
const settle = () => act(async () => { for (let i = 0; i < 4; i++) await syncNow(); await new Promise((r) => setTimeout(r, 5)); });
const row = (label: string) => screen.getByText(label, { selector: "[data-setting-label], [data-setting-label] *" }).closest("[data-setting-row]") as HTMLElement;
const button = (name: string, within_: HTMLElement = document.body) => within(within_).getByRole("button", { name });
const toggle = (name: string) => screen.getByRole("switch", { name });
const isOn = (name: string) => toggle(name).getAttribute("aria-checked") === "true";
const click = async (el: HTMLElement) => {
  fireEvent.click(el);
  await settle();
};
const open = (name: string) => click(button(s.agents.details.replace("{name}", name)));

function App({ keys }: { keys: Partial<Record<ProviderId, string>> }) {
  const [settings, setSettings] = useState(() => {
    const all = loadSettings();
    for (const [id, apiKey] of Object.entries(keys) as [ProviderId, string][]) all[id] = { ...all[id], apiKey };
    return all;
  });
  useCloudSync(settings, setSettings);
  return <ProvidersSection settings={settings} onChange={setSettings} />;
}
async function show(keys: Partial<Record<ProviderId, string>> = {}) {
  render(<App keys={keys} />);
  await settle();
}

vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("nyxs.language.v1", "es-ES");
  localStorage.setItem("nyxs.deviceName.system.v1", "Trabajo");
  window.requestIdleCallback = (run) => (run({ didTimeout: false, timeRemaining: () => 50 }), 1);
  world.server = new FakeAccount();
  world.claude = null;
  world.codex = { signedIn: false, end: null, start: null, calls: [] };
  world.opened = [];
  resetKeySync();
});
afterEach(cleanup);

describe("an account without the cloud", () => {
  it("sees its providers as always", async () => {
    server().everything = { status: 403, error: "not_allowed" };
    await show({ openai: "sk-1", "claude-code": "subscription" });
    expect(row("OpenAI").textContent).toContain(s.apiKey);
    for (const text of [c.reachHere, c.reachMissing]) expect(screen.queryByText(new RegExp(text))).toBeNull();
    await open("OpenAI");
    expect(screen.queryByText(c.whereWorks)).toBeNull();
  });

  it("isn't offered the cloud with a key", async () => {
    server().everything = { status: 503, error: "cloud_disabled" };
    await show();
    await open("OpenAI");
    await click(button(s.connect));
    expect(screen.queryByRole("switch", { name: c.alsoInCloud })).toBeNull();
    expect(screen.getByText(s.pasteApiKey)).toBeTruthy();
  });
});

describe("a provider with an API key", () => {
  const connect = async (cloud: boolean) => {
    await open("OpenAI");
    await click(button(s.connect));
    const dialog = screen.getByRole("dialog");
    expect(isOn(c.alsoInCloud)).toBe(true);
    expect(within(dialog).getByText(c.storedEncrypted)).toBeTruthy();
    if (!cloud) {
      await click(toggle(c.alsoInCloud));
      expect(within(dialog).getByText(c.storedHere)).toBeTruthy();
    }
    fireEvent.change(within(dialog).getByPlaceholderText(`OpenAI ${s.apiKey}`), { target: { value: "sk-1" } });
    await click(button(s.connect, dialog));
    // The page shows where it works once it has read the account again, which a busy machine
    // may do after `settle`.
    await waitFor(() => expect(isOn(c.cloudAndProjects)).toBe(cloud));
  };

  it("is connected once, for this computer and the cloud", async () => {
    await show();
    await connect(true);
    expect(server().secrets.get(OPENAI)).toMatchObject({ value: "sk-1", devices: false });
    expect(isOn(c.cloudAndProjects)).toBe(true);
    await click(button(s.providers));
    expect(row("OpenAI").textContent).toContain(c.reachAll);
  });

  it("stays only here when the user turns the cloud off", async () => {
    await show();
    await connect(false);
    expect(server().puts).toEqual([]);
    expect(isOn(c.cloudAndProjects)).toBe(false);
    await click(button(s.providers));
    expect(row("OpenAI").textContent).toContain(c.reachHere);
  });

  it("goes to every computer and back, and asks before it leaves them", async () => {
    await show({ openai: "sk-1" });
    await open("OpenAI");
    expect(screen.queryByRole("switch", { name: c.otherDevices })).toBeNull();
    await click(toggle(c.cloudAndProjects));
    await click(toggle(c.otherDevices));
    expect(server().secrets.get(OPENAI)).toMatchObject({ devices: true });
    server().add("Casa", "approved", { syncedAt: new Date(Date.now() + 1000).toISOString() });
    await settle();
    expect(row(c.otherDevices).textContent).toContain("En Casa.");
    await click(toggle(c.cloudAndProjects));
    expect(screen.getByRole("alertdialog").textContent).toContain("Se borra de: la nube y Casa. Este equipo la conserva.");
    await click(button("Cancelar", screen.getByRole("alertdialog")));
    expect(server().secrets.has(OPENAI)).toBe(true);
    await click(toggle(c.cloudAndProjects));
    await click(button("Dejar solo aquí", screen.getByRole("alertdialog")));
    expect(server().secrets.has(OPENAI)).toBe(false);
    expect(isOn(c.cloudAndProjects)).toBe(false);
  });

  it("asks before this computer's key replaces the cloud's", async () => {
    server().put(OPENAI, "sk-shared", true);
    await show({ openai: "sk-own" });
    await open("OpenAI");
    expect(row(c.cloudAndProjects).textContent).toContain(c.cloudUsesOtherKey);
    await click(button(c.useThisKey));
    expect(server().secrets.get(OPENAI)?.value).toBe("sk-shared");
    await click(button("Cambiarla", screen.getByRole("alertdialog")));
    expect(server().secrets.get(OPENAI)?.value).toBe("sk-own");
  });

  it("is listed when only the cloud has it, and can be taken out there", async () => {
    server().put(OPENAI, "sk-1", false);
    await show();
    expect(row("OpenAI").textContent).toContain(c.reachCloudOnly);
    await open("OpenAI");
    expect(row(c.thisDevice).textContent).toContain(c.notConnectedHere);
    await click(toggle(c.cloudAndProjects));
    await click(button("Quitar", screen.getByRole("alertdialog")));
    expect(server().secrets.has(OPENAI)).toBe(false);
  });

  it("can't change the others' from a computer that waits for approval", async () => {
    server().add("Casa");
    server().put(OPENAI, "sk-casa", true);
    await show({ openai: "sk-own" });
    await open("OpenAI");
    expect((toggle(c.cloudAndProjects) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: c.useThisKey })).toBeNull();
    expect(server().puts).toEqual([]);
  });

  it("says that a local one can't reach the cloud, and doesn't offer every computer for one that means something else there", async () => {
    await show({ ollama: "local", custom: "ck-1" });
    expect(row("Ollama").textContent).toContain(c.reachHere);
    await open("Ollama");
    expect(row(c.cloudAndProjects).textContent).toContain(c.localOnly);
    expect(screen.queryByRole("switch", { name: c.cloudAndProjects })).toBeNull();
  });

  it("says why the cloud didn't take it", async () => {
    await show({ openai: "sk-1" });
    await open("OpenAI");
    server().refuses = "too_many_secrets";
    await click(toggle(c.cloudAndProjects));
    expect(screen.getByRole("alert").textContent).toContain("too_many_secrets");
    expect(isOn(c.cloudAndProjects)).toBe(false);
  });
});

describe("Claude Code", () => {
  const ON = { "claude-code": "subscription" };
  const connected = async (token = "sk-ant-oat01-1") => {
    server().kept.set("claude", token);
    world.claude!({ outcome: "connected" });
    await settle();
  };

  it("connects this computer, and then the cloud in the browser", async () => {
    await show();
    await click(within(row("Claude Code")).getByRole("button", { name: s.connect }));
    expect(row(c.thisDevice).textContent).toContain("yolanda@example.com");
    expect(row(c.cloudAndProjects).textContent).toContain(c.claudeWaiting);
    await connected();
    expect(server().secrets.get(CLAUDE)).toMatchObject({ value: "sk-ant-oat01-1", devices: false });
    expect(isOn(c.cloudAndProjects)).toBe(true);
    // It lasts a year from today.
    expect(row(c.cloudAndProjects).textContent).toContain(String(new Date(Date.now() + 365 * 86_400_000).getFullYear()));
    await click(button(s.providers));
    expect(row("Claude Code").textContent).toContain(c.reachAll);
  });

  it("stays connected here when the cloud's is called off, and says what's missing", async () => {
    await show(ON);
    expect(row("Claude Code").textContent).toContain(c.reachMissing);
    await click(button(c.connectCloud));
    await click(button(c.cancel));
    expect(isOn(c.cloudAndProjects)).toBe(false);
    expect(row(c.thisDevice).textContent).toContain("yolanda@example.com");
    expect(screen.queryByRole("alert")).toBeNull();
    await click(button(s.providers));
    expect(row("Claude Code").textContent).toContain(c.reachMissing);
  });

  it("doesn't insist once the user keeps it to this computer, and goes back without the browser", async () => {
    await show(ON);
    await click(button(c.connectCloud));
    await connected();
    await click(toggle(c.cloudAndProjects));
    await click(button("Dejar solo aquí", screen.getByRole("alertdialog")));
    expect(server().secrets.has(CLAUDE)).toBe(false);
    await click(button(s.providers));
    expect(row("Claude Code").textContent).toContain(c.reachHere);
    expect(screen.queryByRole("button", { name: c.connectCloud })).toBeNull();
    world.claude = null;
    await open("Claude Code");
    await click(toggle(c.cloudAndProjects));
    expect(world.claude).toBeNull();
    expect(server().secrets.get(CLAUDE)).toMatchObject({ devices: false });
  });

  it("offers to renew before the year ends", async () => {
    await show(ON);
    await click(button(c.connectCloud));
    await connected();
    act(() => notePlaces({ claude: { ...placeNotes().claude!, at: Date.now() - 340 * 86_400_000 } }));
    await click(button(s.providers));
    expect(row("Claude Code").textContent).toContain("El acceso de la nube caduca el");
    await click(button(c.renew));
    await click(button(c.renew));
    await connected("sk-ant-oat01-2");
    expect(server().secrets.get(CLAUDE)).toMatchObject({ value: "sk-ant-oat01-2", devices: false });
    expect(screen.queryByRole("button", { name: c.renew })).toBeNull();
  });

  it("tries again when the cloud doesn't take it", async () => {
    await show(ON);
    await click(button(c.connectCloud));
    server().refuses = "too_many_secrets";
    await connected();
    expect(row(c.cloudAndProjects).textContent).toContain(c.claudeNotSent);
    expect(screen.getByRole("alert").textContent).toContain("too_many_secrets");
    server().refuses = null;
    await click(button("Reintentar"));
    expect(server().secrets.get(CLAUDE)).toMatchObject({ devices: false });
  });

  it("goes by itself when there was no connection", async () => {
    await show(ON);
    await click(button(c.connectCloud));
    server().down = true;
    await connected();
    expect(row(c.cloudAndProjects).textContent).toContain(c.claudeNotSent);
    server().down = false;
    await settle();
    expect(server().secrets.get(CLAUDE)).toMatchObject({ devices: false });
    expect(isOn(c.cloudAndProjects)).toBe(true);
  });

  it.each([
    [{ outcome: "notInstalled" }, c.claudeNotInstalled],
    [{ outcome: "failed", detail: "" }, c.claudeFailed],
    [{ outcome: "failed", detail: "OAuth error: Invalid code" }, "No se pudo conectar: OAuth error: Invalid code"],
  ])("leaves the field to paste a token when it can't (%o)", async (out, said) => {
    await show(ON);
    await click(button(c.connectCloud));
    world.claude!(out);
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(said);
    fireEvent.change(screen.getByLabelText(`Claude Code: ${c.tokenPlaceholder}`), { target: { value: "sk-ant-oat01-2" } });
    await click(button(c.saveToCloud));
    expect(server().secrets.get(CLAUDE)).toMatchObject({ value: "sk-ant-oat01-2", devices: false });
    expect(server().kept.get("claude")).toBe("sk-ant-oat01-2");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("leaves the cloud's when it's disconnected here", async () => {
    await show(ON);
    await click(button(c.connectCloud));
    await connected();
    await click(button(s.disconnect));
    expect(server().kept.has("claude")).toBe(false);
    expect(server().secrets.has(CLAUDE)).toBe(true);
    expect(row(c.thisDevice).textContent).toContain(c.notConnectedHere);
  });

  it("is connected already when it comes from another computer", async () => {
    server().put(CLAUDE, "sk-ant-oat01-1", true);
    await show();
    await settle();
    expect(server().kept.get("claude")).toBe("sk-ant-oat01-1");
    expect(row("Claude Code").textContent).toContain(`${c.reachAll} · 1 de 2 modelos`);
  });

  it("opens on its page from a notice, without starting anything", async () => {
    expect(resolveSection(`${PROVIDER_PAGE}claude-code`)).toEqual({ section: "providers", anchor: `${PROVIDER_PAGE}claude-code` });
    requestSettingHighlight(`${PROVIDER_PAGE}claude-code`);
    await show(ON);
    expect(isOn(c.cloudAndProjects)).toBe(false);
    expect(world.claude).toBeNull();
  });
});

describe("Codex", () => {
  const ON = { "codex-cli": "connected" };

  it("signs in to ChatGPT in the cloud computer, from this one's browser", async () => {
    await show(ON);
    expect(row("Codex CLI").textContent).toContain(c.reachMissing);
    await click(button(c.connectCloud));
    expect(world.opened).toEqual(["https://auth.openai.com/oauth/authorize?x"]);
    expect(row(c.cloudAndProjects).textContent).toContain(c.codexInBrowser);
    world.codex.end!({ ok: true, cancelled: false, detail: "" });
    await settle();
    // The projects there can't use it yet, and the row says so.
    expect(isOn(c.cloudOnlyRow)).toBe(true);
    expect(row(c.cloudOnlyRow).textContent).toContain(c.codexInCloud);
    await click(button(s.providers));
    expect(row("Codex CLI").textContent).toContain(c.reachCloud);
    expect(server().puts).toEqual([]);
  });

  it("is signed out there only, and not pointed out again", async () => {
    world.codex.signedIn = true;
    server().machine = { ...server().machine, state: "awake" };
    await show(ON);
    expect(row("Codex CLI").textContent).toContain(c.reachCloud);
    await open("Codex CLI");
    await click(toggle(c.cloudOnlyRow));
    await click(button(c.codexOutConfirm, screen.getByRole("alertdialog")));
    expect(world.codex.calls).toContain("codex_cloud_logout");
    await click(button(s.providers));
    expect(row("Codex CLI").textContent).toContain(c.reachHere);
  });

  it("isn't asked while the computer sleeps, nor said to be missing", async () => {
    server().machine = { ...server().machine, state: "asleep" };
    await show(ON);
    expect(world.codex.calls).not.toContain("codex_cloud_status");
    expect(row("Codex CLI").textContent).not.toContain(c.reachMissing);
  });

  it("can be called off, and says what went wrong", async () => {
    await show(ON);
    await click(button(c.connectCloud));
    await click(button(c.cancel));
    expect(isOn(c.cloudAndProjects)).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    world.codex.start = new Error("no tunnel");
    await click(toggle(c.cloudAndProjects));
    expect(screen.getByRole("alert").textContent).toContain("no tunnel");
  });

  it("works on the OpenAI key the cloud has, and offers the plan", async () => {
    server().put(OPENAI, "sk-1", false);
    await show(ON);
    expect(row("Codex CLI").textContent).toContain(c.reachAll);
    await open("Codex CLI");
    expect(row(c.cloudAndProjects).textContent).toContain(c.codexOnKey);
    await click(button(c.codexUsePlan));
    world.codex.end!({ ok: true, cancelled: false, detail: "" });
    await settle();
    expect(isOn(c.cloudOnlyRow)).toBe(true);
  });
});
