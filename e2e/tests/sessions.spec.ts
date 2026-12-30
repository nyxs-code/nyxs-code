import { test, expect, sendPrompt } from "../fixtures";

test("a new session starts empty and the earlier one can be reopened", async ({ page, app, model }) => {
  await app();
  model.queue({ text: "Respuesta de la primera sesión." });
  await sendPrompt(page, "Primera pregunta");
  await expect(page.getByText("Respuesta de la primera sesión.")).toBeVisible();

  await page.getByRole("button", { name: "New session", exact: true }).click();
  await expect(page.getByText("Primera pregunta", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: /^Sesión de prueba/ }).click();
  await expect(page.getByText("Primera pregunta", { exact: true })).toBeVisible();
  await expect(page.getByText("Respuesta de la primera sesión.")).toBeVisible();
});

test("a deleted session is listed on the Sessions page and comes back with its conversation", async ({ page, app, model }) => {
  await app();
  model.queue({ text: "Respuesta que se recupera." });
  await sendPrompt(page, "Pregunta borrada sin querer");
  await expect(page.getByText("Respuesta que se recupera.")).toBeVisible();

  await page.getByRole("button", { name: "Organize recents" }).first().click();
  await page.getByText("View all", { exact: true }).click();
  const row = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: "Session options" }) });
  await row.hover();
  await row.getByRole("button", { name: "Session options" }).click();
  await page.getByRole("menuitem", { name: /^Delete/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("No active sessions.")).toBeVisible();

  await page.getByRole("tab", { name: "Deleted" }).click();
  await expect(page.getByText("Gone for good in 7 days")).toBeVisible();
  // Undone from its notice, it leaves the list by itself.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText(/^No deleted sessions/)).toBeVisible();

  await page.getByRole("tab", { name: "Active" }).click();
  await row.hover();
  await row.getByRole("button", { name: "Session options" }).click();
  await page.getByRole("menuitem", { name: /^Delete/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await page.getByRole("tab", { name: "Deleted" }).click();
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(page.getByText(/^No deleted sessions/)).toBeVisible();

  await page.getByRole("tab", { name: "Active" }).click();
  await page.getByRole("main").getByRole("button", { name: /^Sesión de prueba/ }).click();
  await expect(page.getByText("Respuesta que se recupera.")).toBeVisible();
});
