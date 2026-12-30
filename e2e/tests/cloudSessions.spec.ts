import { mkdirSync } from "node:fs";
import type { Browser, Page } from "@playwright/test";
import { toolEndMarker, toolStartMarker } from "../../src/lib/toolMarkers";
import { CloudServer } from "../cloud";
import { test, expect, USER, MODEL, type AppOptions } from "../fixtures";

// The sessions in the cloud, in two computers of the same account, against a server that behaves as
// the real one (e2e/cloud.ts). With NYXS_SHOTS=<folder> it leaves a picture of each state there.

const SHOTS = process.env.NYXS_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(350); // the fades
  await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: "allow" });
}

const START = { url: "https://github.com/acme/app", branch: "main", unsent: 3, secrets: 2 };

/** Opens the app as `device`, in Spanish. */
async function open(page: Page, app: (o?: AppOptions) => Promise<void>, server: CloudServer, device: string, opts: { theme?: "dark" | "light"; start?: object | null; repo?: AppOptions["repo"] } = {}): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await server.serve(page, device);
  await app({ permissionMode: "acceptEdits", ...(opts.repo ? { repo: opts.repo } : {}) });
  await server.allow(page);
  await page.evaluate(
    ({ uid, theme, start }) => {
      localStorage.setItem("nyxs.language.v1", "es-ES");
      localStorage.setItem("nyxs.theme.v1", theme);
      localStorage.setItem(`nyxs.theme.v1::${uid}`, theme);
      localStorage.setItem("e2e:cloudStart", JSON.stringify(start));
    },
    { uid: USER.uid, theme: opts.theme ?? "dark", start: opts.start === undefined ? START : opts.start },
  );
  await page.reload();
  await expect(page.getByRole("button", { name: "Nueva sesión", exact: true })).toBeVisible();
}

const box = (page: Page) => page.locator("textarea[data-composer]");
const machineChip = (page: Page) => page.locator('[data-fold="machine"]');
async function chooseCloud(page: Page): Promise<void> {
  await machineChip(page).click();
  await page.getByRole("button", { name: "Nube de Nyxs" }).click();
  await expect(machineChip(page)).toHaveText("Nube de Nyxs");
}

let server: CloudServer;
test.beforeEach(async () => {
  server = await CloudServer.start();
});
test.afterEach(() => server.stop());

const onlySession = () => [...server.cloud.sessions.keys()][0];
const CONTENT = [
  "Voy a mirar cómo se guarda la sesión.\n\n",
  toolStartMarker("t1", "Read", "src/auth/session.ts"),
  toolEndMarker("t1"),
  toolStartMarker("t2", "Bash", "npm test -- auth"),
  toolEndMarker("t2"),
  "\n\nEl token caducaba antes de renovarse: se comparaba en segundos con una hora en milisegundos. ",
].join("");

/** The computer takes the first message and works. */
function reply(id: string, text = CONTENT): void {
  const { cloud } = server;
  const [first] = cloud.waiting(id);
  cloud.setMachine({ state: "awake", waking: false, detail: null, progress: null });
  cloud.take(id, first);
  cloud.event(id, "status", { status: "working" });
  cloud.event(id, "message", {
    message: {
      id: `r-${first}`, role: "assistant", content: text, streaming: true, startedAt: Date.now() - 42_000,
      toolData: { t1: { name: "Read", detail: "src/auth/session.ts" }, t2: { name: "Bash", detail: "npm test -- auth", output: "12 passed" } },
    },
  });
}

