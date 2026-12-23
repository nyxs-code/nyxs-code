import { test, expect, readFakeFile, sendPrompt, WORKSPACE } from "../fixtures";

const files = { "src/a.ts": "uno\ndos\n", "src/b.ts": "tres\n", "src/c.ts": "cuatro\ncinco\nseis\n" };

/** Settings › Capabilities › Tool scripts, off until the user turns it on. */
async function turnOnScripts(page: import("@playwright/test").Page) {
  await page.getByRole("textbox", { name: /^(Type your coding request…|Type \/ for commands)$/ }).click();
  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog");
  await dialog.locator("nav button", { hasText: "Capabilities" }).click();
  const toggle = dialog.getByRole("switch", { name: "Tool scripts" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
}

test("a script calls the tools and only its result reaches the model", async ({ page, app, model }) => {
  await app({ files });
  await sendPrompt(page, "Hola");
  await expect(page.getByText("OK", { exact: true })).toBeVisible();
  expect(model.requests.at(-1)?.tools?.map((t) => t.function.name)).not.toContain("Script");

  await turnOnScripts(page);
  const code = `const names = await tools.ListDir({ path: "src" });
const texts = await Promise.all(names.map((n) => tools.Read({ file_path: "${WORKSPACE}/src/" + n })));
return names.map((n, i) => n + "=" + texts[i].trim().split("\\n").length).join(" ");`;
  model.queue({ tools: [{ name: "Script", args: { title: "Contar líneas", code } }] }, { text: "Son seis líneas." });
  await sendPrompt(page, "¿Cuántas líneas hay?");
  await expect(page.getByText("Son seis líneas.")).toBeVisible();
  expect(model.requests.at(-1)?.tools?.map((t) => t.function.name)).toContain("Script");
  expect(model.lastToolResults().at(-1)).toBe("a.ts=2 b.ts=1 c.ts=3");

  await page.getByRole("button", { name: "Ran a script" }).click();
  const row = page.getByRole("button", { name: /Contar líneas/ });
  await expect(row).toContainText("4 calls");
  await row.click();
  await expect(page.getByLabel("Result the model read")).toHaveText("a.ts=2 b.ts=1 c.ts=3");
});

test("what a script writes asks like a direct call, and a refusal reaches it as an error", async ({ page, app, model }) => {
  await app({ files });
  await turnOnScripts(page);
  const write = (name: string) => `await tools.Write({ file_path: "${WORKSPACE}/${name}", content: "hola\\n" })`;
  const code = `${write("one.txt")};\ntry { ${write("two.txt")}; } catch (e) { return "refused: " + e.message; }`;
  model.queue({ tools: [{ name: "Script", args: { title: "Crear dos archivos", code } }] }, { text: "Hecho a medias." });
  await sendPrompt(page, "Crea dos archivos");

  const card = page.getByRole("alertdialog", { name: "Allow this action?" });
  await expect(card).toContainText("one.txt");
  await card.getByRole("button", { name: "Allow once" }).click();
  await expect(card).toContainText("two.txt");
  await card.getByRole("button", { name: "Reject" }).click();

  await expect(page.getByText("Hecho a medias.")).toBeVisible();
  expect(await readFakeFile(page, "one.txt")).toBe("hola\n");
  expect(await readFakeFile(page, "two.txt")).toBeUndefined();
  expect(model.lastToolResults().at(-1)).toMatch(/^refused: .*denied/);
});

test("Stop ends a script that computes for ever, and the app never freezes", async ({ page, app, model }) => {
  await app({ files });
  await turnOnScripts(page);
  model.queue({ tools: [{ name: "Script", args: { title: "Sin fin", code: "for (;;) {}" } }] }, { text: "No debería." });
  await sendPrompt(page, "Empieza");
  await page.getByRole("button", { name: "1 steps" }).click();
  await expect(page.getByText("Running a script…")).toBeVisible();
  await page.getByRole("button", { name: /^Stop/ }).first().click();
  await expect(page.getByText("Running a script…")).toHaveCount(0);
  await sendPrompt(page, "Sigue");
  await expect(page.getByText("No debería.")).toBeVisible();
});
