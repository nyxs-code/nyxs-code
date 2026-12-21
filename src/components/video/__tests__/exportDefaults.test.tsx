// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  render: vi.fn(async () => "r1"),
  tell: null as ((e: unknown) => void) | null,
  moved: [] as string[][],
  shown: [] as string[],
}));
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("@/lib/video/videoApi")>()),
  render: api.render,
  renderCancel: async () => undefined,
  unreadableSounds: async () => ({}),
  onRenderProgress: async (cb: (e: unknown) => void) => {
    api.tell = cb;
    return () => undefined;
  },
  openOutput: async (path: string) => void api.shown.push(path),
  readTimeline: async () => JSON.stringify({ version: 1, assets: [], compositions: [{ id: "Main", name: "Film", width: 1920, height: 1080, fps: 30, durationInFrames: 90, background: "#000", markers: [], tracks: [] }] }),
  cutouts: async () => ({ sources: {}, downloadMb: 0 }),
}));
vi.mock("@/lib/video/videoStorage", () => ({
  moveExport: async (workspace: string, slug: string, path: string, folder: string) => {
    api.moved.push([workspace, slug, path, folder]);
    return `${folder}/film.mp4`;
  },
}));

import { getTranslations, setLanguage } from "@/lib/i18n";
import type { Timeline } from "@/lib/video/timelineSchema";
import { openTimeline, resetTimelineStoreForTests, setTimelineIo } from "@/lib/video/timelineStore";
import { resetVideoSettingsForTests, setVideoSettings } from "@/lib/video/videoSettings";
import { RenderDialog } from "../render/RenderDialog";
import { cancelRender, clearFinished, getRenderJobs } from "../render/renderJobs";

const t = getTranslations("en-US").videoPanel;
const doc: Timeline = {
  version: 1,
  assets: [],
  compositions: [{ id: "Main", name: "Film", width: 1920, height: 1080, fps: 30, durationInFrames: 90, background: "#000", markers: [], tracks: [] }],
};

beforeEach(async () => {
  setLanguage("en-US");
  localStorage.clear();
  resetVideoSettingsForTests();
  api.render.mockClear();
  api.moved = [];
  api.shown = [];
  setTimelineIo({ read: async () => JSON.stringify(doc), write: async () => {}, watch: () => () => {} });
  await openTimeline("/w", "film");
});
afterEach(() => {
  act(() => {
    for (const j of getRenderJobs()) void cancelRender(j.id);
    clearFinished();
  });
  cleanup();
  resetTimelineStoreForTests();
  setTimelineIo();
});

const dialog = () =>
  render(<RenderDialog open onClose={() => {}} workspace="/w" slug="film" comp={doc.compositions[0]} inPoint={null} outPoint={null} onStarted={() => {}} />);

describe("the export dialog", () => {
  it("opens with Settings › Export's choices", () => {
    setVideoSettings({ exportFormat: "webm", exportAudio: false });
    dialog();
    expect(screen.getByRole("radio", { name: new RegExp(t.formats.webm) }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: t.includeAudio }).getAttribute("aria-checked")).toBe("false");
  });

  it("encodes as Settings says, then moves the file to its folder and shows it", async () => {
    setVideoSettings({ exportGpu: false, exportFolder: "D:/Exports", exportReveal: true });
    dialog();
    // A change in the dialog counts for this export only.
    fireEvent.click(screen.getByRole("switch", { name: t.includeAudio }));
    fireEvent.click(screen.getByRole("button", { name: t.startRender }));
    await waitFor(() => expect(api.render).toHaveBeenCalledWith("/w", "film", expect.objectContaining({ gpuEncoder: false, muted: true })));
    act(() => api.tell!({ renderId: "r1", stage: "done", progress: 1, renderedFrames: 90, totalFrames: 90, outputPath: "/w/videos/film/out/film.mp4" }));
    await waitFor(() => expect(api.shown).toEqual(["D:/Exports/film.mp4"]));
    expect(api.moved).toEqual([["/w", "film", "/w/videos/film/out/film.mp4", "D:/Exports"]]);
    expect(getRenderJobs()[0].outputPath).toBe("D:/Exports/film.mp4");
  });

  it("leaves the file in out/ when Settings asks for nothing", async () => {
    dialog();
    fireEvent.click(screen.getByRole("button", { name: t.startRender }));
    await waitFor(() => expect(api.render).toHaveBeenCalled());
    expect(api.render).toHaveBeenCalledWith("/w", "film", expect.not.objectContaining({ gpuEncoder: false }));
    act(() => api.tell!({ renderId: "r1", stage: "done", progress: 1, renderedFrames: 90, totalFrames: 90, outputPath: "/w/videos/film/out/film.mp4" }));
    await act(async () => {});
    expect(api.moved).toEqual([]);
    expect(api.shown).toEqual([]);
  });
});
