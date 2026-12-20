// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeVideo } from "@/lib/video/__tests__/fakeHistory";

let video: FakeVideo;
vi.mock("@/lib/ipc", async (original) => ({
  ...(await original<typeof import("@/lib/ipc")>()),
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => video.command(cmd, args)),
}));
vi.mock("@/lib/fsWatch", () => ({ changeMayTouch: () => false, subscribeFsChange: () => () => {} }));
vi.mock("../../timeline/mediaCache", () => ({ useImageThumbnail: () => undefined, useWaveform: () => [], useFrames: () => new Map() }));
vi.mock("../../useNewMedia", () => ({ useNewMedia: () => {} }));
vi.mock("../../useAssetThumbnail", () => ({ useAssetThumbnail: () => null }));
const pressed: string[] = [];
vi.mock("../../usePlayer", async (original) => ({
  ...(await original<typeof import("../../usePlayer")>()),
  usePlayer: () => ({
    iframeRef: { current: null },
    state: { url: null, ready: false, playing: false, rate: 1, volume: 1, muted: false, loop: false, zoom: "fit", safeAreas: false, grid: false, sceneIssues: [] },
    actions: new Proxy({}, { get: (_t, name) => () => void pressed.push(String(name)) }),
  }),
}));

import { getTranslations, setLanguage } from "@/lib/i18n";
import type { Clip, Timeline } from "@/lib/video/timelineSchema";
import { flushSave, getShownState, getTimelineState, historyLoaded, resetTimelineStoreForTests, serializeTimeline, timelineActions } from "@/lib/video/timelineStore";
import { resetVideoControlForTests } from "@/lib/video/videoControl";
import type { VideoProjectInfo } from "@/lib/video/videoApi";
import type { ProjectActions } from "../../useProjectActions";
import { VideoEditor } from "../../VideoEditor";
import { changesText, dayText } from "../words";

const t = getTranslations("en-US").videoPanel;
const clip = (id: string, from: number): Clip => ({ id, type: "video", assetId: "a1", from, durationInFrames: 60, trimStart: 0 });
const doc = (clips: Clip[]): Timeline => ({
  version: 1,
  assets: [{ id: "a1", kind: "video", src: "media/a.mp4", name: "a.mp4", durationInFrames: 300, fps: 30, width: 1920, height: 1080 }],
  compositions: [{ id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 300, background: "#000000", tracks: [{ id: "t1", name: "Video", kind: "video", clips }], markers: [] }],
});
const ids = (tl = getTimelineState().timeline!) => tl.compositions[0].tracks[0].clips.map((c) => c.id).join(" ");
let width = 1296;

beforeEach(() => {
  setLanguage("en-US");
  localStorage.clear();
  width = 1296;
  pressed.length = 0;
  video = new FakeVideo(serializeTimeline(doc([clip("a", 0)])));
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    private cb: (e: { contentRect: { width: number; height: number } }[]) => void;
    constructor(cb: (e: { contentRect: { width: number; height: number } }[]) => void) {
      this.cb = cb;
    }
    observe() {
      this.cb([{ contentRect: { width, height: 900 } }]);
    }
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  resetTimelineStoreForTests();
  resetVideoControlForTests();
});

async function mount() {
  const project = { slug: "p", kind: "nyxs", path: "/p", name: "Trip", compositions: [], updatedAt: 0, installed: true } as VideoProjectInfo;
  render(<VideoEditor workspace="ws" project={project} start={null} onBack={() => {}} projectActions={{ renaming: null, busy: null } as unknown as ProjectActions} visible />);
  await vi.waitFor(() => expect(getTimelineState().status).toBe("ready"));
  await act(() => historyLoaded());
  // One version with "a" (on opening), and the video goes on with "b".
  await act(async () => {
    timelineActions.apply((tl) => ({ ...tl, compositions: [{ ...tl.compositions[0], tracks: [{ ...tl.compositions[0].tracks[0], clips: [clip("a", 0), clip("b", 100)] }] }] }));
    await flushSave();
  });
}
const panel = () => screen.getByRole("dialog", { name: t.verTitle });
const openPanel = async () => {
  await act(async () => fireEvent.click(screen.getByRole("button", { name: t.verTitle })));
  await vi.waitFor(() => expect(within(panel()).getByText(t.verClose)).toBeTruthy());
};
const press = (name: string, within_ = panel()) => act(async () => fireEvent.click(within(within_).getAllByRole("button", { name })[0]));
const editor = () => document.querySelector<HTMLElement>("[data-video-keys]")!;

