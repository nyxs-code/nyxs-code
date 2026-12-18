// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { FakeAccount } from "@/lib/cloud/__tests__/fakeAccount";
import type { MachineInfo } from "@/lib/cloud/machine";

const world = vi.hoisted(() => ({
  server: null as unknown as FakeAccount,
  loggedOut: 0,
  /** The login GitHub is connected as. */
  github: null as string | null,
  /** Ends the sign-in to Claude Code under way. */
  claude: null as ((out: object) => void) | null,
}));

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (url: string, init: object) => world.server.fetch(url, init) }));
vi.mock("@/lib/ipc", async (original) => ({
  ...(await original<object>()),
  invoke: async (cmd: string, args: Record<string, string>) => {
    if (cmd === "device_name") return "Trabajo";
    if (cmd.startsWith("cloud_")) return world.server.command(cmd, args);
    if (cmd === "claude_code_setup_token") return new Promise((done) => (world.claude = done));
    if (cmd === "claude_code_setup_token_cancel") world.claude?.({ outcome: "cancelled" });
    return null;
  },
}));
vi.mock("@/lib/auth", () => ({
  AUTH_BASE: "https://api.test",
  AUTH_CHANGED_EVENT: "nyxs:auth-changed",
  getToken: async () => "tok",
  getAuthSnapshot: () => ({ token: "tok", email: "yolanda@example.com", uid: "7" }),
  getCurrentUserId: () => "7",
  checkSession: async () => undefined,
  logoutAll: async () => void world.loggedOut++,
  signOut: async () => undefined,
}));
vi.mock("@/lib/reloadCause", () => ({ reloadApp: () => undefined }));
vi.mock("@/lib/githubAuth", () => ({
  disconnectGithub: () => undefined,
  useGithubStatus: () => (world.github ? { state: "connected", login: world.github } : { state: "disconnected" }),
  githubServer: () => (world.github ? { id: "gh" } : undefined),
  githubTurnedOff: () => false,
}));
vi.mock("@/components/projects/GithubConnect", () => ({ ConnectGithubRow: () => null }));
vi.mock("@/components/projects/useGithubConnect", () => ({ useGithubConnect: () => ({ waiting: false, error: "", connect: async () => undefined }) }));

const { CloudSettingsSection } = await import("../CloudSettingsSection");
const { NewDeviceDialog } = await import("../cloud/NewDeviceDialog");
const { searchSettings } = await import("../settingsSearchIndex");
const { GITHUB_TOKEN_SETTING, resolveSection } = await import("../settingsNav");
const { requestSettingHighlight } = await import("@/lib/settingsHighlight");
const { getTranslations } = await import("@/lib/i18n");
const { loadSettings } = await import("@/lib/settings");
const { useCloudSync } = await import("@/lib/cloud/useCloudSync");
const { resetKeySync, syncNow } = await import("@/lib/cloud/keySync");

const c = getTranslations("es-ES").cloud;
const OPENAI = "OPENAI_API_KEY";
const server = () => world.server;
const settle = () => act(async () => { for (let i = 0; i < 4; i++) await syncNow(); await new Promise((r) => setTimeout(r, 5)); });
const row = (label: string) => screen.getByText(label, { selector: "[data-setting-label], [data-setting-label] *" }).closest("[data-setting-row]") as HTMLElement;
const button = (name: string, within_: HTMLElement = document.body) => within(within_).getByRole("button", { name });
const click = async (el: HTMLElement) => {
  fireEvent.click(el);
  await settle();
};
const openAccount = vi.fn();

function App({ keys }: { keys: Record<string, string> }) {
  const [settings, setSettings] = useState(() => {
    const s = loadSettings();
    for (const [id, apiKey] of Object.entries(keys)) s[id as "openai"] = { ...s[id as "openai"], apiKey };
    return s;
  });
  useCloudSync(settings, setSettings);
  return (
    <>
      <CloudSettingsSection settings={settings} onOpenAccount={openAccount} />
      <NewDeviceDialog onOpenAccount={openAccount} />
    </>
  );
}
async function show(keys: Record<string, string> = {}) {
  render(<App keys={keys} />);
  await settle();
}
const machine = (m: Partial<MachineInfo>) => Object.assign(server().machine, m);
const GB = 1024 ** 3;

