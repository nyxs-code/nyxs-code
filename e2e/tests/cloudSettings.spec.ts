import { mkdirSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { CloudServer } from "../cloud";
import { test, expect, USER } from "../fixtures";

/** What these tests use of fakeAccount.ts. Its own types bring the whole app to this folder's
 *  typecheck. */
interface FakeAccount {
  devices: { name: string; status: string }[];
  secrets: Map<string, { value: string; devices: boolean }>;
  machine: object;
  requests: string[];
  puts: object[];
  mail: string | null;
  mailFails: "mail_failed" | "mail_quota" | null;
  mailed: string[];
  refuses: string | null;
  everything: { status: number } | null;
  add: (name: string, status?: string, more?: { platform?: string; location?: string; syncedAt?: string }) => void;
  put: (key: string, value: string, devices: boolean) => void;
  fetch: (url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<Response>;
}
interface MachineInfo {
  state: string;
  detail: string | null;
  progress: number | null;
  waking: boolean;
  diskBytes: number;
  diskLimitBytes: number;
}
const FAKE = "../../src/lib/cloud/__tests__/fakeAccount.ts";

// Settings › Code › Cloud environments: the account's cloud computer, its other computers and
// GitHub's sign-in; and Settings › Providers: where each one works. Against a server that follows the real one's rules (fakeAccount.ts). With NYXS_SHOTS=<folder>
// it leaves a picture of each state there.

const SHOTS = process.env.NYXS_SHOTS;
const GB = 1024 ** 3;
const OPENAI = "OPENAI_API_KEY";

async function shot(page: Page, name: string, group?: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  if (group) await page.getByRole("heading", { level: 3, name: group, exact: true }).evaluate((h) => h.scrollIntoView({ block: "start", behavior: "instant" }));
  await page.mouse.move(0, 0);
  await page.waitForTimeout(350); // the fades
  await page.screenshot({ path: `${SHOTS}/ajustes-${name}.png` });
}

/** Opens the app on that page as the computer `name`, in Spanish, with these providers' keys. */
async function open(page: Page, app: () => Promise<void>, server: FakeAccount, name: string, keys: Record<string, string> = {}, theme = "light", more: { github?: boolean; claudeCode?: boolean; codex?: boolean; section?: "nube" | "providers" } = {}): Promise<Locator> {
  await page.setViewportSize({ width: 1408, height: 1054 });
  await app();
  await page.route("https://api.nyxs.dev/api/cloud/**", async (route) => {
    const req = route.request();
    const grant = await req.headerValue("x-nyxs-device");
    const res = await server.fetch(req.url(), { method: req.method(), headers: grant ? { "X-Nyxs-Device": grant } : {}, body: req.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: "application/json", body: await res.text() });
  });
  await page.addInitScript(
    ({ uid, keys, more }) => {
      const seed = (window as unknown as { __E2E_SEED__: { secrets: Record<string, string>; claudeCode?: boolean; codex?: boolean } }).__E2E_SEED__;
      const { secrets } = seed;
      if (more.claudeCode !== undefined) seed.claudeCode = more.claudeCode;
      if (more.codex) seed.codex = true;
      if (more.github) secrets["mcp-oauth:gh"] = "gho_e2e";
      delete secrets[`provider:${uid}:deepseek`];
      for (const [id, key] of Object.entries(keys)) secrets[`provider:${uid}:${id}`] = key;
    },
    { uid: USER.uid, keys, more },
  );
  await page.evaluate(
    ({ uid, name, theme, github, section }) => {
      if (github) localStorage.setItem(`optimicer.mcp.v1::${uid}`, JSON.stringify([{ id: "gh", name: "GitHub", url: "https://api.githubcopilot.com/mcp/", oauth: true, enabled: true }]));
      localStorage.setItem("nyxs.language.v1", "es-ES");
      localStorage.setItem("nyxs.deviceName.v1", name);
      localStorage.setItem("nyxs.theme.v1", theme);
      localStorage.setItem(`nyxs.theme.v1::${uid}`, theme);
      sessionStorage.setItem("nyxs.onboarding.openSettings", section);
    },
    { uid: USER.uid, name, theme, github: more.github === true, section: more.section ?? "nube" },
  );
  await page.reload();
  const pane = page.locator("[data-settings-pane]");
  await expect(pane.getByText(more.section === "providers" ? "Agentes de programación" : "Entornos en la nube")).toBeVisible({ timeout: 30_000 });
  return pane;
}

const row = (pane: Locator, label: string) => pane.locator("[data-setting-row]", { has: pane.page().locator("[data-setting-label]", { hasText: new RegExp(`^${label}`) }) }).first();
/** Its rows only: "Trabajo" is also how other settings start. */
const devices = (pane: Locator) => pane.locator("section", { has: pane.page().getByRole("heading", { name: "Tus equipos", exact: true }) });
const ask = (page: Page) => page.getByRole("alertdialog");
async function choose(page: Page, pane: Locator, provider: string, option: string): Promise<void> {
  await pane.getByRole("button", { name: provider, exact: true }).click();
  await page.getByRole("menuitemradio", { name: option }).click();
}

let server: FakeAccount;
test.beforeEach(async () => {
  const fake = (await import(FAKE)) as { FakeAccount: new () => FakeAccount };
  server = new fake.FakeAccount();
});

test("the cloud computer in each of its states", async ({ page, app }) => {
  test.setTimeout(150_000);
  const pane = await open(page, app, server, "Trabajo");
  const group = "Tu ordenador en la nube";
  const states: [string, Partial<MachineInfo>, string][] = [
    ["01-sin-crear", { state: "new" }, "Sin crear"],
    ["02-despierto", { state: "awake", diskBytes: 6.2 * GB, diskLimitBytes: 20 * GB }, "6,2 GB de 20 GB"],
    ["03-poco-espacio", { state: "awake", diskBytes: 18.7 * GB }, "Queda poco espacio"],
    ["04-dormido", { state: "asleep", diskBytes: 6.2 * GB }, "Dormido"],
    ["05-despertando", { state: "waking" }, "Despertando…"],
    ["06-recuperando", { state: "restoring", progress: 42 }, "Recuperando tus archivos · 42 %"],
    ["07-esperando-sitio", { state: "asleep", progress: null, waking: true, detail: "box_full" }, "Esperando sitio"],
    ["08-no-desperto", { state: "asleep", waking: false, detail: "start_failed" }, "Tus archivos siguen guardados"],
    ["09-falta-el-disco", { state: "asleep", detail: "disk_missing" }, "No encontramos el disco"],
  ];
  for (const [name, machine, text] of states) {
    Object.assign(server.machine, machine);
    // It looks each 15 s; opened again, at once.
    await page.evaluate(() => sessionStorage.setItem("nyxs.onboarding.openSettings", "nube"));
    await page.reload();
    await expect(pane.getByText(text)).toBeVisible({ timeout: 30_000 });
    await shot(page, name, group);
  }
  expect(server.requests.filter((r) => r.includes("/machine") && r !== "GET /machine")).toEqual([]);

  Object.assign(server.machine, { state: "awake", detail: null, queuedMessages: 1 });
  await page.evaluate(() => sessionStorage.setItem("nyxs.onboarding.openSettings", "nube"));
  await page.reload();
  await pane.getByRole("button", { name: "Reiniciar" }).click();
  await shot(page, "10-reiniciar");
  await ask(page).getByRole("button", { name: "Cancelar" }).click();
  await pane.getByRole("button", { name: "Borrar todo…" }).click();
  await expect(ask(page)).toContainText("Los mensajes que esperan en cola no se enviarán. No se puede deshacer.");
  await shot(page, "11-borrar-todo");
  await ask(page).getByRole("button", { name: "Cancelar" }).click();
  expect(server.requests).not.toContain("DELETE /machine");
});

test("the account's other computers", async ({ page, app }) => {
  test.setTimeout(120_000);
  const pane = await open(page, app, server, "Trabajo");
  // This one first: the account's first computer needs no approval, and any other does.
  await expect.poll(() => server.devices.find((d) => d.name === "Trabajo")?.status, { timeout: 30_000 }).toBe("approved");
  // Another two sign in: one waits, the other has everything.
  server.add("Casa", "approved", { platform: "macos", location: "Miami, Florida, US" });
  server.add("Portátil", "pending", { platform: "linux", location: "Madrid, Madrid, ES" });
  await expect(ask(page)).toContainText("Portátil, con Linux, acaba de entrar en tu cuenta desde Madrid, España.", { timeout: 30_000 });
  await shot(page, "22-es-tuyo");
  await ask(page).getByRole("button", { name: "Más tarde" }).click();
  await shot(page, "23-tus-equipos", "Tus equipos");
  await row(pane, "Casa").getByRole("button", { name: "Quitar" }).click();
  await shot(page, "24-quitar");
  await ask(page).getByRole("button", { name: "Cancelar" }).click();
  await pane.getByRole("button", { name: "Cambiar nombre" }).click();
  await shot(page, "25-cambiar-nombre", "Tus equipos");
  await page.keyboard.press("Escape");
  await row(pane, "Portátil").getByRole("button", { name: "Aprobar" }).click();
  await expect(row(pane, "Portátil")).toContainText("visto");
});

test("a provider is connected once, here and in the cloud", async ({ page, app }) => {
  test.setTimeout(120_000);
  const pane = await open(page, app, server, "Trabajo", { groq: "gk-groq", ollama: "local", "claude-code": "subscription", "codex-cli": "connected" }, "dark", { claudeCode: true, codex: true, section: "providers" });
  const back = () => pane.getByRole("button", { name: "Proveedores", exact: true }).last().click();
  await expect(row(pane, "Claude Code")).toContainText("Falta conectar la nube");
  await expect(row(pane, "Groq")).toContainText("Solo este equipo");
  await shot(page, "20-proveedores");

  // Claude Code and Codex, in the browser.
  await row(pane, "Claude Code").getByRole("button", { name: "Conectar la nube" }).click();
  await expect(row(pane, "Nube y proyectos")).toContainText("Termina en el navegador…");
  await shot(page, "21-claude-conectando");
  await expect(row(pane, "Nube y proyectos")).toContainText("usan tu suscripción. Hasta el", { timeout: 15_000 });
  expect(server.secrets.get("CLAUDE_CODE_OAUTH_TOKEN")).toMatchObject({ value: "sk-ant-oat01-e2e", devices: false });
  await shot(page, "26-claude-conectado");
  await back();
  await row(pane, "Codex CLI").getByRole("button", { name: "Conectar la nube" }).click();
  await expect(row(pane, "Nube y proyectos")).toContainText("Apruébalo en el navegador.");
  await shot(page, "27-codex-conectando");
  await expect(row(pane, "Nube")).toContainText("usan tu plan de ChatGPT", { timeout: 15_000 });
  await shot(page, "28-codex-conectado");
  await back();

  // A key goes with what it's pasted.
  const add = row(pane, "OpenAI");
  await add.scrollIntoViewIfNeeded();
  await add.getByRole("button", { name: "Conectar", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "OpenAI" });
  await dialog.getByPlaceholder("OpenAI Clave API").fill("sk-openai");
  await shot(page, "29-clave");
  await dialog.getByRole("button", { name: "Conectar", exact: true }).click();
  await expect(pane.getByRole("switch", { name: "Nube y proyectos" })).toBeChecked();
  expect(server.secrets.get(OPENAI)).toMatchObject({ value: "sk-openai", devices: false });
  await pane.getByRole("switch", { name: "Tus otros equipos" }).click();
  await expect.poll(() => server.secrets.get(OPENAI)?.devices).toBe(true);
  await back();
  await expect(row(pane, "OpenAI")).toContainText("Este equipo, nube y proyectos");
  await shot(page, "70-todo-conectado");
});

test("a computer that waits to be approved", async ({ page, app }) => {
  test.setTimeout(120_000);
  server.add("Trabajo");
  server.add("Casa");
  server.mail = USER.email;
  server.put(OPENAI, "sk-shared", true);
  const pane = await open(page, app, server, "Portátil", {}, "dark");
  await expect(row(pane, "Portátil")).toContainText("Hazlo desde Trabajo o Casa, o con un código que te enviamos por correo.");
  await shot(page, "30-sin-aprobar", "Tus equipos");
  server.mailFails = "mail_quota";
  await pane.getByRole("button", { name: "Enviar código" }).click();
  await expect(pane.getByRole("alert")).toContainText("Hoy no se pueden enviar más códigos.");
  await shot(page, "33-sin-cupo-de-correos", "Tus equipos");
  server.mailFails = "mail_failed";
  await pane.getByRole("button", { name: "Enviar código" }).click();
  await expect(pane.getByRole("alert")).toContainText("No se pudo enviar el correo.");
  await shot(page, "34-correo-fallido", "Tus equipos");
  server.mailFails = null;
  await pane.getByRole("button", { name: "Reintentar" }).click();
  await expect(pane.getByRole("button", { name: /^Reenviar en \d+ s$/ })).toBeDisabled();
  await expect(pane.getByText("Caduca en 10 minutos.")).toBeVisible();
  expect(server.mailed).toEqual(["es-ES"]);
  await shot(page, "35-cuenta-atras", "Tus equipos");
  const code = pane.getByRole("textbox", { name: "Escribe el código" });
  await code.fill("123456");
  await pane.getByRole("button", { name: "Confirmar" }).click();
  await expect(pane.getByText("Ese no es el código.")).toBeVisible();
  await shot(page, "31-codigo", "Tus equipos");
  // Only the page's clock moves on.
  const sent = Date.now();
  await page.clock.setFixedTime(sent + 130_000);
  await expect(pane.getByRole("button", { name: "Reenviar código" })).toBeEnabled();
  await expect(pane.getByText("Caduca en 8 minutos.")).toBeVisible();
  await shot(page, "36-reenviar", "Tus equipos");
  await page.clock.setFixedTime(sent + 700_000);
  await expect(pane.getByRole("alert")).toHaveText("Ese código ya no sirve. Pide otro.");
  await shot(page, "37-caducado", "Tus equipos");
  await pane.getByRole("button", { name: "Enviar código" }).click();
  await code.fill("042317");
  await code.press("Enter");
  await expect(pane.getByRole("button", { name: "Enviar código" })).toHaveCount(0);
  await shot(page, "32-aprobado", "Tus equipos");
  await pane.getByRole("button", { name: "Abrir Proveedores" }).click();
  await expect(row(pane, "OpenAI")).toContainText("Este equipo, nube y proyectos");
});

test("a computer that had another key, and one that was removed", async ({ page, app }) => {
  test.setTimeout(120_000);
  server.put(OPENAI, "sk-shared", true);
  const pane = await open(page, app, server, "Trabajo", { openai: "sk-own" }, "dark", { section: "providers" });
  await row(pane, "OpenAI").getByRole("button").click();
  await expect(row(pane, "Nube y proyectos")).toContainText("La nube usa otra clave.");
  await shot(page, "40-otra-clave");
  await pane.getByRole("button", { name: "Usar la de este equipo" }).click();
  await shot(page, "41-cambiar-la-de-todos");
  await ask(page).getByRole("button", { name: "Cancelar" }).click();
  expect(server.secrets.get(OPENAI)?.value).toBe("sk-shared");
  server.devices.find((d) => d.name === "Trabajo")!.status = "revoked";
  await page.evaluate(() => sessionStorage.setItem("nyxs.onboarding.openSettings", "nube"));
  await page.reload();
  await expect(row(devices(pane), "Trabajo")).toContainText("Se quitó de tu cuenta", { timeout: 30_000 });
  await shot(page, "42-quitado", "Tus equipos");
});

test("GitHub, connected once", async ({ page, app }) => {
  test.setTimeout(120_000);
  const GITHUB = "GITHUB_TOKEN";
  const pane = await open(page, app, server, "Trabajo", {}, "light", { github: true });
  await expect(row(pane, "Conectado en este equipo como octocat")).toContainText("No sale de aquí");
  await expect(row(pane, "Falta un token para la nube").getByRole("button", { name: "Añadir token" })).toBeVisible();
  await shot(page, "60-github", "GitHub");
  expect(server.puts).toEqual([]);
  await choose(page, pane, "GitHub", "En todos tus equipos");
  await expect(row(pane, "Conectado en este equipo como octocat")).toContainText("En la nube y en este equipo");
  await expect(pane.getByText("Falta un token para la nube")).toHaveCount(0);
  expect(server.secrets.get(GITHUB)).toMatchObject({ value: "gho_e2e", devices: true });
  await shot(page, "62-github-conectado", "GitHub");
});

test("a token pasted before, with GitHub not connected", async ({ page, app }) => {
  test.setTimeout(120_000);
  const pane = await open(page, app, server, "Trabajo", {}, "dark");
  await expect(row(pane, "Cuenta de GitHub")).toContainText("Para elegir tus repositorios");
  await shot(page, "63-sin-conectar", "GitHub");
  await pane.getByRole("button", { name: "Añadir token" }).click();
  await expect(pane.getByLabel("GitHub: Pega el token")).toBeVisible();
  await shot(page, "64-pegar-tokens", "GitHub");
  await pane.getByLabel("GitHub: Pega el token").fill("ghp_pasted");
  await page.keyboard.press("Enter");
  await expect(row(pane, "Token de GitHub")).toContainText("En la nube");
  expect(server.secrets.get("GITHUB_TOKEN")).toMatchObject({ value: "ghp_pasted", devices: false });
  await shot(page, "65-token-pegado", "GitHub");
});

for (const [name, status, text] of [
  ["67-aviso-privado", 404, "La nube no puede entrar en tu GitHub, y este repositorio es privado."],
  ["69-aviso-publico", 200, "Sin tu GitHub, la nube podrá leer este repositorio pero no subir cambios."],
] as const)
  test(`the notice of a new session takes to the token's field (${status})`, async ({ page, app }) => {
    test.setTimeout(120_000);
    const sessions = await CloudServer.start();
    try {
      await sessions.serve(page, "Trabajo");
      server.put("DEEPSEEK_API_KEY", "sk", false);
      await open(page, app, server, "Trabajo", {}, status === 404 ? "light" : "dark", { github: true });
      await sessions.allow(page);
      await page.route("https://github.com/acme/**", (route) => route.fulfill({ status, body: "" }));
      await page.evaluate(() => localStorage.setItem("e2e:cloudStart", JSON.stringify({ url: "https://github.com/acme/app", branch: "main", unsent: 0, secrets: 0 })));
      await page.reload();
      await page.locator('[data-fold="machine"]').click();
      await page.getByRole("button", { name: "Nube de Nyxs" }).click();
      await expect(page.getByText(text)).toBeVisible({ timeout: 15_000 });
      await shot(page, name);
      await page.getByRole("button", { name: "Añadir token" }).click();
      const field = page.getByLabel("GitHub: Pega el token");
      await expect(field).toBeFocused();
      // What is above it arrives a moment later.
      await expect(page.getByText("Tu ordenador en la nube")).toBeAttached();
      await page.waitForTimeout(1000);
      await expect(field).toBeFocused();
      await expect(field).toBeInViewport();
      if (status === 404) await shot(page, "68-campo-abierto");
      await field.fill("github_pat_1");
      await field.press("Enter");
      await expect(row(page.locator("[data-settings-pane]"), "Token de GitHub")).toContainText("Es el que usa la nube");
      await page.keyboard.press("Escape");
      await expect(page.getByText(text)).toHaveCount(0);
    } finally {
      sessions.stop();
    }
  });

test("an account without the cloud sees the page as it was", async ({ page, app }) => {
  server.everything = { status: 404 };
  const pane = await open(page, app, server, "Trabajo", { openai: "sk-openai" });
  await expect(pane.getByRole("switch", { name: "OpenAI" })).toBeVisible();
  await expect(pane.getByText("Tu ordenador en la nube")).toHaveCount(0);
  await expect(pane.getByText("Tus equipos")).toHaveCount(0);
  await shot(page, "50-sin-nube", "Entornos en la nube");
});
