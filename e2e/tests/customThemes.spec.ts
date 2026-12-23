import { test, expect } from "../fixtures";

// Nyxs' own themes (src/themes): a new user starts with Cerezos de Medianoche, and Settings ›
// Appearance switches to another one, or to none, at once.
test("starts with Cerezos de Medianoche and switches themes from Settings › Appearance", async ({ page, app }) => {
  await app({ defaultTheme: true });
  await expect(page.locator(".night-cherry")).toHaveCount(1);
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);

  await page.getByRole("textbox", { name: /^(Type your coding request…|Type \/ for commands)$/ }).click();
  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog");
  await dialog.locator("nav button", { hasText: "Appearance" }).click();
  const themes = dialog.getByRole("radiogroup", { name: "Custom themes" });
  await expect(themes.getByRole("radio", { name: "Cerezos de Medianoche" })).toHaveAttribute("aria-checked", "true");

  // A light one: its landscape replaces the night scene and the window turns light.
  await themes.getByRole("radio", { name: "Tinta y Arce" }).click();
  await expect(page.locator(".ink-landscape")).toHaveCount(1);
  await expect(page.locator(".night-cherry")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);

  // None takes the picture away, and the choice holds after a reload.
  await themes.getByRole("radio", { name: "None" }).click();
  await expect(page.locator(".ink-landscape, .night-scene")).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("textbox", { name: /^(Type your coding request…|Type \/ for commands)$/ })).toBeVisible();
  await expect(page.locator(".ink-landscape, .night-scene")).toHaveCount(0);
});

// A dark theme on a PC in light mode (or the other way round) once opened a new design half white and
// half dark: the chat and the tools in the system's mode, the canvas and the sidebar in the theme's.
for (const { theme, system, dark } of [
  { theme: "cerezos-de-medianoche", system: "light", dark: true },
  { theme: "tinta-y-arce", system: "dark", dark: false },
] as const) {
  test(`a new design is all ${dark ? "dark" : "light"} with ${theme} on a ${system} PC`, async ({ page, app }) => {
    await page.emulateMedia({ colorScheme: system });
    await app({ defaultTheme: true });
    await page.evaluate((id) => localStorage.setItem("nyxs:custom-theme", id), theme);
    await page.reload();
    await expect(page.locator("textarea[data-composer]")).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("nyxs:start-artifact-type", { detail: "design" })));
    const add = page.getByRole("button", { name: "Add an artboard" });
    await expect(add).toBeVisible();
    // The new chat and the panel beside it.
    await expect(page.locator("[data-artifact-surface]")).toHaveCount(2);

    // How light each ground is, 0 to 1: the two surfaces, the empty canvas and its button.
    const lights = () =>
      add.evaluate((button) => {
        const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
        const light = (el: Element | null) => {
          for (let e = el; e; e = e.parentElement) {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = getComputedStyle(e).backgroundColor;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
            if (a === 255) return (r + g + b) / 765;
          }
          return NaN;
        };
        return [...document.querySelectorAll("[data-artifact-surface]"), button.parentElement, button].map(light);
      });
    if (dark) await expect.poll(async () => Math.max(...(await lights()))).toBeLessThan(0.3);
    else await expect.poll(async () => Math.min(...(await lights()))).toBeGreaterThan(0.8);
  });
}