test("a session started at work goes on live at home", async ({ page, app, browser, baseURL }) => {
  test.setTimeout(180_000);
  await open(page, app, server, "Trabajo");

  // The menu, and what the cloud won't see.
  await machineChip(page).click();
  await expect(page.getByRole("button", { name: "Nube de Nyxs" })).toBeVisible();
  await shot(page, "2a-menu-donde-trabaja");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Nube de Nyxs" }).click();
  await expect(page.getByText("3 archivos sin subir")).toBeVisible();
  await expect(page.getByRole("button", { name: "Worktree" })).toHaveCount(0);
  await shot(page, "2b-aviso-sin-subir");
  await page.getByRole("button", { name: "Llevarlos también" }).click();
  await expect(page.getByText("Tu rama no cambia", { exact: false })).toBeVisible();
  await shot(page, "2c-se-llevaran");

  // Sent: it is there at once, while the changes go.
  await box(page).fill("El login se cae al volver de una suspensión. Encuentra por qué y arréglalo.");
  await box(page).press("Enter");
  await expect(page.getByText("Subiendo tus cambios…")).toBeVisible();
  await shot(page, "2d-subiendo-cambios");
  await expect(page.getByText("Despertando tu ordenador en la nube…")).toBeVisible();
  await shot(page, "3a-despertando");
  const id = onlySession();
  expect(server.cloud.sessions.get(id)!.row.repo!.branch).toMatch(/^nyxs\/wip-el-login-se-cae/);

  server.cloud.setMachine({ state: "restoring", waking: true, progress: 42 });
  await expect(page.getByText("Recuperando tus archivos · 42 %")).toBeVisible();
  await shot(page, "3b-recuperando");
  server.cloud.setMachine({ state: "asleep", waking: true, progress: null, detail: "box_full" });
  await expect(page.getByText("La nube está llena.", { exact: false })).toBeVisible();
  await shot(page, "3c-nube-llena");
  reply(id);
  await expect(page.getByText("El token caducaba", { exact: false })).toBeVisible();

  // At home.
  const home = await secondPc(browser, baseURL!, page);
  await home.locator("aside").getByRole("button", { name: /^El login se cae/ }).click();
  await expect(home.getByText("El token caducaba", { exact: false })).toBeVisible();
  await expect(home.getByText("desde Trabajo")).toBeVisible();
  await expect(page.getByText("Abierta también en")).toContainText("Casa");
  await expect(home.getByText("Abierta también en")).toContainText("Trabajo");

  // Written word by word, at the end of the text each one has.
  const at = CONTENT.length;
  const more = "Lo cambio y añado una prueba que lo reproduce.";
  server.cloud.delta(id, { messages: [{ id: `r-${server.cloud.asked(id, "message")[0].id}`, text: { at, add: more } }] });
  for (const pc of [page, home]) await expect(pc.getByText(more, { exact: false })).toBeVisible();

  await box(home).fill("Añade también el caso de varias ventanas.");
  await box(home).press("Enter");
  for (const pc of [page, home]) await expect(pc.getByText("En cola · lo leerá al terminar este paso", { exact: false })).toBeVisible();
  await expect(page.getByText("En cola · lo leerá al terminar este paso · desde Casa")).toBeVisible();
  await shot(page, "3d-trabajando-trabajo");
  await shot(home, "3e-trabajando-casa");

  // A question, answered at work.
  server.cloud.event(id, "question", {
    id: "q1",
    questions: [{ question: "¿Dónde guardo la hora de caducidad?", header: "Caducidad", options: [{ label: "En memoria", description: "Se pierde al cerrar" }, { label: "En el llavero", description: "Sobrevive a un reinicio" }] }],
  });
  server.cloud.event(id, "status", { status: "needs_input" });
  for (const pc of [page, home]) await expect(pc.getByText("¿Dónde guardo la hora de caducidad?")).toBeVisible();
  await shot(home, "3f-pregunta");
  await page.getByText("En el llavero").click();
  await page.getByRole("button", { name: /Enviar/ }).last().click();
  for (const pc of [page, home]) await expect(pc.getByText("¿Dónde guardo la hora de caducidad?")).toHaveCount(0);
  const r1 = `r-${server.cloud.asked(id, "message")[0].id}`;
  server.cloud.event(id, "question", { id: "q1", closed: true });
  server.cloud.event(id, "patch", {
    id: r1,
    text: { at: 0, add: `${CONTENT}${more}\n\n${toolStartMarker("t3", "AskUserQuestion", "¿Dónde guardo la hora de caducidad?")}${toolEndMarker("t3")}\n\nHecho: la hora va en el llavero y la prueba pasa.` },
    tools: { t3: { name: "AskUserQuestion", detail: "¿Dónde guardo la hora de caducidad?", output: "¿Dónde guardo la hora de caducidad?\nEn el llavero", answeredFrom: "Trabajo" } },
    unset: ["streaming"],
  });
  server.cloud.take(id, server.cloud.waiting(id)[0]);
  server.cloud.event(id, "status", { status: "done" });
  await expect(home.getByText("la prueba pasa", { exact: false })).toBeVisible();
  const steps = home.locator("[data-message-id]").getByRole("button", { expanded: false });
  for (let i = (await steps.count()) - 1; i >= 0; i--) await steps.nth(i).click().catch(() => undefined);
  await expect(home.getByText("respondida desde Trabajo", { exact: false }).first()).toBeVisible();
  await shot(home, "3g-respondida");

  // Out of reach for a while, and back.
  server.cloud.down = true;
  server.cloud.cut();
  await expect(home.getByText("Sin conexión.", { exact: false })).toBeVisible({ timeout: 15_000 });
  await shot(home, "3h-sin-conexion");
  server.cloud.down = false;
  await expect(home.getByText("Sin conexión.", { exact: false })).toHaveCount(0, { timeout: 40_000 });

  // In light, and its menu.
  await home.evaluate((uid) => { localStorage.setItem("nyxs.theme.v1", "light"); localStorage.setItem(`nyxs.theme.v1::${uid}`, "light"); }, USER.uid);
  await home.reload();
  // Unread when the reply ended before the reload: its dot is part of the name then.
  const row = home.locator("aside").getByRole("button", { name: /^(No leído )?El login se cae/ });
  await row.click();
  await expect(home.getByText("la prueba pasa", { exact: false })).toBeVisible();
  await shot(home, "3i-claro");
  await row.click({ button: "right" });
  await expect(home.getByRole("menuitem", { name: "Eliminar" })).toBeVisible();
  await expect(home.getByRole("menuitem", { name: /Bifurcar|Revertir/ })).toHaveCount(0);
  await shot(home, "3j-menu-claro");

  // Deleted there, gone here.
  await home.getByRole("menuitem", { name: "Eliminar" }).click();
  await expect(home.getByText("No se puede deshacer.", { exact: false })).toBeVisible();
  await shot(home, "3k-borrar-claro");
  await home.getByRole("alertdialog").getByRole("button", { name: "Eliminar" }).click();
  await expect(row).toHaveCount(0);
  await expect(page.locator("aside").getByRole("button", { name: /^El login se cae/ })).toHaveCount(0);
  await expect(page.getByText("la prueba pasa", { exact: false })).toHaveCount(0);
  await home.context().close();
});

