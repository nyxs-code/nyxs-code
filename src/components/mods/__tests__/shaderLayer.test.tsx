// @vitest-environment jsdom
import { createRef } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const players: { fail: (why: string) => void; dispose: ReturnType<typeof vi.fn> }[] = [];
const feedGone = vi.fn();
let prepare: () => Promise<void> = async () => {};

vi.mock("@/lib/ipc", () => ({ invoke: async () => "shader source" }));
vi.mock("@/lib/mods/shader/compile", () => ({ compileShader: () => ({}) }));
vi.mock("@/lib/mods/shader/feed", () => ({ createPointerFeed: () => ({ read: () => [], dispose: feedGone }), overApp: () => null, composerRect: () => null }));
vi.mock("@/lib/mods/shader/player", () => ({
  ShaderPlayer: class {
    dispose = vi.fn();
    constructor(_c: unknown, _p: unknown, _f: unknown, onFail: (why: string) => void) {
      players.push({ fail: onFail, dispose: this.dispose });
    }
    prepare = () => prepare();
    setScene() {}
    start() {}
    stop() {}
  },
}));

const { ShaderLayer } = await import("@/components/mods/ShaderLayer");
const show = () => render(<ShaderLayer root="C:/mods/lagoon" entry="hooks/register.ts" module="./scene.shader.ts" still={createRef()} />);
const settle = (ms = 30) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  players.length = 0;
  feedGone.mockClear();
  prepare = async () => {};
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a theme's scene", () => {
  it("that stops fades out and then gives the graphics card back, once", async () => {
    const { container, unmount } = show();
    await settle();
    const canvas = container.querySelector("canvas")!;
    expect(canvas.style.opacity).toBe("1");
    act(() => players[0].fail("frames too slow"));
    expect(canvas.style.opacity).toBe("0");
    expect(players[0].dispose).not.toHaveBeenCalled();
    await settle(700);
    expect(players[0].dispose).toHaveBeenCalledTimes(1);
    expect(feedGone).toHaveBeenCalledTimes(1);
    unmount();
    expect(players[0].dispose).toHaveBeenCalledTimes(1);
  });

  it("that doesn't start gives it back too", async () => {
    prepare = () => Promise.reject(new Error("doesn't compile"));
    show();
    await settle(700);
    expect(players[0].dispose).toHaveBeenCalledTimes(1);
  });

  it("keeps playing while nothing fails, and ends when it's taken off", async () => {
    const { unmount } = show();
    await settle(5000);
    expect(players[0].dispose).not.toHaveBeenCalled();
    unmount();
    expect(players[0].dispose).toHaveBeenCalledTimes(1);
  });
});
