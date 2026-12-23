import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { SCRATCH } from "../backend";
import { CloudServer } from "../cloud";
import { backendCalls, test, expect, USER } from "../fixtures";

// What a new session starts from: a folder, a repository in the cloud, or nothing. With
// NYXS_SHOTS=<folder> it leaves a picture of each state there.

const SHOTS = process.env.NYXS_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(350); // the fades
  await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: "allow" });
}

const folderChip = (page: Page) => page.locator('[data-fold="folder"]');
const machineChip = (page: Page) => page.locator('[data-fold="machine"]');
const group = (page: Page, name: string) => page.locator("aside .group\\/project").filter({ hasText: name });
const box = (page: Page) => page.locator("textarea[data-composer]");

async function write(page: Page, text: string): Promise<void> {
  await box(page).fill(text);
  await box(page).press("Enter");
}

async function inSpanish(page: Page, values: Record<string, string> = {}): Promise<void> {
  await page.evaluate(({ values, uid }) => {
    localStorage.setItem("nyxs.language.v1", "es-ES");
    localStorage.setItem("nyxs.theme.v1", "dark");
    localStorage.setItem(`nyxs.theme.v1::${uid}`, "dark");
    for (const [k, v] of Object.entries(values)) localStorage.setItem(k, v);
  }, { values, uid: USER.uid });
  await page.reload();
  await expect(page.getByRole("button", { name: "Nueva sesión", exact: true })).toBeVisible();
}

test("a session without a folder gets one of its own and is listed apart", async ({ page, app, model }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // With its memory written, opening the project offers nothing.
  await app({ files: { "NYXS.md": "# project" } });
  await inSpanish(page);
  // What was being written goes along with the choice.
  await box(page).fill("Compara precios de servidores");
  await folderChip(page).click();
  await shot(page, "1-local-menu");
  await page.getByRole("menuitemradio", { name: "Empezar desde cero" }).click();
  await expect(folderChip(page)).toHaveText("Empezar desde cero");
  await expect(box(page)).toHaveValue("Compara precios de servidores");
  await shot(page, "2-local-desde-cero");

  model.queue({ text: "Aquí va la comparación." });
  await box(page).press("Enter");
  await expect(page.getByText("Aquí va la comparación.")).toBeVisible();
  // Nobody was asked to open a folder.
  expect((await backendCalls(page, "nyxs_scratch_new")).length).toBe(1);
  const [saved] = await backendCalls(page, "nyxs_session_write_meta");
  expect(String(saved.workspace)).toContain(SCRATCH);
  await expect(group(page, "Sin carpeta")).toBeVisible();
  await expect(page.getByText(/scratch-2026/)).toHaveCount(0);
  await shot(page, "3-barra-lateral");

  // Another one from scratch doesn't go on in that folder.
  await page.getByRole("button", { name: "Nueva sesión", exact: true }).click();
  await expect(folderChip(page)).toHaveText("Empezar desde cero");
  model.queue({ text: "Otra respuesta." });
  await write(page, "Otra cosa");
  await expect(page.getByText("Otra respuesta.")).toBeVisible();
  expect((await backendCalls(page, "nyxs_scratch_new")).length).toBe(2);

  // From a project's row it starts there, and the next ones too; the last group has its own.
  await group(page, "project").hover();
  await group(page, "project").getByRole("button", { name: "Nueva sesión aquí" }).click();
  await page.getByRole("button", { name: "Confiar en el espacio de trabajo" }).click();
  await expect(folderChip(page)).toHaveText("project");
  await page.locator("aside").getByRole("button", { name: /^Sesión de prueba/ }).first().click();
  await expect(page.getByText(/^(Aquí va la comparación|Otra respuesta)\.$/)).toBeVisible();
  await page.getByRole("button", { name: "Nueva sesión", exact: true }).click();
  await expect(folderChip(page)).toHaveText("project");
  await group(page, "Sin carpeta").hover();
  await group(page, "Sin carpeta").getByRole("button", { name: "Nueva sesión sin carpeta" }).click();
  await expect(folderChip(page)).toHaveText("Empezar desde cero");
});