/** Another computer of the account, with the app open. */
async function secondPc(browser: Browser, baseURL: string, like: Page): Promise<Page> {
  const context = await browser.newContext({ baseURL, bypassCSP: true, locale: "es-ES", viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const state = await like.evaluate(() => Object.entries(localStorage).filter(([k]) => !k.startsWith("e2e:copy:") && !k.includes("deviceName")));
  const seed = await like.evaluate(() => (window as unknown as { __E2E_SEED__: unknown }).__E2E_SEED__);
  await page.addInitScript(({ state, seed }) => {
    (window as unknown as { __E2E_SEED__: unknown }).__E2E_SEED__ = seed;
    if (sessionStorage.getItem("e2e:seeded")) return;
    sessionStorage.setItem("e2e:seeded", "1");
    for (const [k, v] of state) localStorage.setItem(k, v);
  }, { state, seed });
  await server.serve(page, "Casa");
  await page.route(/^https:\/\//, (route) => {
    const { pathname } = new URL(route.request().url());
    return route.fulfill({ json: pathname === "/api/me" ? { id: Number(USER.uid), email: USER.email, name: "E2E" } : pathname === "/api/sessions" || pathname === "/api/announcements" ? [] : {} });
  });
  await page.goto("/");
  return page;
}

test("says what the cloud does without a repository, and what its model lacks", async ({ page, app }) => {
  test.setTimeout(120_000);
  await open(page, app, server, "Casa", { start: null });
  await machineChip(page).click();
  await expect(page.getByText("Esta carpeta no tiene repositorio remoto: empieza desde cero.")).toBeVisible();
  await shot(page, "2e-sin-remoto");
  await page.evaluate((start) => localStorage.setItem("e2e:cloudStart", JSON.stringify(start)), { ...START, unsent: 0 });
  // The app writes these as it closes: set again as it opens.
  await page.addInitScript(
    ({ uid, model }) => {
      const key = `optimicer.settings.v1::${uid}`;
      const local = { ...model, id: "ollama:llama", name: "Llama", provider: "ollama" };
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), ollama: { baseUrl: "http://localhost:11434/v1", models: [local], enabled: [local.id] } }));
      localStorage.setItem(`optimicer.selectedModel.v1::${uid}`, local.id);
      (window as unknown as { __E2E_SEED__: { secrets: Record<string, string> } }).__E2E_SEED__.secrets[`provider:${uid}:ollama`] = "local";
    },
    { uid: USER.uid, model: MODEL },
  );
  await page.reload();
  await chooseCloud(page);
  await expect(page.getByText("no funciona en la nube. Elige otro modelo.", { exact: false })).toBeVisible();
  await shot(page, "2f-modelo-no-disponible");
});

