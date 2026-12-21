// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, Timeline } from "@/lib/video/timelineSchema";
import { SHORTCUTS } from "@/lib/video/shortcuts";
import { isPlayerFullscreen, setPlayerFullscreen } from "@/lib/video/playerView";
import { getPlayhead, getTimelineState, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";
import type { VideoProjectInfo } from "@/lib/video/videoApi";
import type { ProjectActions } from "../useProjectActions";

vi.mock("../timeline/mediaCache", () => ({ useImageThumbnail: () => undefined, useWaveform: () => [], useFrames: () => new Map() }));
vi.mock("../useNewMedia", () => ({ useNewMedia: () => {} }));
vi.mock("../useAssetThumbnail", () => ({ useAssetThumbnail: () => null }));
vi.mock("../playerClient", () => ({ acquirePlayer: async () => ({ url: "about:blank" }), releasePlayer: () => {}, resetPlayer: async () => {} }));
vi.mock("@/lib/video/soundSources", async (original) => ({ ...(await original<object>()), soundUrls: () => ({}), subscribeSounds: () => () => {}, useClipSounds: () => {} }));

const { VideoEditor } = await import("../VideoEditor");

const clip = (id: string, from: number): Clip => ({ id, type: "video", assetId: "a1", from, durationInFrames: 100, trimStart: 0 });
const doc = (): Timeline => ({
  version: 1,
  assets: [{ id: "a1", kind: "video", src: "media/a.mp4", name: "a.mp4", durationInFrames: 300, fps: 30, width: 1920, height: 1080 }],
  compositions: [{ id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 300, background: "#000000", tracks: [{ id: "t1", name: "Video", kind: "video", clips: [clip("c1", 0), clip("c2", 100)] }], markers: [] }],
});

let pressed = true;
let page: HTMLIFrameElement;
const sent: { type: string }[] = [];
const seen = vi.fn();
const clips = () => getTimelineState().timeline!.compositions[0].tracks[0].clips.map((c) => c.id);
const say = (data: object, source: Window | null = page.contentWindow) =>
  act(async () => void window.dispatchEvent(new MessageEvent("message", { data: { source: "nyxs-video", ...data }, source })));
const press = (key: string, mods: object = {}, source?: Window) =>
  say({ type: "keydown", key, code: "", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...mods }, source);

beforeEach(async () => {
  localStorage.clear();
  pressed = true;
  sent.length = 0;
  seen.mockClear();
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.requestFullscreen = async () => {};
  Object.defineProperty(navigator, "userActivation", { configurable: true, value: { get isActive() { return pressed; } } });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  setTimelineIo({ read: async () => JSON.stringify(doc()), write: async () => {}, watch: () => () => {} });
  window.addEventListener("keydown", seen);
  const project = { slug: "p", kind: "nyxs", path: "/p", name: "Trip", compositions: [], updatedAt: 0, installed: true } as VideoProjectInfo;
  const view = render(<VideoEditor workspace="ws" project={project} start={null} onBack={() => {}} projectActions={{ renaming: null, busy: null } as unknown as ProjectActions} visible />);
  await vi.waitFor(() => expect(getTimelineState().status).toBe("ready"));
  page = await vi.waitFor(() => view.container.querySelector("iframe")!);
  expect(page).not.toBeNull();
  page.contentWindow!.postMessage = ((m: { type: string }) => void sent.push(m)) as never;
  await say({ type: "ready", remotionVersion: "4" });
  sent.length = 0;
  page.focus();
  expect(document.activeElement).toBe(page);
});

afterEach(() => {
  cleanup();
  window.removeEventListener("keydown", seen);
  act(() => setPlayerFullscreen(false));
  resetTimelineStoreForTests();
  setTimelineIo();
  vi.restoreAllMocks();
});

describe("the keys pressed inside the player's page", () => {
  it("plays once for each press of Space", async () => {
    await press(" ");
    expect(sent.filter((m) => ["play", "pause", "toggle"].includes(m.type)).map((m) => m.type)).toEqual(["play"]);
  });

  it("moves the playhead with the arrows, not the clip that is selected", async () => {
    act(() => timelineActions.select(["c2"]));
    act(() => timelineActions.setPlayhead(50));
    await press("ArrowRight");
    expect(getPlayhead()).toBe(51);
    await press("ArrowLeft", { shiftKey: true });
    expect(getPlayhead()).toBe(41);
    expect(getTimelineState().timeline!.compositions[0].tracks[0].clips[1].from).toBe(100);
  });

  it("deletes, undoes, redoes and splits, one step each", async () => {
    act(() => timelineActions.select(["c1"]));
    await press("Delete");
    expect(clips()).toEqual(["c2"]);
    await press("z", { ctrlKey: true });
    expect(clips()).toEqual(["c1", "c2"]);
    expect(getTimelineState().canUndo).toBe(false);
    await press("z", { ctrlKey: true, shiftKey: true });
    expect(clips()).toEqual(["c2"]);
    await press("z", { ctrlKey: true });
    act(() => timelineActions.setPlayhead(40));
    await press("s");
    expect(clips()).toHaveLength(3);
  });

  it("undoes with nothing of the editor focused, and presses the button that has the focus", async () => {
    const key = (el: Element, k: string, mods: KeyboardEventInit = {}) => act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...mods })));
    act(() => timelineActions.select(["c1"]));
    await press("Delete");
    expect(clips()).toEqual(["c2"]);
    await key(document.body, "z", { ctrlKey: true });
    expect(clips()).toEqual(["c1", "c2"]);
    sent.length = 0;
    const bar = document.body.appendChild(document.createElement("button"));
    await key(bar, "y", { ctrlKey: true });
    expect(clips()).toEqual(["c2"]);
    await key(bar, " ");
    expect(sent.some((m) => m.type === "play" || m.type === "toggle")).toBe(false);
    bar.remove();
  });

  it("goes to full screen once", async () => {
    await press("f");
    expect(isPlayerFullscreen()).toBe(true);
  });

  it("clears the selection with Escape", async () => {
    act(() => timelineActions.select(["c1"]));
    await press("Escape");
    expect(getTimelineState().selection.clipIds).toEqual([]);
  });

  it("answers every key of the list, and says nothing of them to the rest of the app", async () => {
    for (const { key, mod, shift } of SHORTCUTS.flatMap((s) => s.bindings)) await press(key, { ctrlKey: !!mod, shiftKey: !!shift });
    expect(seen).not.toHaveBeenCalled();
  });
});

