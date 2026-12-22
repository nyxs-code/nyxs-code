import { test, expect } from "../fixtures";

const CODE = Array.from({ length: 30 }, (_, i) => `const line${i + 1} = ${i + 1};${i === 4 ? ` // ${"a long line that wraps ".repeat(12)}` : ""}`).join("\n");

test("a comment on a line of an open file goes to the agent", async ({ page, app, model }) => {
  await app({ files: { "src/code.ts": CODE } });
  await page.getByRole("button", { name: "Show side panel" }).click();
  await page.getByRole("button", { name: "Files", exact: true }).click();
  await page.getByText("src", { exact: true }).first().click();
  await page.getByText("code.ts", { exact: true }).first().click();

  // The text box lies over the code: the "+" of the line under the pointer shows all the same.
  const row = page.locator("pre > div").nth(7);
  const at = (await row.boundingBox())!;
  await page.mouse.move(at.x + 60, at.y + at.height / 2);
  const add = row.getByRole("button", { name: "Comment on this line" });
  await expect(add).toHaveCSS("opacity", "1");
  await expect(page.locator("pre > div").nth(2).getByRole("button", { name: "Comment on this line" })).toHaveCSS("opacity", "0");
  await add.click();
  // It takes the keys, though it is drawn over the file's own text box.
  await page.keyboard.type("Rename it");
  if (process.env.NYXS_SHOTS) await page.screenshot({ path: `${process.env.NYXS_SHOTS}/comment-writing.png` });
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await row.getByRole("button", { name: "1 comment" }).click();
  await expect(page.getByText("Rename it")).toBeVisible();
  if (process.env.NYXS_SHOTS) await page.screenshot({ path: `${process.env.NYXS_SHOTS}/comment-saved.png` });

  model.queue({ text: "Done." });
  await page.getByRole("button", { name: /^Send\s*Ctrl\+Enter$/ }).click();
  await expect(page.getByText("Done.")).toBeVisible();
  const sent = JSON.stringify(model.requests.at(-1)!.messages);
  expect(sent).toContain("src/code.ts:8");
  expect(sent).toContain("const line8 = 8;");
  expect(sent).toContain("Rename it");
});