// Finding controls by their role is slow on a busy machine, and some of these go a long way.
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("nyxs.language.v1", "es-ES");
  // The system's name is read once, and every test starts with the storage empty.
  localStorage.setItem("nyxs.deviceName.system.v1", "Trabajo");
  // Nothing to wait for: the start has settled.
  window.requestIdleCallback = (run) => (run({ didTimeout: false, timeRemaining: () => 50 }), 1);
  world.server = new FakeAccount();
  world.loggedOut = 0;
  world.github = null;
  world.claude = null;
  openAccount.mockClear();
  resetKeySync();
});
afterEach(cleanup);

describe("an account without the cloud computer", () => {
  it("sees the page as it was, with a switch for each provider and nothing new", async () => {
    for (const everything of [{ status: 404 }, { status: 503, error: "cloud_disabled" }, { status: 403, error: "not_allowed" }]) {
      server().everything = everything;
      await show({ openai: "sk-1" });
      expect(screen.getByText(c.intro)).toBeTruthy();
      expect(screen.getByRole("switch", { name: "OpenAI" })).toBeTruthy();
      for (const text of [c.pcTitle, c.devicesHeading, c.keysIntro]) expect(screen.queryByText(text)).toBeNull();
      expect(server().requests.some((r) => r.includes("/machine"))).toBe(false);
      expect(searchSettings("ordenador en la nube", getTranslations("es-ES"))).toEqual([]);
      cleanup();
      resetKeySync();
      localStorage.removeItem("nyxs.cloud.available.v1::7");
    }
  });
});

describe("your cloud computer", () => {
  const states: [string, Partial<MachineInfo>, string, string, string | null][] = [
    ["awake", { state: "awake" }, "Despierto", c.pcAwakeDesc, "Reiniciar"],
    ["new", { state: "new" }, "Sin crear", c.pcNewDesc, null],
    ["asleep", { state: "asleep" }, "Dormido", c.pcAsleepDesc, "Despertar"],
    ["archived", { state: "archived" }, "Dormido", c.pcAsleepDesc, "Despertar"],
    ["stopped by itself", { state: "asleep", detail: "stopped" }, "Dormido", c.pcAsleepDesc, "Despertar"],
    ["waking", { state: "waking" }, "Despertando…", c.pcWakingDesc, null],
    ["asked to wake", { state: "asleep", waking: true }, "Despertando…", c.pcWakingDesc, null],
    ["restoring", { state: "restoring", progress: 42 }, "Recuperando tus archivos · 42 %", c.pcRestoringDesc, null],
    ["full", { state: "asleep", waking: true, detail: "box_full" }, "Esperando sitio", c.pcWaitingDesc, null],
    ["failed", { state: "asleep", detail: "start_failed" }, "No se pudo despertar", c.pcFailedDesc, "Reintentar"],
    ["without its disk", { state: "asleep", detail: "disk_missing" }, "No se pudo despertar", c.pcDiskMissingDesc, "Reintentar"],
  ];
  it.each(states)("%s", async (_name, m, title, desc, action) => {
    machine(m);
    await show();
    const r = row(title);
    expect(within(r).getByText(desc)).toBeTruthy();
    expect(within(r).queryAllByRole("button").map((b) => b.textContent)).toEqual(action ? [action] : []);
  });

  it("is only read while the page is open", async () => {
    machine({ state: "asleep" });
    await show({ openai: "sk-1" });
    await settle();
    expect(new Set(server().requests.filter((r) => r.includes("/machine")))).toEqual(new Set(["GET /machine"]));
    await click(button("Despertar"));
    expect(server().requests).toContain("POST /machine/wake");
    expect(row("Despertando…")).toBeTruthy();
  });

  it("shows its disk, and says when there's little left", async () => {
    machine({ state: "awake", diskBytes: 6.2 * GB, diskLimitBytes: 20 * GB });
    await show();
    expect(screen.getByText("6,2 GB de 20 GB")).toBeTruthy();
    expect(screen.queryByText(c.diskLow)).toBeNull();
    cleanup();
    machine({ diskBytes: 18 * GB });
    await show();
    expect(screen.getByText(c.diskLow)).toBeTruthy();
    expect(screen.getByRole("meter").firstElementChild!.className).toContain("bg-warning");
  });

  it("asks before restarting it", async () => {
    machine({ state: "awake" });
    await show();
    await click(button("Reiniciar"));
    expect(server().requests).not.toContain("POST /machine/restart");
    await click(button("Reiniciar", screen.getByRole("alertdialog")));
    expect(server().requests).toContain("POST /machine/restart");
    expect(row("Despertando…")).toBeTruthy();
  });

  it("asks before deleting it, and mentions the messages that wait only if there are any", async () => {
    machine({ state: "awake", queuedMessages: 0 });
    await show();
    await click(button("Borrar todo…"));
    let dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Tus conversaciones se conservan para leerlas.");
    expect(dialog.textContent).not.toContain(c.wipeQueued);
    await click(button("Cancelar", dialog));
    expect(server().requests).not.toContain("DELETE /machine");
    machine({ queuedMessages: 2 });
    await click(button("Borrar todo…"));
    dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain(`para leerlas. ${c.wipeQueued} No se puede deshacer.`);
    await click(button("Borrar todo", dialog));
    expect(server().requests).toContain("DELETE /machine");
  });
});