test("the cloud starts from scratch or from a repository, never from this PC's folder", async ({ page, app }) => {
  const server = await CloudServer.start();
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await server.serve(page, "Casa");
    await app({ permissionMode: "acceptEdits" });
    await server.allow(page);
    await inSpanish(page, { "e2e:cloudStart": JSON.stringify({ url: "https://github.com/acme/project", branch: "main", unsent: 0, secrets: 0 }), "e2e:origin": "https://github.com/acme/project" });
    await machineChip(page).click();
    await page.getByRole("button", { name: "Nube de Nyxs" }).click();
    await expect(machineChip(page)).toHaveText("Nube de Nyxs");

    await folderChip(page).click();
    await expect(page.getByRole("menuitemradio", { name: /acme\/project/ })).toHaveAttribute("aria-checked", "true");
    await shot(page, "4-nube-menu");
    await page.getByRole("menuitemradio", { name: "Empezar desde cero" }).click();
    await expect(folderChip(page)).toHaveText("Empezar desde cero");
    await shot(page, "5-nube-desde-cero");
    await write(page, "Compara precios de servidores");
    await expect.poll(() => server.cloud.sessions.size).toBe(1);
    const [made] = [...server.cloud.sessions.values()];
    expect(made.row.repo).toBeNull();
    await expect(group(page, "Sin carpeta")).toBeVisible();
    await shot(page, "6-nube-barra-lateral");

    // One this PC has no folder of, by its address.
    await page.getByRole("button", { name: "Nueva sesión", exact: true }).click();
    await folderChip(page).click();
    await page.getByRole("textbox", { name: "Buscar repositorios…" }).fill("https://github.com/acme/api");
    await page.getByText("Usar acme/api").click();
    await expect(folderChip(page)).toHaveText("api");
    await write(page, "Arregla el login");
    await expect.poll(() => server.cloud.sessions.size).toBe(2);
    expect([...server.cloud.sessions.values()][1].row.repo).toEqual({ url: "https://github.com/acme/api" });
    await expect(group(page, "api")).toBeVisible();
    await shot(page, "7-nube-repo-sin-carpeta");
    expect((await backendCalls(page, "agent_run")).length).toBe(0);
  } finally {
    await server.stop();
  }
});

test("a project taken off the list doesn't come back with the next new session", async ({ page, app, model }) => {
  await app({ files: { "NYXS.md": "# project" } });
  const other = "C:/e2e/other";
  await page.evaluate(({ other, uid }) => {
    const key = `optimicer.recentWorkspaces.v1::${uid}`;
    localStorage.setItem(key, JSON.stringify([...(JSON.parse(localStorage.getItem(key)!) as string[]), other]));
    // The fake backend starts again on a reload: the other folder has to be there from the start.
    sessionStorage.setItem("e2e:more", JSON.stringify({ [`${other}/NYXS.md`]: "# other" }));
  }, { other, uid: USER.uid });
  await page.addInitScript(() => {
    const seed = (window as unknown as { __E2E_SEED__?: { files?: Record<string, string> } }).__E2E_SEED__;
    if (seed) seed.files = { ...seed.files, ...(JSON.parse(sessionStorage.getItem("e2e:more") ?? "{}") as Record<string, string>) };
  });
  await page.reload();
  model.queue({ text: "Answered first." });
  await write(page, "Where am I?");
  await expect(page.getByText("Answered first.")).toBeVisible();

  // The last session was started in the other one, by hand: "New session" goes there from now on.
  await group(page, "other").hover();
  await group(page, "other").getByRole("button", { name: "New session here" }).click();
  await page.getByRole("button", { name: "Trust workspace" }).click();
  await expect(folderChip(page)).toHaveText("other");
  await page.locator("aside").getByRole("button", { name: /^Sesión de prueba/ }).first().click();
  await page.getByRole("button", { name: "Trust workspace" }).click();
  await expect(page.getByText("Answered first.")).toBeVisible();

  await group(page, "other").click({ button: "right" });
  await page.getByText("Remove from list", { exact: true }).click();
  await expect(group(page, "other")).toHaveCount(0);
  await page.getByRole("button", { name: "New session", exact: true }).click();
  await expect(folderChip(page)).toHaveText("project");
  model.queue({ text: "Answered here." });
  await write(page, "And now?");
  await expect(page.getByText("Answered here.")).toBeVisible();
  const saved = await backendCalls(page, "nyxs_session_write_meta");
  expect([...new Set(saved.map((s) => String(s.workspace)))]).toEqual(["C:/e2e/project"]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(group(page, "project")).toBeVisible();
  await expect(group(page, "other")).toHaveCount(0);
});
