// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTranslations, setLanguage } from "@/lib/i18n";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions, undo } from "@/lib/video/timelineStore";
import type { Asset, Clip, Timeline, Track } from "@/lib/video/timelineSchema";

const importMedia = vi.fn<(ws: string, slug: string, paths: string[]) => Promise<Asset[]>>();
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("@/lib/video/videoApi")>()),
  importMedia: (ws: string, slug: string, paths: string[]) => importMedia(ws, slug, paths),
  stageFile: async (_ws: string, f: File) => `C:/staged/${f.name}`,
}));
const improveSounds = vi.fn();
vi.mock("@/lib/video/clipSound", async (original) => ({ ...(await original<typeof import("@/lib/video/clipSound")>()), improveSounds }));
vi.mock("../../timeline/mediaCache", () => ({ useImageThumbnail: () => undefined, useWaveform: () => [], useFrames: () => new Map() }));
vi.mock("../../useAssetThumbnail", () => ({ useAssetThumbnail: () => null }));

const { Timeline: TimelineView } = await import("../../timeline/Timeline");
const { setAssetDragData } = await import("../../timeline/dnd");
const { ReplaceHost } = await import("../ReplaceHost");
const { openReplace, resetReplaceUiForTests } = await import("../replaceActions");
const t = getTranslations("en-US");
const tp = t.videoPanel;

const video = (id: string, seconds: number, extra: Partial<Asset> = {}): Asset => ({ id, kind: "video", src: `media/${id}.mp4`, name: id, durationInFrames: seconds * 30, fps: 30, width: 1920, height: 1080, ...extra });
const clip = (id: string, from: number, extra: object = {}): Clip => ({ id, type: "video", assetId: "lake", from, durationInFrames: 300, trimStart: 0, ...extra }) as Clip;
const doc = (track: Partial<Track> = {}): Timeline => ({
  version: 1,
  assets: [video("lake", 31), video("beach", 24), video("street", 8), video("phone", 20, { width: 1080, height: 1920 }), { id: "song", kind: "audio", src: "media/song.mp3", name: "song", durationInFrames: 900, fps: 30 }],
  compositions: [{ id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 900, background: "#000000", markers: [], tracks: [{ id: "v", name: "Video", kind: "video", clips: [clip("a", 0), clip("b", 300)], ...track }] }],
});
const clips = () => getTimelineState().timeline!.compositions[0].tracks.flatMap((tr) => tr.clips);
const at = (id: string) => clips().find((c) => c.id === id);

async function open(tl = doc()) {
  setTimelineIo({ read: async () => JSON.stringify(tl), write: async () => {}, watch: () => () => {} });
  await openTimeline("ws", "p");
  render(
    <>
      <TimelineView />
      <ReplaceHost workspace="ws" slug="p" visible />
    </>,
  );
  // The timeline fits the whole video on its next frame: after that, a pixel per frame.
  await act(async () => void (await new Promise((done) => requestAnimationFrame(done))));
  act(() => timelineActions.setZoom(1));
}

/** A drag's data, readable only where a browser lets it be. */
function dragData(files: File[] = []) {
  const data = new Map<string, string>();
  return {
    setData: (k: string, v: string) => void data.set(k, v),
    getData: (k: string) => data.get(k) ?? "",
    get types() {
      return files.length ? ["Files"] : [...data.keys()];
    },
    items: files.map((f) => ({ kind: "file", type: f.type })),
    files,
    dropEffect: "none",
    effectAllowed: "all",
  };
}
const lanes = () => document.querySelector<HTMLElement>('[data-clip-id="a"]')!.parentElement!.parentElement!;
/** jsdom's drag events drop the pointer's place and the data, so both are put on the event. */
async function drag(type: "dragOver" | "drop", data: object, frame: number) {
  const e = createEvent[type](lanes());
  Object.defineProperties(e, { dataTransfer: { value: data }, clientX: { value: frame }, clientY: { value: 5 } });
  await act(async () => {
    fireEvent(lanes(), e);
  });
}

