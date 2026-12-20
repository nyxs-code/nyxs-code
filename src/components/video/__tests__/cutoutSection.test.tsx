// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTranslations } from "@/lib/i18n";
import { refreshCutouts, resetCutoutsForTests, useCutouts } from "@/lib/video/cutoutJobs";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions, useTimelineStore } from "@/lib/video/timelineStore";
import type { Clip, Timeline } from "@/lib/video/timelineSchema";

const api = vi.hoisted(() => ({ prepare: vi.fn(), attempt: vi.fn(), ready: vi.fn(), cancel: vi.fn(async () => {}), tell: null as ((e: unknown) => void) | null }));
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("@/lib/video/videoApi")>()),
  cutoutPrepare: api.prepare,
  cutoutTry: api.attempt,
  cutouts: api.ready,
  cancelTool: api.cancel,
  onToolProgress: async (cb: (e: unknown) => void) => {
    api.tell = cb;
    return () => {};
  },
}));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<typeof import("@tauri-apps/api/core")>()), convertFileSrc: (p: string) => `asset://${p}` }));
vi.mock("../useAssetThumbnail", () => ({ useAssetThumbnail: () => null }));

import { CutoutTrialView } from "../CutoutTrialView";
import { Inspector } from "../inspector/Inspector";
import { lasting, taking } from "../inspector/cutoutTime";

const t = getTranslations("en-US").videoPanel;
const video: Clip = { id: "a", type: "video", assetId: "a1", from: 0, durationInFrames: 240, trimStart: 0 };
const title = { id: "x", type: "text", from: 0, durationInFrames: 60, text: "Hi", style: { fontFamily: "Inter", fontSize: 80, fontWeight: 700, color: "#ffffff", align: "center" } } as Clip;
const doc = (): Timeline => ({
  version: 1,
  assets: [{ id: "a1", kind: "video", src: "media/a.mp4", name: "a.mp4", durationInFrames: 300, fps: 30, width: 1920, height: 1080 }],
  compositions: [{ id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 300, background: "#000000", tracks: [{ id: "v", name: "Video", kind: "video", clips: [video] }, { id: "t", name: "Text", kind: "text", clips: [title] }], markers: [] }],
});
const clip = (id: string) => getTimelineState().timeline!.compositions[0].tracks.flatMap((x) => x.clips).find((c) => c.id === id) as Clip & { cutout?: object; behindPeople?: boolean };
const source = { path: "p", url: "/cutout/f/people.mp4", spans: [[0, 8]], width: 1280, height: 720 };

const asked: object[] = [];
function Editor() {
  const ready = useTimelineStore((s) => !!s.timeline);
  asked.push(useCutouts("ws", "slug", "http://127.0.0.1:1"));
  return ready ? (
    <>
      <CutoutTrialView />
      <Inspector workspace="ws" slug="slug" />
    </>
  ) : null;
}
const open = async (id: string) => {
  await openTimeline("ws", "slug");
  act(() => timelineActions.select([id]));
  render(<Editor />);
  await act(async () => void (await refreshCutouts("ws", "slug")));
};
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  setTimelineIo({ read: async () => JSON.stringify(doc()), write: async () => {}, watch: () => () => {} });
  api.ready.mockResolvedValue({ sources: {}, downloadMb: 0 });
  api.attempt.mockResolvedValue({ output: "C:/t.png", people: 0.3, msPerLook: 100, msPerFrame: 20, looks: 0.6, others: 0 });
  api.prepare.mockReset().mockImplementation(() => new Promise(() => {}));
});
afterEach(() => {
  cleanup();
  resetCutoutsForTests();
  resetTimelineStoreForTests();
  setTimelineIo();
});