describe("what the player's page can't do with them", () => {
  beforeEach(() => { act(() => timelineActions.select(["c1"])); });

  it("reach another shortcut of the app", async () => {
    for (const key of ["k", "w", "Enter"]) await press(key, { ctrlKey: true });
    await press("F5");
    await press("Delete", { altKey: true });
    await say({ type: "keydown" });
    await say({ type: "keydown", key: { toLowerCase: () => "delete" } });
    expect(clips()).toEqual(["c1", "c2"]);
    expect(sent.filter((m) => !["setOverlay", "load"].includes(m.type))).toEqual([]);
    expect(seen).not.toHaveBeenCalled();
  });

  it("press one while the user is somewhere else", async () => {
    act(() => (document.querySelector("[data-video-keys]") as HTMLElement).focus());
    await press("Delete");
    expect(clips()).toEqual(["c1", "c2"]);
  });

  it("press one by itself: somebody has just pressed something", async () => {
    pressed = false;
    await press("Delete");
    expect(clips()).toEqual(["c1", "c2"]);
  });

  it("come from another window", async () => {
    await press("Delete", {}, window);
    expect(clips()).toEqual(["c1", "c2"]);
  });
});

describe("the volume", () => {
  it("opens over the bar, so nothing in it moves, and gives the keys back", () => {
    const slider = document.querySelector<HTMLInputElement>('input[type="range"][max="1"]')!;
    const over = slider.closest(".absolute")!;
    expect(over.className).toContain("bottom-full");
    slider.focus();
    act(() => void slider.dispatchEvent(new MouseEvent("pointerup", { bubbles: true })));
    expect(document.activeElement?.hasAttribute("data-video-keys")).toBe(true);
  });
});