beforeEach(() => {
  setLanguage("en-US");
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  importMedia.mockReset();
  improveSounds.mockReset();
});
afterEach(() => {
  cleanup();
  resetReplaceUiForTests();
  resetTimelineStoreForTests();
  setTimelineIo();
});

describe("choosing a clip's new file", () => {
  it("opens from the clip's menu, replaces in one undo step and tells what didn't match", async () => {
    await open();
    fireEvent.contextMenu(document.querySelector('[data-clip-id="a"]')!);
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(tp.replaceMenu) }));
    const panel = screen.getByRole("dialog", { name: tp.replaceTitle.replace("{name}", "lake") });
    // What the clip can play and isn't playing already.
    expect([...panel.querySelectorAll("button[aria-label]:not([role=switch])")].map((b) => b.getAttribute("aria-label")!.split(",")[0])).toEqual([tp.close, "beach", "street", "phone"]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^street/ })));
    expect(at("a")).toMatchObject({ assetId: "street", durationInFrames: 240 });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(tp.replaceGapLeft);
    act(() => undo());
    expect(at("a")).toMatchObject({ assetId: "lake", durationInFrames: 300 });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("opens with R on the selected clip, and changes the others with that file when asked", async () => {
    await open();
    act(() => timelineActions.select(["b"]));
    fireEvent.keyDown(screen.getByLabelText(t.videoTimeline.label), { key: "r" });
    fireEvent.click(screen.getByRole("switch", { name: tp.replaceAllOne }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^beach/ })));
    expect([at("a"), at("b")]).toMatchObject([{ assetId: "beach" }, { assetId: "beach" }]);
    act(() => undo());
    expect([at("a"), at("b")]).toMatchObject([{ assetId: "lake" }, { assetId: "lake" }]);
  });

  it("goes away with Escape, and when the clip does", async () => {
    await open();
    act(() => openReplace("a", 0, 0));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => openReplace("a", 0, 0));
    await act(async () => void timelineActions.apply((tl, c) => ({ ...tl, compositions: tl.compositions.map((x) => (x.id === c ? { ...x, tracks: x.tracks.map((tr) => ({ ...tr, clips: [] })) } : x)) })));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("what's left to decide", () => {
  const replace = async (name: string) => {
    act(() => openReplace("a", 0, 0));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${name}`) })));
  };

  it("slows the clip down to fill its place", async () => {
    await open();
    await replace("street");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: tp.replaceSlow })));
    expect(at("a")).toMatchObject({ durationInFrames: 300, playbackRate: 0.8 });
    expect(screen.queryByRole("status")).toBeNull();
    // The button is gone: the timeline has the keyboard, so its keys still work.
    expect(document.activeElement).toBe(screen.getByLabelText(t.videoTimeline.label));
  });

  it("closes the gap", async () => {
    await open();
    await replace("street");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: tp.replaceCloseGap })));
    expect(at("b")).toMatchObject({ from: 240 });
  });

  it("fills the screen with a vertical one", async () => {
    await open();
    await replace("phone");
    expect(screen.getByRole("status").textContent).toContain(tp.replaceVertical.replace("{name}", "phone"));
    expect(screen.getByRole("status").textContent).toContain(tp.replaceBarsSides);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: tp.replaceFillScreen })));
    expect(at("a")).toMatchObject({ assetId: "phone", fit: "cover" });
  });

  it("measures a leveled clip's new file, in the same undo step and without losing the notice", async () => {
    const tl = doc();
    tl.compositions[0].tracks[0].clips[0] = clip("a", 0, { sound: { gainDb: -4 } });
    await open(tl);
    improveSounds.mockResolvedValue([{ clipId: "a", assetId: "street", sound: { gainDb: 7 }, quiet: false, files: {} }]);
    await replace("street");
    expect(improveSounds.mock.calls[0][2]).toMatchObject([{ id: "a", assetId: "street" }]);
    expect(at("a")).toMatchObject({ assetId: "street", sound: { gainDb: 7 } });
    expect(screen.getByRole("status").textContent).toContain(tp.replaceGapLeft);
    act(() => undo());
    expect(at("a")).toMatchObject({ assetId: "lake", sound: { gainDb: -4 } });
  });

  it("leaves the new file at its own volume when it can't be measured, and says it", async () => {
    const tl = doc();
    tl.compositions[0].tracks[0].clips[0] = clip("a", 0, { sound: { gainDb: -4 } });
    await open(tl);
    improveSounds.mockRejectedValue(new Error("no sound in it"));
    await replace("beach");
    expect(at("a")).not.toHaveProperty("sound");
    expect(screen.getByRole("alert").textContent).toContain("no sound in it");
  });

  it("says nothing when everything matched, and goes at the clip's next change", async () => {
    await open();
    await replace("beach");
    expect(screen.queryByRole("status")).toBeNull();
    await replace("street");
    await act(async () => void timelineActions.updateClip("a", { opacity: 0.5 }));
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("dropping on the timeline", () => {
  const overlay = () => screen.queryAllByText(tp.replace).length > 0;

  it("replaces over the middle of a clip, and shows it first", async () => {
    await open();
    const data = dragData();
    setAssetDragData(data as unknown as DataTransfer, "beach");
    await drag("dragOver", data, 150);
    expect(overlay()).toBe(true);
    await drag("dragOver", data, 5);
    expect(overlay()).toBe(false);
    await drag("drop", data, 150);
    expect(at("a")).toMatchObject({ assetId: "beach", from: 0, durationInFrames: 300 });
    expect(clips()).toHaveLength(2);
    expect(overlay()).toBe(false);
  });

  it("adds at the edge of a clip, as it did", async () => {
    await open();
    const data = dragData();
    setAssetDragData(data as unknown as DataTransfer, "beach");
    await drag("drop", data, 5);
    expect(clips()).toHaveLength(3);
    expect(at("a")).toMatchObject({ assetId: "lake" });
  });

  it("takes one file from the system onto a clip, with its import in the same undo step", async () => {
    await open();
    importMedia.mockResolvedValue([video("fresh", 20)]);
    const data = dragData([new File(["x"], "fresh.mp4", { type: "video/mp4" })]);
    await drag("dragOver", data, 150);
    expect(overlay()).toBe(true);
    await drag("drop", data, 150);
    expect(importMedia).toHaveBeenCalledWith("ws", "p", ["C:/staged/fresh.mp4"]);
    expect(at("a")).toMatchObject({ assetId: "fresh" });
    act(() => undo());
    expect(getTimelineState().timeline!.assets.map((a) => a.id)).not.toContain("fresh");
    expect(at("a")).toMatchObject({ assetId: "lake" });
  });

  it("adds several one after another, from where they're dropped", async () => {
    await open();
    importMedia.mockResolvedValue([video("one", 2), video("two", 3)]);
    const files = ["one", "two"].map((n) => new File(["x"], `${n}.mp4`, { type: "video/mp4" }));
    await drag("drop", dragData(files), 700);
    expect(clips().slice(2)).toMatchObject([{ assetId: "one", from: 700, durationInFrames: 60 }, { assetId: "two", from: 760, durationInFrames: 90 }]);
    act(() => undo());
    expect(clips()).toHaveLength(2);
  });

  it("says why a file couldn't come in, and changes nothing", async () => {
    await open();
    importMedia.mockRejectedValue(new Error("it can't be read"));
    await drag("drop", dragData([new File(["x"], "bad.mp4", { type: "video/mp4" })]), 150);
    expect(screen.getByRole("alert").textContent).toContain("it can't be read");
    expect(at("a")).toMatchObject({ assetId: "lake" });
  });

  it("doesn't offer it on a locked track", async () => {
    await open(doc({ locked: true }));
    const data = dragData();
    setAssetDragData(data as unknown as DataTransfer, "beach");
    await drag("dragOver", data, 150);
    expect(overlay()).toBe(false);
    act(() => timelineActions.select(["a"]));
    fireEvent.keyDown(screen.getByLabelText(t.videoTimeline.label), { key: "r" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