describe("taking out the background of a clip", () => {
  it("tries one frame, says how long it takes, and works while the user goes on", async () => {
    await open("a");
    fireEvent.click(button(t.cutout));
    expect(screen.getByText(t.cutoutAbout)).toBeTruthy();
    await act(async () => fireEvent.click(button(t.cutoutTry)));
    expect(document.querySelector('img[src="asset://C:/t.png"]')).not.toBeNull();
    expect(screen.getByText(new RegExp(t.cutoutLooks))).toBeTruthy();
    fireEvent.click(button(t.cutoutApply));
    expect(clip("a").cutout).toBeTruthy();
    expect(screen.getByText(t.cutoutQueued)).toBeTruthy();
    await waitFor(() => expect(api.prepare).toHaveBeenCalled(), { timeout: 3000 });
    const jobId = api.prepare.mock.lastCall![4] as string;
    act(() => api.tell!({ jobId, stage: "cutout", progress: 0.42 }));
    expect(screen.getByText(t.cutoutWorking.replace("{percent}", "42"))).toBeTruthy();
    act(() => api.tell!({ jobId, stage: "waiting for the player", progress: 0.42 }));
    expect(screen.getByText(t.cutoutWaiting)).toBeTruthy();
    act(() => api.tell!({ jobId, stage: "waiting in line", progress: 0.42 }));
    expect(screen.getByText(t.cutoutQueued)).toBeTruthy();
    // Stopping it leaves the clip as it was, and the work stops.
    fireEvent.click(button(t.cancel));
    expect(clip("a").cutout).toBeUndefined();
    await waitFor(() => expect(api.cancel).toHaveBeenCalledWith(jobId));
    fireEvent.click(button(t.cutout));
  });

  it("offers what goes behind and the way back once it's done", async () => {
    api.prepare.mockResolvedValue(source);
    await open("a");
    act(() => timelineActions.apply((tl, c) => ({ ...tl, compositions: tl.compositions.map((x) => (x.id === c ? { ...x, tracks: x.tracks.map((k) => ({ ...k, clips: k.clips.map((y) => (y.id === "a" ? ({ ...y, cutout: { behind: "none" } } as Clip) : y)) })) } : x)) })));
    fireEvent.click(button(t.cutout));
    await waitFor(() => expect(button(t.cutoutRestore)).toBeTruthy(), { timeout: 3000 });
    expect(asked.at(-1)).toEqual({ a1: { url: "http://127.0.0.1:1/cutout/f/people.mp4", spans: [[0, 8]], width: 1280, height: 720 } });
    fireEvent.click(button(t.cutoutBlurred));
    expect(clip("a").cutout).toEqual({ behind: "blur" });
    fireEvent.click(button(t.cutoutText));
    const added = getTimelineState().selection.clipIds[0];
    expect(clip(added)).toMatchObject({ type: "text", behindPeople: true });
    act(() => timelineActions.undo());
    expect(clip(added)).toBeUndefined();
    act(() => timelineActions.select(["a"]));
    fireEvent.click(button(t.cutoutRestore));
    expect(clip("a").cutout).toBeUndefined();
    fireEvent.click(button(t.cutout));
  });

  it("says when there is nobody, and doesn't offer to go on", async () => {
    api.attempt.mockResolvedValue({ output: "C:/t.png", people: 0, msPerLook: 100, msPerFrame: 20, looks: 0.6, others: 0 });
    await open("a");
    fireEvent.click(button(t.cutout));
    await act(async () => fireEvent.click(button(t.cutoutTry)));
    expect(screen.getByText(t.cutoutNobody)).toBeTruthy();
    expect(screen.queryByRole("button", { name: t.cutoutApply })).toBeNull();
    fireEvent.click(button(t.cutout));
  });

  it("says what the first time downloads before it does", async () => {
    api.ready.mockResolvedValue({ sources: {}, downloadMb: 36 });
    await open("a");
    fireEvent.click(button(t.cutout));
    expect(screen.getByText(t.cutoutFirst.replace("{mb}", "36"))).toBeTruthy();
    expect(api.attempt).not.toHaveBeenCalled();
    fireEvent.click(button(t.cutout));
  });

  it("asks for the download when a project from another computer needs it", async () => {
    api.ready.mockResolvedValue({ sources: {}, downloadMb: 36 });
    api.prepare.mockRejectedValueOnce("What finds the people isn't on this computer (36 MB to download).").mockResolvedValue(source);
    await open("a");
    act(() => timelineActions.apply((tl) => ({ ...tl, compositions: tl.compositions.map((x) => ({ ...x, tracks: x.tracks.map((k) => ({ ...k, clips: k.clips.map((y) => (y.id === "a" ? ({ ...y, cutout: { behind: "none" } } as Clip) : y)) })) })) })));
    fireEvent.click(button(t.cutout));
    const yes = t.cutoutDownload.replace("{mb}", "36");
    await waitFor(() => expect(button(yes)).toBeTruthy(), { timeout: 3000 });
    expect(api.prepare.mock.lastCall![5]).toBe(false);
    fireEvent.click(button(yes));
    await waitFor(() => expect(button(t.cutoutRestore)).toBeTruthy(), { timeout: 3000 });
    expect(api.prepare.mock.lastCall![5]).toBe(true);
    fireEvent.click(button(t.cutout));
  });
});

describe("a text over a video", () => {
  it("goes behind the person with one switch and comes back with it", async () => {
    await open("x");
    const behind = screen.getByRole("switch", { name: t.behindPeople });
    fireEvent.click(behind);
    expect(clip("x").behindPeople).toBe(true);
    expect(screen.getByText(t.cutoutQueued)).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: t.behindPeople }));
    expect(clip("x").behindPeople).toBeUndefined();
  });
});

describe("the time as it's read", () => {
  it("is one, or two while the computer is busy", () => {
    expect(taking({ secs: 600, freeSecs: 600 }, t)).toBe(t.cutoutTakes.replace("{time}", "10 min"));
    expect(taking({ secs: 1800, freeSecs: 800 }, t)).toBe(t.cutoutTakesBusy.replace("{from}", "14 min").replace("{to}", "30 min"));
  });

  it("is in fives of seconds, then in minutes", () => {
    expect(lasting(1, t)).toBe("5 s");
    expect(lasting(42, t)).toBe("45 s");
    expect(lasting(100, t)).toBe("2 min");
  });
});
