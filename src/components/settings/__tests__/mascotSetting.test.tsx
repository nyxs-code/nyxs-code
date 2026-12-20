// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/ipc", () => ({ invoke: vi.fn(async () => null) }));
import { MascotPerch } from "@/components/NyxsMascot";
import { AppearanceSettingsSection } from "@/components/settings/AppearanceSettingsSection";
import { APPEARANCE_KEY, getAppearance } from "@/lib/appearance";
import { getTranslations } from "@/lib/i18n";

const t = getTranslations("en-US").codeSettings;
beforeEach(() => {
  localStorage.clear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("starts with Bandi and changes the one on the composer as soon as it's chosen", async () => {
  render(<><AppearanceSettingsSection /><div data-testid="composer"><MascotPerch mood="rest" /></div></>);
  const composer = within(screen.getByTestId("composer"));
  expect(composer.getByRole("img", { hidden: true }).tagName).toBe("svg");

  fireEvent.click(screen.getByRole("button", { name: new RegExp(t.mascotTitle) }));
  await act(async () => { fireEvent.click(screen.getByText(t.mascotAvellanaDesc)); });
  expect(getAppearance().mascot).toBe("avellana");
  expect(composer.getByRole("img", { hidden: true }).tagName).toBe("CANVAS");
});

it("goes back to Bandi when what was saved isn't a mascot", () => {
  localStorage.setItem(APPEARANCE_KEY, JSON.stringify({ mascot: "mango" }));
  expect(getAppearance().mascot).toBe("bandi");
});
