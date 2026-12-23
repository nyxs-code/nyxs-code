import { expect, sendPrompt, test } from "../fixtures";

test("a chat of long texts that take little room stays still at its end", async ({ page, app, model }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await app({ files: { "NYXS.md": "# project" } });
  // Each reply is far longer than what it shows, as one whose steps are folded.
  const link = `[details](https://example.com/${"x".repeat(30_000)})`;
  for (let i = 0; i < 8; i++) {
    model.queue({ text: `Reply ${i} ${link}` });
    await sendPrompt(page, `Question ${i}`);
    await expect(page.getByText(`Reply ${i} details`)).toBeVisible();
  }
  const scroller = page.locator(".custom-scrollbar", { has: page.getByText("Reply 7 details") }).first();
  await page.getByRole("button", { name: "New session", exact: true }).click();
  await expect(page.getByText("Reply 7 details")).toHaveCount(0);
  await page.locator("aside").getByRole("button", { name: /^Sesión de prueba/ }).first().click();
  await expect(page.getByText("Reply 7 details")).toBeVisible();

  // The wheel at the end is what lets the earlier messages go.
  await scroller.hover();
  await page.mouse.wheel(0, -40);
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(3_000);
  const seen = await scroller.evaluate(async (el) => {
    let rows = 0;
    const heights = new Set<number>();
    const watch = new MutationObserver((records) => {
      for (const r of records) rows += r.addedNodes.length + r.removedNodes.length;
    });
    watch.observe(el.querySelector(".mx-auto")!, { childList: true });
    const until = performance.now() + 7_000;
    while (performance.now() < until) {
      heights.add(el.scrollHeight);
      await new Promise((done) => requestAnimationFrame(done));
    }
    watch.disconnect();
    return { rows, heights: [...heights] };
  });
  expect(seen.rows, JSON.stringify(seen)).toBe(0);
  expect(seen.heights).toHaveLength(1);
});
