// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArtifactSurface } from "@/components/artifacts/ArtifactSurface";
import { paintModTheme } from "@/lib/mods/paint";
import { applyTheme, effectiveTheme, setThemePreference, THEMES } from "@/lib/theme";
import type { StandingTheme } from "@/lib/mods/types";
import { cherryTheme } from "@/themes/nocturnos/themes";
import { inkTheme } from "@/themes/tinta-y-arce/theme";

// The window with Nyxs' own dark theme on a PC in light mode opened its artifacts in white: the
// chat, the header and the tools light, between a dark sidebar and a dark canvas.

const surface = () => document.querySelector<HTMLElement>("[data-artifact-surface]")!;
/** The mode the window wears, which is the one every `dark:` class inside the surface follows. */
const windowMode = () => (document.documentElement.classList.contains("dark") ? "dark" : "light");

function expectMode(mode: "light" | "dark") {
  expect(windowMode()).toBe(mode);
  expect(surface().style.colorScheme).toBe(mode);
  expect(surface().classList.contains("dark")).toBe(mode === "dark");
  // On the plain palette, not the theme's own colors.
  expect(surface().style.getPropertyValue("--bg-0")).toBe(THEMES[mode].palette["bg-0"]);
  expect(surface().style.getPropertyValue("--text-300")).toBe(THEMES[mode].palette["text-300"]);
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  applyTheme(effectiveTheme());
});
afterEach(() => {
  cleanup();
  paintModTheme(null);
  vi.unstubAllGlobals();
});

describe("an artifact's surface", () => {
  it("is dark under a dark theme, though the system or the user's choice is light", () => {
    paintModTheme(cherryTheme);
    render(<ArtifactSurface>x</ArtifactSurface>);
    expectMode("dark");
    act(() => setThemePreference("light"));
    expectMode("dark");
  });

  it("is light under a light theme, though the user's choice is dark", () => {
    setThemePreference("dark");
    paintModTheme(inkTheme);
    render(<ArtifactSurface>x</ArtifactSurface>);
    expectMode("light");
  });

  it("follows the window when the theme comes and goes", () => {
    render(<ArtifactSurface>x</ArtifactSurface>);
    expectMode("light");
    act(() => paintModTheme(cherryTheme));
    expectMode("dark");
    act(() => paintModTheme(null));
    expectMode("light");
  });

  it("doesn't miss a theme painted as it opens, as when coming from the Artifacts page", () => {
    // useMods paints in a layout effect: after the surface's first render, before it listens.
    function Window({ theme }: { theme: StandingTheme }) {
      useLayoutEffect(() => paintModTheme(theme), [theme]);
      return <ArtifactSurface>x</ArtifactSurface>;
    }
    render(<Window theme={cherryTheme} />);
    expectMode("dark");
  });
});
