import { mkdirSync } from "node:fs";
import { CloudServer } from "../cloud";
import { backendCalls, test, expect, USER } from "../fixtures";

// With a folder of the cloud computer open, a new session works there: the chat box offers nothing
// else, and this PC runs no turn. With NYXS_SHOTS=<folder> it leaves a picture there.

const SHOTS = process.env.NYXS_SHOTS;
const WS = "cloud://home/nyxs/projects/app";

let server: CloudServer;
test.beforeEach(async () => {
  server = await CloudServer.start();
});
test.afterEach(() => server.stop());

test("a new session in a folder of the cloud computer runs there", async ({ page, app }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await server.serve(page, "Casa");
  await app({ permissionMode: "ask" });
  await server.allow(page);
  await page.evaluate(
    ({ uid, ws }) => {
      localStorage.setItem("nyxs.language.v1", "es-ES");
      localStorage.setItem(`optimicer.workspace.v1::${uid}`, ws);
      localStorage.setItem(`optimicer.recentWorkspaces.v1::${uid}`, JSON.stringify([ws]));
      localStorage.setItem("e2e:cloudPc", JSON.stringify({ state: "asleep" }));
    },
    { uid: USER.uid, ws: WS },
  );
  await page.reload();
  await expect(page.locator('[data-fold="machine"]')).toHaveText("Nube de Nyxs");
  const composer = page.locator("textarea[data-composer]");
  await expect(composer).toBeVisible();
  // Where nothing asks there is no manual mode, nor a worktree to choose.
  await expect(page.getByRole("button", { name: "Manual", exact: true })).toHaveCount(0);
  await expect(page.getByText("Worktree", { exact: true })).toHaveCount(0);
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${SHOTS}/4a-carpeta-en-la-nube.png`, animations: "allow" });
  }

  await composer.fill("Arregla el login");
  await composer.press("Enter");
  await expect.poll(() => server.cloud.sessions.size).toBe(1);
  const [made] = [...server.cloud.sessions.values()] as unknown as { row: object; settings: object }[];
  expect(made.row).toMatchObject({ title: "Arregla el login" });
  expect(made.settings).toMatchObject({ folder: "/home/nyxs/projects/app", permissionMode: "auto" });
  // Opening it and writing needs nothing read from its folder, so the computer isn't asked for it.
  expect(await backendCalls(page, "cloud_repo_start")).toEqual([]);
  expect((await backendCalls(page, "agent_run")).length).toBe(0);
});
