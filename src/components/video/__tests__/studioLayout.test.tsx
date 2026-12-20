// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, Timeline } from "@/lib/video/timelineSchema";
import { getTranslations, setLanguage } from "@/lib/i18n";
import { setInspectorTab } from "@/lib/video/inspectorFocus";
import { flushSave, getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";
import type { VideoProjectInfo } from "@/lib/video/videoApi";
import type { ProjectActions } from "../useProjectActions";

vi.mock("../timeline/mediaCache", () => ({ useImageThumbnail: () => undefined, useWaveform: () => [], useFrames: () => new Map() }));
vi.mock("../useNewMedia", () => ({ useNewMedia: () => {} }));
vi.mock("../useAssetThumbnail", () => ({ useAssetThumbnail: () => null }));
vi.mock("../usePlayer", async (original) => ({
  ...(await original<typeof import("../usePlayer")>()),
  usePlayer: () => ({
    iframeRef: { current: null },
    state: { url: null, ready: false, playing: false, rate: 1, volume: 1, muted: false, loop: false, zoom: "fit", safeAreas: false, grid: false, sceneIssues: [] },
    actions: new Proxy({}, { get: () => () => {} }),
  }),
}));

const { VideoEditor } = await import("../VideoEditor");
const t = getTranslations("en-US").videoPanel;

const clip: Clip = { id: "c1", type: "video", assetId: "a1", from: 0, durationInFrames: 120, trimStart: 0 };
const doc = (): Timeline => ({
  version: 1,
  assets: [{ id: "a1", kind: "video", src: "media/a.mp4", name: "a.mp4", durationInFrames: 300, fps: 30, width: 1920, height: 1080 }],
  compositions: [{ id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 300, background: "#000000", tracks: [{ id: "t1", name: "Video", kind: "video", clips: [clip] }], markers: [] }],
});

let size = { width: 1296, height: 900 };
const observers = new Set<() => void>();
const resize = (width: number, height: number) => {
  size = { width, height };
  act(() => observers.forEach((o) => o()));
};

beforeEach(() => {
  setLanguage("en-US");
  localStorage.clear();
  size = { width: 1296, height: 900 };
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    private run: () => void;
    constructor(cb: (e: { contentRect: typeof size }[]) => void) {
      this.run = () => cb([{ contentRect: size }]);
    }
    observe() {
      observers.add(this.run);
      this.run();
    }
    unobserve() {}
    disconnect() {
      observers.delete(this.run);
    }
  };
  // jsdom lays nothing out: the editor counts as on screen.
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.setPointerCapture = () => {};
  setTimelineIo({ read: async () => JSON.stringify(doc()), write: async () => {}, watch: () => () => {} });
});

afterEach(() => {
  cleanup();
  act(() => setInspectorTab("look"));
  resetTimelineStoreForTests();
  setTimelineIo();
});

async function mount() {
  const project = { slug: "p", kind: "nyxs", path: "/p", name: "Trip", compositions: [], updatedAt: 0, installed: true } as VideoProjectInfo;
  render(<VideoEditor workspace="ws" project={project} start={null} onBack={() => {}} projectActions={{ renaming: null, busy: null } as unknown as ProjectActions} visible />);
  await vi.waitFor(() => expect(getTimelineState().status).toBe("ready"));
  await act(async () => {});
}
const tool = (name: string) => screen.getByRole("tab", { name });
const bin = () => screen.queryByText(t.import);

describe("the editor on different screens", () => {
  it("has the library beside the player when there is room, and over it when there isn't", async () => {
    await mount();
    expect(bin()).not.toBeNull();

    resize(700, 620);
    expect(bin()).toBeNull();
    // The tools stay, and each opens its panel over the player.
    await act(async () => fireEvent.click(tool(t.media)));
    expect(bin()).not.toBeNull();
    fireEvent.keyDown(tool(t.media), { key: "Escape" });
    expect(bin()).toBeNull();

    // Back on a wide screen the layout is the one it had.
    resize(1296, 900);
    expect(bin()).not.toBeNull();
  });

  it("brings the inspector over the player when a clip's properties are asked for", async () => {
    await mount();
    resize(560, 620);
    expect(screen.queryByText(t.compositionSettings)).toBeNull();
    act(() => timelineActions.showProperties("c1"));
    expect(screen.queryByText(t.framing)).not.toBeNull();
  });
});

describe("the inspector's tabs", () => {
  it("has the parts of a video clip, each in its tab", async () => {
    await mount();
    act(() => timelineActions.select(["c1"]));
    expect(screen.queryByText(t.imageAdjust)).not.toBeNull();
    fireEvent.click(tool(t.tabSpeed));
    expect(screen.queryByText(t.imageAdjust)).toBeNull();
    expect(screen.queryByLabelText(t.trimStart)).not.toBeNull();
    fireEvent.click(tool(t.tabAnimate));
    expect(screen.queryByText(t.transitionIn)).not.toBeNull();
  });

  it("moves the brightness as a share over or under the picture's own", async () => {
    await mount();
    act(() => timelineActions.select(["c1"]));
    const field = screen.getByLabelText(t.effectKinds.brightness);
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "8" } });
    fireEvent.keyDown(field, { key: "Enter" });
    const effects = () => getTimelineState().timeline?.compositions[0].tracks[0].clips[0].effects;
    expect(effects()).toEqual([{ kind: "brightness", amount: 1.08 }]);
    expect((screen.getByLabelText(t.effectKinds.brightness) as HTMLInputElement).value).toBe("+8");
  });

  it("gives the editor the focus as a slider is pressed, so Ctrl+Z undoes the drag", async () => {
    await mount();
    act(() => timelineActions.select(["c1"]));
    const track = screen.getByLabelText(t.opacity).closest("div")!.querySelector(".cursor-ew-resize")!;
    // jsdom has no PointerEvent, so fireEvent.pointerDown would come without its button.
    fireEvent(track, new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    expect(document.activeElement?.hasAttribute("data-video-keys")).toBe(true);
  });
});

describe("the save note", () => {
  it("says an edit is on its way to disk, and that it got there", async () => {
    await mount();
    expect(screen.queryByText(t.saved)).not.toBeNull();
    act(() => void timelineActions.updateClip("c1", { name: "Lake" }));
    expect(screen.queryByText(t.saving)).not.toBeNull();
    await act(() => flushSave());
    expect(screen.queryByText(t.saved)).not.toBeNull();
  });

  it("comes back to saved when the edit was undone before it was written", async () => {
    await openTimeline("ws", "p");
    timelineActions.updateClip("c1", { name: "Lake" });
    await flushSave();
    timelineActions.updateClip("c1", { name: "Boat" });
    timelineActions.undo();
    expect(getTimelineState().saved).toBe(false);
    await flushSave();
    expect(getTimelineState().saved).toBe(true);
  });
});
