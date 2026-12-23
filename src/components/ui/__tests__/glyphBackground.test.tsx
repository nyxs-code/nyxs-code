// @vitest-environment jsdom
import { StrictMode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GlyphBackground } from "@/components/ui/backgrounds-glyph";

const loseContext = vi.fn();
let getContext: typeof HTMLCanvasElement.prototype.getContext;

/** A graphics context that takes any call, on a real card. */
const fakeGl = () =>
  new Proxy({} as Record<string, unknown>, {
    get: (_, name) => {
      if (name === "getExtension") return (ext: string) => (ext === "WEBGL_lose_context" ? { loseContext } : { UNMASKED_RENDERER_WEBGL: 1 });
      if (name === "getParameter") return () => "NVIDIA GeForce";
      return typeof name === "string" && name === name.toUpperCase() ? 1 : () => ({});
    },
  });
const paper = new Proxy({}, { get: (_, name) => (name === "measureText" ? () => ({ width: 7 }) : name === "getImageData" ? () => ({ data: [0, 0, 0, 255] }) : () => undefined), set: () => true });
const later = () => new Promise((r) => setTimeout(r, 5));

beforeEach(() => {
  loseContext.mockClear();
  getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = ((kind: string) => (kind === "webgl" ? fakeGl() : paper)) as never;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} unobserve() {} takeRecords() { return []; } });
});
afterEach(() => {
  cleanup();
  HTMLCanvasElement.prototype.getContext = getContext;
  vi.unstubAllGlobals();
});

describe("the new session's background", () => {
  it("gives the graphics card its memory back once it's gone", async () => {
    const { unmount } = render(<GlyphBackground />);
    await later();
    expect(loseContext).not.toHaveBeenCalled();
    unmount();
    await later();
    expect(loseContext).toHaveBeenCalledTimes(1);
  });

  it("keeps it while the canvas is on screen, also when React runs its effects twice", async () => {
    render(<StrictMode><GlyphBackground /></StrictMode>);
    await later();
    expect(loseContext).not.toHaveBeenCalled();
  });
});