describe("the versions", () => {
  it("are listed under the clock, and one is saved with a name", async () => {
    await mount();
    await openPanel();
    await press(t.verSaveNow);
    const field = screen.getByRole("textbox", { name: t.verName });
    fireEvent.change(field, { target: { value: "First cut" } });
    await act(async () => fireEvent.submit(field.closest("form")!));
    await vi.waitFor(() => expect(within(panel()).getByText("First cut")).toBeTruthy());
    expect(video.versions.at(-1)).toMatchObject({ reason: "named", name: "First cut" });
    fireEvent.keyDown(panel(), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: t.verTitle })).toBeNull();
  });

  it("are looked at without touching the video, with the mouse, the keys or the agent's edits", async () => {
    await mount();
    await openPanel();
    await press(t.verSee);
    expect(ids(getShownState().timeline!)).toBe("a");
    expect(ids()).toBe("a b");
    // The library, the inspector and the timeline's tools don't answer.
    expect(screen.getByText(t.import).closest("[inert]")).not.toBeNull();
    expect((screen.getByRole("button", { name: t.render }) as HTMLButtonElement).disabled).toBe(true);
    for (const key of ["Delete", "s", "r", "m"]) fireEvent.keyDown(editor(), { key });
    fireEvent.keyDown(editor(), { key: "z", ctrlKey: true });
    expect(ids()).toBe("a b");
    fireEvent.keyDown(editor(), { key: " " });
    expect(pressed).toEqual(["toggle"]);
    fireEvent.keyDown(editor(), { key: "Escape" });
    expect(getShownState().viewing).toBeNull();
    expect(screen.queryByText(t.verBack)).toBeNull();
  });

  it("come back as one step, which the notice undoes while nothing else was done", async () => {
    await mount();
    await openPanel();
    await press(t.verRestore);
    await vi.waitFor(() => expect(ids()).toBe("a"));
    const notice = await vi.waitFor(() => screen.getByText(/back at the version/).closest<HTMLElement>("[role=status]")!);
    await press(t.undo, notice);
    expect(ids()).toBe("a b");
    expect(screen.queryByText(/back at the version/)).toBeNull();

    await openPanel();
    // What there was before restoring is the newest one now.
    await act(async () => fireEvent.click(within(panel()).getAllByRole("button", { name: t.verRestore }).at(-1)!));
    await vi.waitFor(() => expect(ids()).toBe("a"));
    act(() => timelineActions.updateComposition({ background: "#ffffff" }));
    expect(screen.queryByText(/back at the version/)).toBeNull();
  });

  it("are deleted only after asking, and say which scenes an undo left", async () => {
    video.code = { "scenes/Map.tsx": "one" };
    await mount();
    video.code["scenes/Map.tsx"] = "two";
    await openPanel();
    await press(t.verRestore);
    await vi.waitFor(() => expect(ids()).toBe("a"));
    video.code["scenes/Map.tsx"] = "by hand";
    fireEvent.keyDown(editor(), { key: "z", ctrlKey: true });
    await vi.waitFor(() => expect(screen.getByText(/scenes\/Map\.tsx/)).toBeTruthy());

    await openPanel();
    const before = video.versions.length;
    await press(t.verOptions);
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: t.deleteProject })));
    expect(video.versions).toHaveLength(before);
    await act(async () => fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: t.deleteProject })));
    await vi.waitFor(() => expect(video.versions).toHaveLength(before - 1));
  });

  it("are in the project's menu where the header has no room", async () => {
    width = 500;
    await mount();
    expect(screen.queryByRole("button", { name: t.verTitle })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t.projectMenu }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: t.verTitle })));
    expect(panel()).toBeTruthy();
  });
});

describe("what changed, in words", () => {
  const none = { added: 0, removed: 0, changed: 0, texts: 0, scenes: 0, format: false, first: false };
  it("says the three that matter most", () => {
    expect(changesText({ ...none, added: 3, texts: 1 }, t)).toBe("3 more clips, 1 text changed");
    expect(changesText({ ...none, added: 1, removed: 2, texts: 2, scenes: 1, changed: 9 }, t)).toBe("1 more clip, 2 fewer clips, 2 texts changed");
    expect(changesText(none, t)).toBe(t.verSmall);
    expect(changesText({ ...none, first: true }, t)).toBe(t.verFirst);
  });
  it("says the day by the calendar, not by the hours", () => {
    const at = (d: number, h: number) => new Date(2026, 11, d, h).getTime();
    expect(dayText(at(19, 23), at(20, 1))).toBe("yesterday");
    expect(dayText(at(20, 0), at(20, 23))).toBe("today");
    expect(dayText(at(8, 12), at(20, 1))).toContain("8");
  });
});