test("works with several repositories, and gets another in the middle", async ({ page, app }) => {
  test.setTimeout(120_000);
  const repo = { branch: "nyxs/contrato-1a2b", prNumber: 0, ahead: 0, changes: { committed: [], uncommitted: [{ path: "src/contract.ts", added: 6, removed: 2 }] } };
  await open(page, app, server, "Casa", { start: { ...START, secrets: 0 }, repo });
  const API = "C:/e2e/api";
  const WEB = "C:/e2e/web";
  await page.addInitScript(
    ({ uid, folders, starts, origin }) => {
      localStorage.setItem(`optimicer.recentWorkspaces.v1::${uid}`, JSON.stringify(folders));
      localStorage.setItem("e2e:cloudStarts", JSON.stringify(starts));
      localStorage.setItem("e2e:origin", origin);
    },
    {
      uid: USER.uid,
      folders: ["C:/e2e/project", API, WEB],
      starts: { [API]: { ...START, url: "https://github.com/acme/api", branch: "dev", unsent: 1, secrets: 0 }, [WEB]: { ...START, url: "https://github.com/acme/web", unsent: 0, secrets: 0 } },
      origin: START.url,
    },
  );
  await page.reload();
  await chooseCloud(page);
  const main = page.locator('[data-fold="folder"]');
  await main.click();
  const row = (name: string) => page.getByRole("menu").locator(".group", { hasText: `acme/${name}` });
  await expect(row("api")).toBeVisible();
  await row("api").hover();
  await shot(page, "8a-mas-al-pasar");
  await row("api").getByRole("button", { name: "Añadir api" }).click();
  await expect(row("app")).toContainText("principal");
  await row("api").hover();
  await shot(page, "8b-dos-elegidos");
  // The focus was in the button that went away.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator('[data-fold="added"]')).toHaveText("api");
  await expect(page.getByRole("button", { name: "Llevarlos también" })).toHaveCount(2);
  await shot(page, "8c-avisos");
  await page.getByRole("status").filter({ hasText: "api:" }).getByRole("button", { name: "Llevarlos también" }).click();
  await box(page).fill("Cambia el contrato y las dos partes");
  await box(page).press("Enter");
  await expect.poll(() => server.cloud.sessions.size).toBe(1);
  const id = onlySession();
  const kept = server.cloud.sessions.get(id)!;
  expect(kept.row).toMatchObject({ repo: { url: START.url, branch: "main" }, repos: [{ url: "https://github.com/acme/api", branch: expect.stringMatching(/^nyxs\/wip-/) }] });
  reply(id);
  await expect(page.getByText("El token caducaba", { exact: false })).toBeVisible();

  // Under way: its repositories stay by the box, and that menu adds another.
  await main.click();
  await expect(page.getByText("En esta sesión")).toBeVisible();
  await row("web").hover();
  await shot(page, "8d-a-mitad");
  await row("web").getByRole("button", { name: "Añadir web" }).click();
  await expect.poll(() => kept.row.repos?.map((r) => r.url)).toEqual(["https://github.com/acme/api", "https://github.com/acme/web"]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  // It closed the menu, and stopped nothing.
  expect(server.cloud.asked(id, "stop")).toHaveLength(0);
  await expect(page.locator('[data-fold="added"]')).toHaveText(["api", "web"]);
  const at = (name: string) => ({ url: `https://github.com/acme/${name}`, workspace: `/home/nyxs/projects/${name}`, path: `/home/nyxs/wt/${name}`, branch: "nyxs/s" });
  server.cloud.event(id, "chat", { set: { repos: [at("api")] } });
  server.cloud.event(id, "status", { status: "working", detail: "cloning" });
  await expect(page.locator("[data-fold-box] .animate-spin")).toHaveCount(1);
  await shot(page, "8e-clonando");
  server.cloud.event(id, "chat", { set: { repos: [at("api"), at("web")] } });
  await expect(page.locator("[data-fold-box] .animate-spin")).toHaveCount(0);

  // A Git bar for each, and each one's changes.
  const pcIs = (state: string) => page.evaluate((s) => (window as unknown as { __E2E__: { cloudPc: (now: object) => Promise<void> } }).__E2E__.cloudPc({ state: s }), state);
  await pcIs("connected");
  server.cloud.event(id, "chat", { set: { worktree: { path: "/home/nyxs/wt/app", branch: "nyxs/s" } } });
  const changes = page.getByRole("button", { name: "Ver cambios" });
  await expect(changes).toHaveCount(3);
  await shot(page, "8f-barras-de-git");
  await changes.nth(1).click();
  await expect(page.getByText("contract.ts").first()).toBeVisible();
  await expect(page.locator("aside").getByText("api", { exact: true }).last()).toBeVisible();
  await shot(page, "8g-cambios-de-api");
  // Nothing is asked of a computer that sleeps.
  await pcIs("asleep");
  server.cloud.setMachine({ state: "asleep", waking: false, detail: null, progress: null });
  await expect(changes).toHaveCount(0);
});

test("gives the message back when the changes can't go", async ({ page, app }) => {
  test.setTimeout(120_000);
  await open(page, app, server, "Casa", { theme: "light" });
  await chooseCloud(page);
  await expect(page.getByText("3 archivos sin subir")).toBeVisible();
  await shot(page, "2g-aviso-claro");
  await page.evaluate(() => localStorage.setItem("e2e:pushFails", "remote: Permission to acme/app.git denied to ana.\nfatal: unable to access 'https://github.com/acme/app.git/': The requested URL returned error: 403"));
  await page.getByRole("button", { name: "Llevarlos también" }).click();
  await box(page).fill("Arregla el login");
  await box(page).press("Enter");
  await expect(page.getByText("No se pudieron llevar tus cambios")).toBeVisible();
  await expect(page.getByText("No tienes permiso para subir a acme/app.")).toBeVisible();
  await expect(box(page)).toHaveValue("Arregla el login");
  await shot(page, "2h-push-fallido-claro");
  await page.getByRole("alertdialog").getByRole("button").last().click();
  await expect(box(page)).toHaveValue("Arregla el login");
  expect(server.cloud.sessions.size).toBe(0);
});

test("an account without the cloud sees the app of always", async ({ page, app }) => {
  server.cloud.everything = () => new Response("404 page not found", { status: 404 });
  await open(page, app, server, "Casa");
  await machineChip(page).click();
  await expect(page.getByText("Este equipo").last()).toBeVisible();
  await expect(page.getByText("Nube de Nyxs")).toHaveCount(0);
});

test("a session goes on in the cloud and comes back", async ({ page, app, model }) => {
  test.setTimeout(180_000);
  await open(page, app, server, "Casa");
  const { cloud } = server;
  const reply = "El login se caía porque el token caducaba antes de renovarse. Lo he cambiado en `src/auth/session.ts` y la prueba pasa.";
  model.queue({ text: reply });
  await box(page).fill("El login se cae al volver de una suspensión. Encuentra por qué y arréglalo.");
  await box(page).press("Enter");
  await expect(page.getByText("la prueba pasa", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Detener" })).toHaveCount(0);
  const menu = () => page.locator("header, [data-tauri-drag-region]").getByRole("button", { name: "Opciones de la sesión" }).first().click();

  await menu();
  const toCloud = page.getByRole("menuitem", { name: "Continuar en la nube" });
  await expect(toCloud).not.toHaveAttribute("aria-disabled", "true");
  await shot(page, "6a-menu-continuar");
  await toCloud.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("3 archivos sin subir irán en la rama nyxs/wip-…");
  await shot(page, "6b-confirmar-continuar");
  await page.evaluate(() => localStorage.setItem("e2e:unsentKeys", JSON.stringify(["config/prod.pem"])));
  await box(page).fill("Y añade el caso de varias ventanas").catch(() => undefined);
  await dialog.getByRole("button", { name: "Continuar en la nube" }).click();
  await expect(dialog).toContainText("¿Subir archivos con posibles claves?");
  await expect(dialog).toContainText("config/prod.pem");
  await shot(page, "6n-claves-en-commits");
  await dialog.getByRole("button", { name: "Subirlos igualmente" }).click();
  await expect(page.getByText("Subiendo tus cambios…")).toBeVisible();
  await expect(box(page)).toHaveCount(0);
  await shot(page, "6c-subiendo");
  await expect.poll(() => cloud.sessions.size).toBe(1);
  const id = onlySession();
  const history = cloud.sessions.get(id)!.history!;
  const { chat } = JSON.parse(history) as { chat: { messages: { id: string; content: string }[] } };
  expect(chat.messages.map((m) => m.content).join()).toContain("la prueba pasa");
  // Its computer tells the conversation it was given.
  for (const message of chat.messages) cloud.event(id, "message", { message });
  await expect(page.getByText("la prueba pasa", { exact: false })).toBeVisible();
  await expect(machineChip(page)).toHaveText("Nube de Nyxs");
  await shot(page, "6d-ya-en-la-nube");

  // The one of before can only be read.
  const archived = async () => {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.locator("aside").getByRole("button", { name: /Organizar|Filtrar/ }).first().click({ force: true });
    await page.getByRole("menuitem", { name: /Ver tod/ }).click();
    await page.getByRole("tab", { name: "Archivados" }).click();
  };
  await archived();
  await page.locator("main").getByRole("listitem").getByRole("button").first().click();
  await expect(page.getByText("Esta sesión sigue en la nube.")).toBeVisible();
  await expect(box(page)).toHaveCount(0);
  // Read, it stays out of Recents: there is only the cloud's.
  await expect(page.locator("aside").getByRole("button", { name: /^Sesión de prueba/ })).toHaveCount(1);
  await shot(page, "6e-sigue-en-la-nube");
  await page.getByRole("button", { name: "Abrir", exact: true }).click();
  await expect(machineChip(page)).toHaveText("Nube de Nyxs");

  // Back. Its computer can't push the first time.
  await page.evaluate(() => localStorage.setItem("e2e:pickedFolder", "C:/e2e/project"));
  await menu();
  await expect(page.getByRole("menuitem", { name: "Traer a este equipo" })).toBeVisible();
  await shot(page, "6f-menu-traer");
  const bring = async () => {
    await page.getByRole("menuitem", { name: "Traer a este equipo" }).click();
    await expect(dialog).toContainText("¿Traer a este equipo?");
  };
  await bring();
  await shot(page, "6g-confirmar-traer");
  const go = async () => {
    await dialog.getByRole("button", { name: "Traer", exact: true }).click();
    await expect(dialog).toContainText("¿Dónde está acme/app en este equipo?");
  };
  await go();
  await expect(page.getByText("Pasando la conversación…")).toHaveCount(0);
  await shot(page, "6h-donde-esta");
  await dialog.getByRole("button", { name: "Elegir su carpeta…" }).click();
  await expect(page.getByText("Guardando lo hecho en la nube…")).toBeVisible();
  await shot(page, "6i-guardando");
  await expect.poll(() => cloud.sessions.get(id)!.row.handoff).toBeTruthy();
  cloud.handed(id, { error: "denied", detail: "remote: Permission to acme/app.git denied.\nThe requested URL returned error: 403" });
  await expect(dialog).toContainText("La sesión sigue donde estaba.");
  await shot(page, "6j-no-se-pudo");
  await dialog.getByRole("button").last().click();
  await expect(box(page)).toBeVisible();

  await menu();
  await bring();
  await go();
  await dialog.getByRole("button", { name: "Elegir su carpeta…" }).click();
  await expect.poll(() => cloud.sessions.get(id)!.row.handoff).toBeTruthy();
  cloud.handed(id, { error: "secrets_committed", files: ["config/prod.pem", ".env.production"], total: 2 });
  await expect(dialog).toContainText("config/prod.pem");
  await shot(page, "6m-claves-en-la-rama");
  await dialog.getByRole("button", { name: "Traer igualmente" }).click();
  await expect.poll(() => cloud.sessions.get(id)!.row.handoff).toBeTruthy();
  cloud.handed(id, { branch: `nyxs/${id}`, sha: "a1b2c3", left: 1, history });
  await expect(dialog).toContainText("Algunos archivos se quedaron en la nube");
  await shot(page, "6k-claves-se-quedan");
  await dialog.getByRole("button").last().click();
  await expect(page.getByText("la prueba pasa", { exact: false })).toBeVisible();
  await expect(box(page)).toBeVisible();
  await expect(page.locator("main").getByText("Nube de Nyxs")).toHaveCount(0);
  expect(cloud.sessions.get(id)!.row.readOnly).toBe("moved");
  await shot(page, "6l-de-vuelta");

  // It works here again: the model gets the whole conversation.
  model.queue({ text: "Añadido el caso de varias ventanas." });
  await box(page).fill("Añade también el caso de varias ventanas.");
  await box(page).press("Enter");
  await expect(page.getByText("Añadido el caso", { exact: false })).toBeVisible();
  expect(JSON.stringify(model.requests.at(-1)!.messages)).toContain("el token caducaba antes de renovarse");
});
