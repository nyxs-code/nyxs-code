import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import type { E2EState } from "../backend";
import { backendCalls, test, expect, USER, type AppOptions } from "../fixtures";

// The side panel of a folder in the cloud while its computer isn't awake: what each view says, that
// what it had stays, and that looking never wakes it. With NYXS_SHOTS=<folder> it leaves a picture of
// each state there.

const SHOTS = process.env.NYXS_SHOTS;
const WS = "cloud://home/nyxs/projects/app";
type Status = Parameters<NonNullable<E2EState["cloudPc"]>>[0];

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: "allow" });
}

const tell = (page: Page, status: Status) => page.evaluate((s) => (window as unknown as { __E2E__: E2EState }).__E2E__.cloudPc!(s), status);

/** Opens the app on the folder in the cloud, in Spanish, with its computer as `status` says. */
async function open(page: Page, app: (o?: AppOptions) => Promise<void>, status: Status, theme: "dark" | "light" = "dark"): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await app({ repo: { branch: "arreglar-login", prNumber: 7, ahead: 1, changes: { committed: [], uncommitted: [{ path: "src/auth.ts", added: 6, removed: 2 }, { path: "src/main.ts", added: 3, removed: 1 }] } } });
  await page.addInitScript(
    ({ ws }) => {
      const seed = (window as unknown as { __E2E_SEED__: { files: Record<string, string> } }).__E2E_SEED__;
      for (const [f, text] of Object.entries({ "src/auth.ts": "export const renewAt = 60;\n", "src/main.ts": "start();\n", "package.json": "{}\n", "README.md": "# App\n" })) seed.files[`${ws}/${f}`] = text;
    },
    { ws: WS },
  );
  await page.evaluate(
    ({ uid, ws, theme, status }) => {
      localStorage.setItem("nyxs.language.v1", "es-ES");
      localStorage.setItem("nyxs.theme.v1", theme);
      localStorage.setItem(`nyxs.theme.v1::${uid}`, theme);
      localStorage.setItem(`optimicer.workspace.v1::${uid}`, ws);
      localStorage.setItem(`optimicer.recentWorkspaces.v1::${uid}`, JSON.stringify([ws]));
      localStorage.setItem("e2e:cloudPc", JSON.stringify(status));
    },
    { uid: USER.uid, ws: WS, theme, status },
  );
  await page.reload();
  await page.getByRole("button", { name: "Mostrar panel lateral" }).click();
}

const view = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const addView = async (page: Page, name: string) => {
  await page.getByRole("button", { name: "Nueva pestaña" }).click();
  await page.getByRole("menuitem", { name }).click();
};
const notice = (page: Page, kind: "center" | "line") => page.locator(`[data-cloud-panel="${kind}"]:visible`);
/** The shells opened there. The terminal is drawn with WebGL: its text isn't in the page. */
const shells = async (page: Page) => (await page.evaluate(() => (window as unknown as { __E2E__: E2EState }).__E2E__.shellsOpened ?? 0));
const ASLEEP = "Tu ordenador en la nube está dormido";

