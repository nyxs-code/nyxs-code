// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ video: false, state: null as unknown, quit: true as unknown, added: true as unknown, asked: [] as unknown[] }));
(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
vi.mock("@/lib/appKind", () => ({ isVideoApp: () => h.video }));
vi.mock("@/lib/ipc", () => ({
  invoke: async (cmd: string, args?: { request: unknown }) => {
    if (cmd === "open_other_app" || cmd === "add_other_app") h.asked.push(args ? [cmd, args.request] : [cmd]);
    const answer = cmd === "other_app_state" ? h.state : cmd === "other_app_added" || cmd === "add_other_app" ? h.added : h.quit;
    if (answer instanceof Error) throw answer;
    return answer;
  },
}));

const { openOtherApp, otherAppHoldsClis, otherAppName, otherAppOffer, otherAppState, quitOtherApp, thisAppName } = await import("@/lib/otherApp");

beforeEach(() => {
  Object.assign(h, { video: false, state: { running: false, working: false }, quit: true, added: true, asked: [] });
});

describe("the other app", () => {
  it("is named from each side", () => {
    expect([thisAppName(), otherAppName()]).toEqual(["Nyxs Code", "Nyxs Video"]);
    h.video = true;
    expect([thisAppName(), otherAppName()]).toEqual(["Nyxs Video", "Nyxs Code"]);
  });

  it("counts as closed when its state can't be read", async () => {
    h.state = new Error("no answer");
    expect(await otherAppState()).toEqual({ running: false, working: false });
  });

  it("is still open when it says so, or when asking it to close fails", async () => {
    expect(await quitOtherApp()).toBe(true);
    h.quit = false;
    expect(await quitOtherApp()).toBe(false);
    h.quit = new Error("no answer");
    await expect(quitOtherApp()).rejects.toThrow("no answer");
  });

  it("opens at once when it's installed, or when nobody can tell", async () => {
    await openOtherApp({ file: "a.mp4" });
    h.added = new Error("no answer");
    await openOtherApp();
    expect(h.asked).toEqual([["open_other_app", { file: "a.mp4" }], ["open_other_app", null]]);
    expect(otherAppOffer.get()).toBeNull();
  });

  it("is offered when the installer was told to leave it out, and opens what was asked", async () => {
    h.added = false;
    await openOtherApp({ file: "a.mp4" });
    expect(otherAppOffer.get()).toEqual({ request: { file: "a.mp4" } });
    await otherAppOffer.answer(false);
    expect([otherAppOffer.get(), h.asked]).toEqual([null, []]);
    await openOtherApp({ file: "a.mp4" });
    h.added = new Error("no shortcut");
    await otherAppOffer.answer(true);
    expect(h.asked).toEqual([["add_other_app"], ["open_other_app", { file: "a.mp4" }]]);
  });

  it("keeps the CLIs from being updated under its turns, and by both at once", async () => {
    expect(await otherAppHoldsClis()).toBe(false);
    h.state = { running: true, working: true };
    expect(await otherAppHoldsClis()).toBe(true);
    h.state = { running: true, working: false };
    expect(await otherAppHoldsClis()).toBe(false);
    h.video = true;
    expect(await otherAppHoldsClis()).toBe(true);
  });
});