describe("your computers", () => {
  it("lists the ones that wait first, then this one and the rest", async () => {
    await show();
    server().add("Casa", "approved", { platform: "macos", lastSeenAt: new Date(Date.now() - 3 * 3_600_000).toISOString() });
    server().add("Oficina", "approved", { location: "Madrid, Madrid, ES" });
    server().add("Portátil", "pending", { platform: "linux" });
    await settle();
    fireEvent.click(button("Más tarde", screen.getByRole("alertdialog")));
    const group = screen.getByText("Tus equipos").closest("section")!;
    const names = [...group.querySelectorAll("[data-setting-row] > div > [data-setting-label]")].map((e) => e.textContent);
    expect(names).toEqual(["Portátil", "TrabajoEste equipo", "Casa", "Oficina"]);
    expect(row("Portátil").textContent).toContain("Linux · Miami, Estados Unidos · ahora mismo. Quiere usar tus claves.");
    expect(row("Casa").textContent).toContain("macOS · Miami, Estados Unidos · visto hace 3 h");
    expect(row("Oficina").textContent).toContain("Windows · Madrid, España · visto ahora");
  });

  it("asks once whether a new one is the user's, and approves it", async () => {
    await show();
    const other = server().add("Portátil", "pending");
    await settle();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Portátil, con Windows, acaba de entrar en tu cuenta desde Miami, Estados Unidos.");
    await click(button("Aprobar", dialog));
    expect(server().devices.find((d) => d.id === other.id)?.status).toBe("approved");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("removes one that isn't the user's and opens the account", async () => {
    await show();
    const other = server().add("Portátil", "pending");
    await settle();
    await click(button("No es mío", screen.getByRole("alertdialog")));
    expect(server().devices.find((d) => d.id === other.id)?.status).toBe("revoked");
    expect(openAccount).toHaveBeenCalledOnce();
  });

  it("offers to sign out everywhere when that one used this same session", async () => {
    await show();
    server().add("Portátil", "pending");
    await settle();
    server().sameSession = true;
    await click(button("No es mío", screen.getByRole("alertdialog")));
    await click(button("Cerrar todas las sesiones"));
    expect(world.loggedOut).toBe(1);
    expect(openAccount).not.toHaveBeenCalled();
  });

  it("asks before removing one", async () => {
    await show();
    const casa = server().add("Casa");
    await settle();
    await click(button("Quitar", row("Casa")));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("cámbialas también en cada proveedor");
    await click(button("Quitar", dialog));
    expect(server().devices.find((d) => d.id === casa.id)?.status).toBe("revoked");
  });

  it("changes this one's name", async () => {
    await show();
    await click(button("Cambiar nombre"));
    fireEvent.change(screen.getByRole("textbox", { name: "Nombre de este equipo" }), { target: { value: "Oficina" } });
    await click(button("Guardar", screen.getByRole("textbox", { name: "Nombre de este equipo" }).closest("form")!));
    expect(server().me?.name).toBe("Oficina");
    expect(row("Oficina")).toBeTruthy();
  });

  it("says how to approve this one, with a code by email", async () => {
    server().add("Casa");
    server().mail = "yolanda@example.com";
    server().put(OPENAI, "sk-casa", true);
    await show();
    const r = row("Trabajo");
    expect(r.textContent).toContain("Falta aprobarlo para que reciba tus claves. Hazlo desde Casa, o con un código que te enviamos por correo.");
    await click(button("Enviar código", r));
    expect(screen.getByText("Lo enviamos a y•••••@example.com. Caduca en 10 minutos.")).toBeTruthy();
    const field = screen.getByRole("textbox", { name: "Escribe el código" });
    fireEvent.change(field, { target: { value: "99 99 99" } });
    await click(button("Confirmar"));
    expect(screen.getByText(c.codeWrong)).toBeTruthy();
    fireEvent.change(field, { target: { value: "042317" } });
    await click(button("Confirmar"));
    expect(server().me?.status).toBe("approved");
    expect(screen.queryByText("Escribe el código")).toBeNull();
    expect(row("OpenAI").textContent).toContain("En la nube y en este equipo");
  });

  it("sends another code after a minute, and says what each one has left", async () => {
    server().add("Casa");
    server().mail = "yolanda@example.com";
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      await show();
      await click(button("Enviar código"));
      const pass = async (s: number) => {
        act(() => void vi.advanceTimersByTime(s * 1000));
        await settle();
      };
      expect((button("Reenviar en 60 s") as HTMLButtonElement).disabled).toBe(true);
      await pass(18);
      expect(button("Reenviar en 42 s")).toBeTruthy();
      await pass(42);
      expect(screen.getByText(/Caduca en 9 minutos\./)).toBeTruthy();
      await click(button("Reenviar código"));
      expect(server().mailed).toEqual(["es-ES", "es-ES"]);
      expect(button("Reenviar en 60 s")).toBeTruthy();
      expect(screen.getByText(/Caduca en 10 minutos\./)).toBeTruthy();
      await pass(570);
      expect(screen.getByText(/Caduca en 30 segundos\./)).toBeTruthy();
      fireEvent.change(screen.getByRole("textbox", { name: "Escribe el código" }), { target: { value: "999999" } });
      await click(button("Confirmar"));
      expect(screen.getByRole("alert").textContent).toBe(c.codeWrong);
      await pass(30);
      expect(screen.getByRole("alert").textContent).toBe(c.codeExpired);
      expect(screen.queryByRole("textbox", { name: "Escribe el código" })).toBeNull();
      expect(button("Enviar código")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes the time left from the server, for a code asked for before", async () => {
    server().add("Casa");
    server().mail = "yolanda@example.com";
    await show();
    await click(button("Enviar código"));
    cleanup();
    server().ahead = 55_000;
    await show();
    await click(button("Enviar código"));
    expect(server().mailed).toHaveLength(1);
    expect(screen.getByText(/Caduca en 9 minutos\./)).toBeTruthy();
  });

  it("offers to try again when the email didn't go, and says when there are no more today", async () => {
    server().add("Casa");
    server().mail = "yolanda@example.com";
    server().mailFails = "mail_failed";
    await show();
    await click(button("Enviar código"));
    expect(screen.getByRole("alert").textContent).toBe(c.mailFailed);
    server().mailFails = "mail_quota";
    await click(button("Reintentar"));
    expect(screen.getByRole("alert").textContent).toBe(c.mailQuota);
    server().mailFails = null;
    await click(button("Enviar código"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Escribe el código" })).toBeTruthy();
  });

  it("stops offering the code when the server has no mail", async () => {
    server().add("Casa");
    await show();
    await click(button("Enviar código"));
    expect(screen.queryByRole("button", { name: "Enviar código" })).toBeNull();
    expect(row("Trabajo").textContent).toContain("Hazlo desde Casa.");
  });

  it("can be added again after being removed", async () => {
    await show();
    server().add("Casa");
    server().me!.status = "revoked";
    await settle();
    expect(row("Trabajo").textContent).toContain(c.removedHere);
    await click(button("Añadirlo de nuevo"));
    expect(server().me?.status).toBe("pending");
  });
});

describe("provider keys", () => {
  const choose = async (provider: string, option: string) => {
    fireEvent.click(button(provider));
    await click(screen.getByRole("menuitemradio", { name: new RegExp(option) }));
  };

  it("goes to the cloud, to every computer and back, saying where it is", async () => {
    await show({ openai: "sk-1" });
    expect(row("OpenAI").textContent).toContain("No sale de aquí");
    await choose("OpenAI", "También en la nube");
    expect(server().secrets.get(OPENAI)).toMatchObject({ devices: false });
    expect(row("OpenAI").textContent).toContain("En la nube y en este equipo");
    await choose("OpenAI", "En todos tus equipos");
    server().add("Casa", "approved", { syncedAt: new Date(Date.now() + 1000).toISOString() });
    await settle();
    expect(row("OpenAI").textContent).toContain("En la nube, Casa y Trabajo");
    await choose("OpenAI", "También en la nube");
    expect(row("OpenAI").textContent).toContain("En la nube y en este equipo. Copia sin actualizar en Casa.");
    await choose("OpenAI", "Solo en este equipo");
    await click(button("Cancelar", screen.getByRole("alertdialog")));
    expect(server().secrets.has(OPENAI)).toBe(true);
    await choose("OpenAI", "Solo en este equipo");
    await click(button("Dejar solo aquí", screen.getByRole("alertdialog")));
    expect(server().secrets.has(OPENAI)).toBe(false);
    expect(row("OpenAI").textContent).toContain("No sale de aquí");
  });

  it("says from where it's deleted", async () => {
    await show({ openai: "sk-1" });
    await choose("OpenAI", "En todos tus equipos");
    server().add("Casa", "approved", { syncedAt: new Date(Date.now() + 1000).toISOString() });
    await settle();
    await choose("OpenAI", "Solo en este equipo");
    expect(screen.getByRole("alertdialog").textContent).toContain("Se borra de: la nube y Casa. Este equipo la conserva.");
  });

  it("asks before this computer's key replaces the others'", async () => {
    server().put(OPENAI, "sk-shared", true);
    await show({ openai: "sk-own" });
    expect(row("OpenAI").textContent).toContain("En la nube. Este equipo usa otra clave.");
    expect(button("OpenAI").textContent).toBe("Solo en este equipo");
    await choose("OpenAI", "En todos tus equipos");
    expect(server().secrets.get(OPENAI)?.value).toBe("sk-shared");
    await click(button("Cambiarla", screen.getByRole("alertdialog")));
    expect(server().secrets.get(OPENAI)?.value).toBe("sk-own");
  });

  it("offers every computer only for a key that means the same in all of them", async () => {
    await show({ openai: "sk-1", custom: "ck-1", ollama: "local" });
    fireEvent.click(button("OpenAI"));
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(3);
    fireEvent.click(button("OpenAI"));
    fireEvent.click(button(getTranslations("es-ES").settings.customProviderName));
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
    expect(within(row("Ollama")).queryByRole("button")).toBeNull();
  });

  it("can't share from a computer that waits for approval", async () => {
    server().add("Casa");
    server().put(OPENAI, "sk-casa", true);
    await show({ openai: "sk-own" });
    expect(button("OpenAI").textContent).toBe("Solo en este equipo");
    await choose("OpenAI", "En todos tus equipos");
    await choose("OpenAI", "También en la nube").catch(() => undefined);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(server().puts).toEqual([]);
  });
});

describe("GitHub and Claude Code", () => {
  const GITHUB = "GITHUB_TOKEN";
  const CLAUDE = "CLAUDE_CODE_OAUTH_TOKEN";
  const group = (title: string) => screen.getByText(title, { selector: "h3" }).closest("section")!;
  const connected = (token = "gho_1") => {
    world.github = "octocat";
    server().kept.set("gh", token);
  };
  const choose = async (name: string, option: string) => {
    fireEvent.click(button(name));
    await click(screen.getByRole("menuitemradio", { name: new RegExp(option) }));
  };

  it("sends GitHub's sign-in to the cloud only once the user chooses it", async () => {
    connected();
    await show();
    expect(row("Conectado en este equipo como octocat").textContent).toContain("No sale de aquí");
    expect(server().puts).toEqual([]);
    await choose("GitHub", "También en la nube");
    expect(server().secrets.get(GITHUB)).toMatchObject({ value: "gho_1", devices: false });
    expect(row("Conectado en este equipo como octocat").textContent).toContain("En la nube y en este equipo");
    // With the account's, there's nothing to paste.
    expect(within(group("GitHub")).queryByRole("button", { name: c.addToken })).toBeNull();
    expect(screen.queryByText(c.tokenMissing)).toBeNull();
  });

  it("keeps a token pasted before, and asks before changing it", async () => {
    server().put(GITHUB, "ghp_pasted", false);
    connected();
    await show();
    expect(row(c.ownToken).textContent).toContain(c.cloudUsesThis);
    expect(button("GitHub").textContent).toBe("Solo en este equipo");
    await choose("GitHub", "También en la nube");
    expect(screen.getByRole("alertdialog").textContent).toContain(c.replaceTokenTitle);
    await click(button("Cancelar", screen.getByRole("alertdialog")));
    expect(server().secrets.get(GITHUB)?.value).toBe("ghp_pasted");
    await choose("GitHub", "También en la nube");
    await click(button("Cambiarla", screen.getByRole("alertdialog")));
    expect(server().secrets.get(GITHUB)?.value).toBe("gho_1");
  });

  it("takes a pasted token without an account, and removes it", async () => {
    await show();
    await click(button(c.addToken, group("GitHub")));
    const field = screen.getByLabelText(`GitHub: ${c.tokenPlaceholder}`);
    expect(field.getAttribute("type")).toBe("password");
    fireEvent.change(field, { target: { value: " ghp_1 " } });
    await click(button(c.saveToCloud));
    expect(server().secrets.get(GITHUB)).toMatchObject({ value: "ghp_1", devices: false });
    expect(row(c.ownToken).textContent).toContain("En la nube");
    await click(button("Quitar", row(c.ownToken)));
    await click(button("Quitar", screen.getByRole("alertdialog")));
    expect(server().secrets.has(GITHUB)).toBe(false);
  });

  it("doesn't offer to copy a sign-in that renews itself", async () => {
    connected("ghu_1");
    server().renews = true;
    await show();
    expect(row("Conectado en este equipo como octocat").textContent).toContain(c.githubRenews);
    expect(screen.queryByRole("button", { name: "GitHub" })).toBeNull();
    // Nor says that this account could be used.
    expect(row(c.tokenMissing).textContent).toBe(`${c.tokenMissing}${c.tokenMissingDesc}${c.addToken}`);
  });

  it("says that the cloud is missing a token while the account is only here", async () => {
    connected();
    await show();
    const missing = row(c.tokenMissing);
    expect(missing.textContent).toContain("O elige arriba «También en la nube» para usar esta cuenta.");
    await click(button(c.addToken, missing));
    const link = screen.getByRole("link", { name: c.createToken }) as HTMLAnchorElement;
    const asks = new URL(link.href);
    expect(asks.origin + asks.pathname).toBe("https://github.com/settings/personal-access-tokens/new");
    expect(Object.fromEntries(asks.searchParams)).toEqual({ name: "Nyxs Cloud", contents: "write", pull_requests: "write" });
    fireEvent.change(screen.getByLabelText(`GitHub: ${c.tokenPlaceholder}`), { target: { value: "github_pat_1" } });
    await click(button(c.saveToCloud));
    expect(server().secrets.get(GITHUB)).toMatchObject({ value: "github_pat_1", devices: false });
    expect(screen.queryByText(c.tokenMissing)).toBeNull();
    expect(row(c.ownToken).textContent).toContain(c.cloudUsesThis);
    // One that ran out, or that lacks a permission.
    await click(button(c.changeToken, row(c.ownToken)));
    fireEvent.change(screen.getByLabelText(`GitHub: ${c.tokenPlaceholder}`), { target: { value: "github_pat_2" } });
    await click(button(c.saveToCloud));
    expect(server().secrets.get(GITHUB)?.value).toBe("github_pat_2");
  });

  it("opens with the token's field ready, when a notice asks for it", async () => {
    expect(resolveSection(GITHUB_TOKEN_SETTING)).toEqual({ section: "code", anchor: GITHUB_TOKEN_SETTING });
    connected();
    requestSettingHighlight(GITHUB_TOKEN_SETTING);
    await show();
    expect(document.activeElement).toBe(screen.getByLabelText(`GitHub: ${c.tokenPlaceholder}`));
    // Once: the next time Settings opens as always.
    cleanup();
    await show();
    expect(screen.queryByLabelText(`GitHub: ${c.tokenPlaceholder}`)).toBeNull();
  });

  it("opens the field also to change the account's, sent before", async () => {
    connected();
    await show();
    await choose("GitHub", "También en la nube");
    act(() => requestSettingHighlight(GITHUB_TOKEN_SETTING));
    fireEvent.change(screen.getByLabelText(`GitHub: ${c.tokenPlaceholder}`), { target: { value: "github_pat_1" } });
    await click(button(c.saveToCloud));
    expect(server().secrets.get(GITHUB)?.value).toBe("github_pat_1");
    expect(row(c.ownToken).textContent).toContain(c.cloudUsesThis);
  });

  it("connects Claude Code in the browser, here and in the cloud, and says so before", async () => {
    await show();
    expect(row("Claude Code").textContent).toContain("se guarda en este equipo y en la nube");
    await click(button(c.connect, row("Claude Code")));
    expect(row("Claude Code").textContent).toContain(c.claudeWaiting);
    server().kept.set("claude", "sk-ant-oat01-1");
    world.claude!({ outcome: "connected" });
    await settle();
    expect(row("Claude Code").textContent).toContain("En la nube y en este equipo");
    expect(button("Claude Code").textContent).toBe("También en la nube");
    expect(server().secrets.get(CLAUDE)).toMatchObject({ value: "sk-ant-oat01-1", devices: false });
    await choose("Claude Code", "En todos tus equipos");
    expect(server().secrets.get(CLAUDE)).toMatchObject({ value: "sk-ant-oat01-1", devices: true });
    await click(button("Desconectar", row("Claude Code")));
    expect(server().kept.has("claude")).toBe(false);
    expect(server().secrets.has(CLAUDE)).toBe(true);
    await click(button(c.useHere, row("Claude Code")));
    expect(server().kept.get("claude")).toBe("sk-ant-oat01-1");
  });

  it("leaves as it was one that was already connected only here", async () => {
    server().kept.set("claude", "sk-ant-oat01-1");
    await show();
    expect(button("Claude Code").textContent).toBe("Solo en este equipo");
    expect(server().puts).toEqual([]);
  });

  it("stays connected here when the cloud doesn't take it, and tries again", async () => {
    await show();
    await click(button(c.connect, row("Claude Code")));
    server().kept.set("claude", "sk-ant-oat01-1");
    server().refuses = "too_many_secrets";
    world.claude!({ outcome: "connected" });
    await settle();
    expect(row("Claude Code").textContent).toContain(c.claudeNotSent);
    expect(screen.getByRole("alert").textContent).toContain("too_many_secrets");
    expect(server().secrets.has(CLAUDE)).toBe(false);
    server().refuses = null;
    await click(button("Reintentar", row("Claude Code")));
    expect(server().secrets.get(CLAUDE)).toMatchObject({ devices: false });
    expect(row("Claude Code").textContent).toContain("En la nube y en este equipo");
  });

  it("goes by itself when there was no connection", async () => {
    await show();
    await click(button(c.connect, row("Claude Code")));
    server().kept.set("claude", "sk-ant-oat01-1");
    server().down = true;
    world.claude!({ outcome: "connected" });
    await settle();
    expect(row("Claude Code").textContent).toContain(c.claudeNotSent);
    expect(button("Desconectar", row("Claude Code"))).toBeTruthy();
    server().down = false;
    await settle();
    expect(server().secrets.get(CLAUDE)).toMatchObject({ devices: false });
    expect(row("Claude Code").textContent).toContain("En la nube y en este equipo");
  });

  it("can be called off", async () => {
    await show();
    await click(button(c.connect, row("Claude Code")));
    await click(button("Cancelar", row("Claude Code")));
    expect(row("Claude Code").textContent).toContain(c.claudeConnectDesc);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    [{ outcome: "notInstalled" }, c.claudeNotInstalled],
    [{ outcome: "failed", detail: "" }, c.claudeFailed],
    [{ outcome: "failed", detail: "OAuth error: Invalid code" }, "No se pudo conectar: OAuth error: Invalid code"],
  ])("leaves the field to paste one when it can't (%o)", async (out, said) => {
    await show();
    await click(button(c.connect, row("Claude Code")));
    world.claude!(out);
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(said);
    fireEvent.change(screen.getByLabelText(`Claude Code: ${c.tokenPlaceholder}`), { target: { value: "sk-ant-oat01-2" } });
    await click(button(c.saveToCloud));
    expect(server().secrets.get(CLAUDE)).toMatchObject({ value: "sk-ant-oat01-2", devices: false });
    expect(screen.queryByRole("alert")).toBeNull();
    // As connecting does: here too.
    expect(server().kept.get("claude")).toBe("sk-ant-oat01-2");
    expect(row("Claude Code").textContent).toContain("En la nube y en este equipo");
  });

  it("is found in the search as it's shown", async () => {
    await show();
    const found = (q: string) => searchSettings(q, getTranslations("es-ES")).map((r) => JSON.stringify(r)).join();
    expect(found("setup-token")).toContain(c.agentsHeading);
    expect(found("agentes y github")).not.toContain(c.accountsHeading);
  });
});
