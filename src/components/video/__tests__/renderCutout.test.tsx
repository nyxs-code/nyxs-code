// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getTranslations } from "@/lib/i18n";
import { resetCutoutsForTests } from "@/lib/video/cutoutJobs";

const api = vi.hoisted(() => ({ prepare: vi.fn(), render: vi.fn(async () => "r1"), cancel: vi.fn(async () => undefined), tell: null as ((e: unknown) => void) | null }));
const clip = { id: "a", type: "video", assetId: "f", from: 0, durationInFrames: 60, trimStart: 0, cutout: { behind: "none" } };
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("@/lib/video/videoApi")>()),
  render: api.render,
  renderCancel: async () => undefined,
  cutoutPrepare: api.prepare,
  cutouts: async () => ({ sources: {}, downloadMb: 0 }),
  cancelTool: api.cancel,
  readTimeline: async () => JSON.stringify({ assets: [{ id: "f", kind: "video", src: "f.mp4", name: "f", fps: 30 }], compositions: [{ id: "Main", fps: 30, tracks: [{ id: "t", kind: "video", clips: [clip] }] }] }),
  onRenderProgress: async () => () => undefined,
  onToolProgress: async (cb: (e: unknown) => void) => {
    api.tell = cb;
    return () => undefined;
  },
}));

import { RenderQueue } from "../render/RenderQueue";
import { cancelRender, clearFinished, getRenderJobs, startRender } from "../render/renderJobs";

const t = getTranslations("en-US").videoPanel;
const start = () => startRender("/w", "film", "Film · MP4", { compositionId: "Main", codec: "h264", outputName: "film" });
const source = { path: "p", url: "/cutout/f/people.mp4", spans: [[0, 4]], width: 1280, height: 720 };

beforeEach(() => {
  api.prepare.mockReset();
  api.render.mockClear();
  render(<RenderQueue workspace="/w" slug="film" onClose={vi.fn()} anchorRef={{ current: null }} />);
});
afterEach(() => {
  act(() => {
    for (const j of getRenderJobs()) void cancelRender(j.id);
    clearFinished();
  });
  cleanup();
  resetCutoutsForTests();
});

it("waits for the background to be out, saying so, and only then draws", async () => {
  let done = (_: unknown) => {};
  api.prepare.mockImplementation(() => new Promise((r) => (done = r)));
  const going = start();
  await waitFor(() => expect(api.prepare).toHaveBeenCalled());
  const jobId = api.prepare.mock.lastCall![4] as string;
  // Somebody waits for it: it goes before the work in the background.
  expect(api.prepare.mock.lastCall![6]).toBe(true);
  act(() => api.tell!({ jobId, stage: "cutout", progress: 0.42 }));
  expect(document.body.textContent).toContain(`${t.cutoutStage} · 42%`);
  expect(api.render).not.toHaveBeenCalled();
  done(source);
  await act(async () => void (await going));
  expect(api.render).toHaveBeenCalledOnce();
});

it("stops there, and stops the work too", async () => {
  let fail = (_: Error) => {};
  api.prepare.mockImplementation(() => new Promise((_r, no) => (fail = no)));
  api.cancel.mockImplementation(async () => fail(new Error("Cancelled.")) as undefined);
  const going = start();
  await waitFor(() => expect(api.prepare).toHaveBeenCalled());
  fireEvent.click(await screen.findByRole("button", { name: t.cancelRender }));
  await act(async () => void (await going));
  expect(getRenderJobs()[0].stage).toBe("cancelled");
  expect(api.render).not.toHaveBeenCalled();
});

it("asks before a download, in the user's words, and goes on from there", async () => {
  api.prepare.mockRejectedValueOnce("What finds the people isn't on this computer (36 MB to download).").mockResolvedValue(source);
  await act(async () => void (await start().catch(() => {})));
  expect(document.body.textContent).toContain(t.cutoutFirst.replace("{mb}", "36"));
  expect(document.body.textContent).not.toContain("isn't on this computer");
  expect(api.render).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: t.cutoutDownload.replace("{mb}", "36") }));
  await waitFor(() => expect(api.render).toHaveBeenCalledOnce());
  expect(api.prepare.mock.lastCall![5]).toBe(true);
  expect(getRenderJobs()).toHaveLength(1);
});
