// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, Timeline } from "@/lib/video/timelineSchema";

const h = vi.hoisted(() => ({
  timeline: null as Timeline | null,
  slug: "trip",
  calls: [] as string[],
}));

vi.mock("@/lib/video/timelineStore", () => ({
  getTimelineState: () => ({ timeline: h.timeline, compositionId: "main", project: h.timeline ? { workspace: "C:/w", slug: h.slug } : null }),
  timelineActions: {
    select: (ids: string[]) => void h.calls.push(`select ${ids}`),
    showProperties: (id: string) => void h.calls.push(`properties ${id}`),
    apply: (fn: (tl: Timeline, c: string) => Timeline) => {
      h.timeline = fn(h.timeline as Timeline, "main");
    },
  },
}));
vi.mock("../shorts/shortsActions", () => ({ openShorts: async (id: string) => void h.calls.push(`shorts ${id}`) }));
vi.mock("../search/shotsPanel", () => ({ openShots: (id: string) => void h.calls.push(`shots ${id}`) }));
vi.mock("../record/recordPanelState", () => ({ openRecordPanel: () => void h.calls.push("record") }));
vi.mock("../library/openLibrary", () => ({ openLibrary: (tab: string) => void h.calls.push(`library ${tab}`) }));
vi.mock("../inspector/framePart", () => ({ revealFramePart: (part: string) => void h.calls.push(`part ${part}`) }));
vi.mock("@/lib/video/inspectorFocus", () => ({ setInspectorTab: (tab: string) => void h.calls.push(`tab ${tab}`) }));
vi.mock("@/lib/video/frameTarget", () => ({ setFrameEdit: (e: { target: unknown }) => void h.calls.push(`handles ${JSON.stringify(e.target)}`) }));

const { openEditorWith, readyTool, resetEditorOpeningForTests, useAskedPanel, useEditorOpening } = await import("../editorOpening");

const clip = (id: string, type: "video" | "audio", from: number) => ({ id, type, assetId: `asset-${id}`, from, durationInFrames: 60, trimStart: 0 }) as unknown as Clip;
const doc = (...clips: Clip[]): Timeline =>
  ({
    version: 1,
    assets: [],
    compositions: [{ id: "main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 120, markers: [], tracks: [{ id: "t", name: "T", kind: "video", clips }] }],
  }) as unknown as Timeline;

function Editor({ slug = "trip", ready = true }: { slug?: string; ready?: boolean }) {
  useEditorOpening("C:/w", slug, ready);
  useAskedPanel("silence", () => void h.calls.push("silences open"));
  return null;
}
const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));

beforeEach(() => {
  resetEditorOpeningForTests();
  Object.assign(h, { timeline: doc(clip("b", "video", 60), clip("a", "video", 0)), slug: "trip", calls: [] });
});
afterEach(cleanup);

describe("a project opened with something ready", () => {
  it("waits for the project's timeline and is taken once", async () => {
    const run = vi.fn();
    openEditorWith({ workspace: "C:/w", slug: "trip" }, run);
    const view = render(<Editor ready={false} />);
    await frame();
    expect(run).not.toHaveBeenCalled();
    view.rerender(<Editor />);
    await frame();
    expect(run).toHaveBeenCalledTimes(1);
    cleanup();
    render(<Editor />);
    await frame();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("is taken by a project already open, and never by another one", async () => {
    render(<Editor />);
    const [mine, other] = [vi.fn(), vi.fn()];
    openEditorWith({ workspace: "C:/w", slug: "other" }, other);
    openEditorWith({ workspace: "C:/w", slug: "trip" }, mine);
    await frame();
    expect(mine).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it("opens a panel of the timeline on the first video", async () => {
    openEditorWith({ workspace: "C:/w", slug: "trip" }, "silence");
    render(<Editor />);
    await frame();
    expect(h.calls).toEqual(["select a", "silences open"]);
  });

  it.each([
    ["shorts", ["shorts asset-a"]],
    ["shots", ["select a", "shots a"]],
    ["record", ["record"]],
    ["captions", ["library captions"]],
    ["search", ["library media"]],
    ["voice", ["tab audio", "properties a"]],
    ["cutout", ["tab look", "part cutout", "properties a"]],
    ["cover", ["tab look", "part cover", "properties a", 'handles {"cover":0}']],
  ] as const)("leaves %s ready", (tool, calls) => {
    readyTool(tool);
    expect(h.calls).toEqual(calls);
  });

  it("does nothing on a project without a clip the tool can use", () => {
    h.timeline = doc();
    for (const tool of ["shorts", "shots", "voice", "cutout", "cover"] as const) readyTool(tool);
    expect(h.calls).toEqual([]);
  });
});