test("every view says it's asleep, and only the button wakes it", async ({ page, app }) => {
  await open(page, app, { state: "asleep" });
  await view(page, "Archivos").click();
  await expect(notice(page, "center")).toContainText(ASLEEP);
  await shot(page, "5a-archivos-dormido");
  const acted = async () => (await backendCalls(page, "remote_user_acted")).length;
  expect(await acted()).toBe(0);
  await addView(page, "Terminal");
  await expect(notice(page, "center")).toContainText(ASLEEP);
  await shot(page, "5b-terminal-dormida");
  await addView(page, "Navegador");
  await expect(notice(page, "center")).toContainText(ASLEEP);
  await shot(page, "5c-vista-previa-dormida");
  await page.keyboard.press("Control+Shift+D");
  await expect(page.getByRole("tab", { selected: true })).toHaveText("Cambios");
  await expect(notice(page, "center")).toContainText(ASLEEP);
  await shot(page, "5d-cambios-dormido");
  await expect(page.getByText(/nyxs\+cloud|asleep/)).toHaveCount(0);
  expect(await backendCalls(page, "remote_connect")).toHaveLength(0);
  // Opening a terminal is using it; looking at the others isn't.
  expect(await acted()).toBe(1);

  await page.getByRole("tab", { name: "Archivos" }).click();
  await notice(page, "center").getByRole("button", { name: "Despertar" }).click();
  await expect(notice(page, "center")).toContainText("Despertando tu ordenador en la nube…");
  expect(await backendCalls(page, "remote_connect")).toHaveLength(1);
  await shot(page, "5e-despertando");
  await tell(page, { state: "restoring", progress: 42 });
  await expect(notice(page, "center")).toContainText("Recuperando tus archivos · 42 %");
  await shot(page, "5f-recuperando");
  await tell(page, { state: "waking", detail: "box_full" });
  await expect(notice(page, "center")).toContainText("Esperando sitio");
  await shot(page, "5g-esperando-sitio");
  await tell(page, { state: "error", kind: "wakeFailed" });
  await expect(notice(page, "center")).toContainText("Tus archivos siguen guardados.");
  await expect(notice(page, "center").getByRole("button", { name: "Reintentar" })).toBeVisible();
  await shot(page, "5h-no-desperto");
  await tell(page, { state: "error", kind: "diskMissing" });
  await expect(notice(page, "center")).toContainText("No encontramos el disco con tus archivos");
  await expect(notice(page, "center")).not.toContainText("siguen guardados");
  await shot(page, "5i-falta-el-disco");

  // There: each view fills by itself.
  await tell(page, { state: "connected" });
  await expect(page.locator("[data-cloud-panel]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "package.json" })).toBeVisible();
  await page.getByRole("tab", { name: "Terminal" }).click();
  await expect.poll(() => shells(page)).toBe(1);
  await page.getByRole("tab", { name: "Cambios" }).click();
  await expect(page.getByRole("button", { name: /auth\.ts/ }).first()).toBeVisible();
});

test("what a view had stays in sight, with a line over it", async ({ page, app }) => {
  await open(page, app, { state: "connected" });
  await view(page, "Archivos").click();
  await page.getByRole("button", { name: "src", exact: true }).click();
  await page.getByRole("button", { name: "auth.ts" }).click();
  await expect(page.locator("textarea:visible").filter({ hasText: "renewAt" })).toBeVisible();
  await addView(page, "Terminal");
  await expect.poll(() => shells(page)).toBe(1);
  await page.keyboard.press("Control+Shift+D");
  await expect(page.getByRole("button", { name: /auth\.ts/ }).first()).toBeVisible();

  await tell(page, { state: "asleep" });
  await expect(notice(page, "line")).toContainText(ASLEEP);
  // Everything asks again when the window comes back, and nothing is emptied by it.
  await page.evaluate(() => void window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(800);
  await expect(page.getByRole("button", { name: /auth\.ts/ }).first()).toBeVisible();
  await shot(page, "5j-cambios-con-contenido");
  await page.getByRole("tab", { name: "Terminal" }).click();
  // It had printed: a line, not the notice in the middle.
  await expect(page.locator(".xterm:visible")).toBeVisible();
  await expect(notice(page, "line")).toBeVisible();
  await shot(page, "5k-terminal-con-contenido");
  await page.getByRole("tab", { name: "Archivos" }).click();
  await expect(page.getByRole("button", { name: "auth.ts" }).first()).toBeVisible();
  await expect(page.locator("textarea:visible").filter({ hasText: "renewAt" })).toBeVisible();
  await expect(page.getByText(/nyxs\+cloud|asleep/)).toHaveCount(0);
  await shot(page, "5l-archivos-con-contenido");
  expect(await backendCalls(page, "remote_connect")).toHaveLength(0);

  // A cut says so only when it lasts.
  await tell(page, { state: "connected" });
  await expect(page.locator("[data-cloud-panel]")).toHaveCount(0);
  await tell(page, { state: "disconnected" });
  await page.waitForTimeout(1000);
  await expect(page.locator("[data-cloud-panel]")).toHaveCount(0);
  await expect(notice(page, "line")).toContainText("Sin conexión con tu ordenador en la nube");
  await shot(page, "5m-sin-conexion");
});

test("in the light theme", async ({ page, app }) => {
  test.skip(!SHOTS, "only for its pictures");
  await open(page, app, { state: "asleep" }, "light");
  await view(page, "Archivos").click();
  await expect(notice(page, "center")).toBeVisible();
  await shot(page, "5n-dormido-claro");
  await tell(page, { state: "connected" });
  await expect(page.getByRole("button", { name: "package.json" })).toBeVisible();
  await tell(page, { state: "restoring", progress: 42 });
  await expect(notice(page, "line")).toBeVisible();
  await shot(page, "5o-recuperando-claro");
});
