// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTranslations, setLanguage } from "@/lib/i18n";
import { moveClips } from "@/lib/video/agentEdits";
import type { Reordered } from "@/lib/video/reorder";
import type { Clip, Timeline as Doc, Track } from "@/lib/video/timelineSchema";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions, undo } from "@/lib/video/timelineStore";

vi.mock("../timeline/mediaCache", () => ({ useImageThumbnail: () => undefined, useWaveform: () => [], useFrames: () => new Map() }));
const { Timeline } = await import("../timeline/Timeline");
const { tellReordered } = await import("../timeline/reorderTold");

const t = getTranslations("en-US");
const text = (id: string, from: number, len: number): Clip => ({ id, type: "text", text: id, from, durationInFrames: len, style: { fontFamily: "Inter", fontSize: 40, fontWeight: 600, color: "#ffffff", align: "center" } }) as Clip;
const image = (id: string, from: number, len: number): Clip => ({ id, type: "image", assetId: "pic", from, durationInFrames: len }) as Clip;
const track = (id: string, kind: Track["kind"], clips: Clip[]): Track => ({ id, name: id, kind, clips });
// On screen, top to bottom: titles, v2, v.
const doc = (): Doc => ({
  version: 1,
  assets: [{ id: "pic", kind: "image", src: "media/p.png", name: "p.png" }],
  compositions: [
    {
      id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 900, background: "#000000", markers: [],
      tracks: [track("v", "video", [image("a", 0, 100), image("b", 100, 200), image("d", 300, 50)]), track("v2", "video", [image("x", 0, 80)]), track("titles", "text", [text("across", 80, 40), text("on-b", 120, 60)])],
    },
  ],
});
const lay = (id = "v") => getTimelineState().timeline!.compositions[0].tracks.find((x) => x.id === id)!.clips.map((c) => `${c.id}@${c.from}`).join(" ");
const clip = (id: string) => document.querySelector<HTMLElement>(`[data-clip-id="${id}"]`)!;
const place = () => document.querySelector<HTMLElement>("[data-insertion]");
/** A pixel a frame, and everything at the top left: a pointer's place is its frame. */
const pointer = (on: Element | Window, type: string, x: number, y: number) => act(() => void fireEvent(on, new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })));
const down = (id: string, x: number) => pointer(clip(id), "pointerdown", x, rowY(id));
const move = (x: number, y = last) => pointer(window, "pointermove", x, y);
const up = () => pointer(window, "pointerup", 0, 0);
let last = 0;
function rowY(id: string): number {
  const row = clip(id).parentElement!;
  last = parseFloat(row.style.top) + 10;
  return last;
}

beforeEach(async () => {
  setLanguage("en-US");
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 1200 });
  // jsdom doesn't have it, and a pointer at the edge scrolls the lanes.
  HTMLElement.prototype.scrollBy = () => {};
  setTimelineIo({ read: async () => JSON.stringify(doc()), write: async () => {}, watch: () => () => {} });
  await openTimeline("ws", "p");
  render(<Timeline />);
  // The first fit comes in a frame.
  await act(async () => void (await new Promise((r) => requestAnimationFrame(() => r(null)))));
  act(() => timelineActions.setZoom(1));
});
afterEach(() => {
  cleanup();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  delete (HTMLElement.prototype as { scrollBy?: unknown }).scrollBy;
  resetTimelineStoreForTests();
  setTimelineIo();
});

describe("dragging a clip over others", () => {
  it("opens room where it would go in, and leaves it there when let go, in one step", () => {
    down("a", 50);
    move(60);
    move(250);
    // Held from frame 200: its place is the one after "b", and "b" has closed its gap.
    expect(lay()).toBe("b@0 a@200 d@300");
    expect([place()!.style.left, place()!.style.width]).toEqual(["200px", "99px"]);
    expect(clip("a").style.transform).toContain("--held-x");
    move(340);
    expect(lay()).toBe("b@0 d@200 a@250");
    up();
    expect(lay()).toBe("b@0 d@200 a@250");
    act(() => undo());
    expect(lay()).toBe("a@0 b@100 d@300");
    expect(getTimelineState().canUndo).toBe(false);
  });

  it("follows the pointer while it's held, off its place", () => {
    down("a", 50);
    move(230);
    const lanes = clip("a").closest<HTMLElement>("[data-making-room]")!;
    // 180 to the right, and its place is at 200.
    expect(lanes.style.getPropertyValue("--held-x")).toBe("-20px");
    move(245);
    expect(lanes.style.getPropertyValue("--held-x")).toBe("-5px");
    up();
    expect(lanes.style.getPropertyValue("--held-x")).toBe("0px");
  });

  it("goes back with Escape", () => {
    const before = getTimelineState().timeline;
    down("a", 50);
    move(250);
    expect(lay()).not.toBe("a@0 b@100 d@300");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(getTimelineState().timeline).toBe(before);
    expect(place()).toBeNull();
    expect(getTimelineState().canUndo).toBe(false);
  });

  it("moves to a free place as always, without touching the rest", () => {
    down("d", 310);
    move(510);
    expect(place()).toBeNull();
    up();
    expect(lay()).toBe("a@0 b@100 d@500");
  });

  it("puts several in together, in their order", () => {
    act(() => timelineActions.select(["a", "b"]));
    down("b", 150);
    move(260);
    up();
    expect(lay()).toBe("d@0 a@50 b@150");
  });

  it("goes into another track between its clips", () => {
    down("b", 150);
    const y = rowY("x");
    move(60, y);
    up();
    expect(lay("v2")).toBe("b@0 x@200");
    expect(lay()).toBe("a@0 d@300");
  });

  it("says what stayed behind, until something else is done", () => {
    down("a", 50);
    move(340);
    up();
    const status = screen.getByRole("status");
    expect(status.textContent).toContain(t.videoTimeline.reorderStays.replace("{names}", "across"));
    // "on-b" went with its clip; "across" was over the cut that is gone.
    expect(lay("titles")).toBe("on-b@20 across@80");
    fireEvent.click(screen.getByRole("button", { name: t.videoPanel.undo }));
    expect(lay()).toBe("a@0 b@100 d@300");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("names the ones that share a name once", () => {
    act(() => tellReordered({ stays: ["Voice", "across", "Voice"].map((name, i) => ({ id: `${i}`, name })), lostTransitions: [] as string[] } as Reordered));
    expect(screen.getByRole("status").textContent).toContain("Voice (2), across");
  });

  it("leaves what the agent's move_clips leaves", () => {
    const agent = moveClips(getTimelineState().timeline!, "Main", { clip_ids: ["a"], after: "d" });
    down("a", 50);
    move(340);
    up();
    expect(getTimelineState().timeline).toEqual(agent.timeline);
    expect(agent.message).toMatch(/across.*out of step/);
    const tl = getTimelineState().timeline!;
    expect(moveClips(tl, "Main", { clip_ids: ["a"], after: "d" }).timeline).toBe(tl);
    expect(() => moveClips(tl, "Main", { clip_ids: ["a"], before: "a" })).toThrow(/one of the clips to move/);
    expect(() => moveClips(tl, "Main", { clip_ids: ["a"], before: "b", frame: 3 })).toThrow(/leave out frame/);
    expect(() => moveClips(tl, "Main", { clip_ids: ["across"], before: "b" })).toThrow(/can't go on video track/);
  });
});
