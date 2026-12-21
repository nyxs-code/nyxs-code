// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), convertFileSrc: (p: string) => p }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<object>()),
  thumbnails: async () => [],
  assetFrame: async () => "frame.jpg",
}));

import { MediaBin } from "../MediaBin";
import { getTranslations, setLanguage } from "@/lib/i18n";
import { emptyTimeline, type Asset, type Timeline } from "@/lib/video/timelineSchema";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";

const t = getTranslations("en-US").videoPanel;
const asset = (id: string, kind: Asset["kind"]): Asset => ({ id, kind, src: `media/${id}`, name: id, fps: 30, durationInFrames: 300 });

async function open(): Promise<void> {
  const tl: Timeline = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 900 });
  tl.assets = [asset("Pantalla", "video"), asset("Voz", "audio"), asset("Voz 2", "audio")];
  tl.compositions[0].tracks = [
    { id: "1", name: "1", kind: "video", clips: [{ id: "v1", type: "video", assetId: "Pantalla", from: 0, durationInFrames: 60, trimStart: 0 }, { id: "v2", type: "video", assetId: "Pantalla", from: 90, durationInFrames: 60, trimStart: 0 }] },
  ] as Timeline["compositions"][0]["tracks"];
  let json = JSON.stringify(tl);
  setTimelineIo({ read: async () => json, write: async (_w, _s, next) => void (json = next), watch: () => () => undefined });
  await openTimeline("/w", "p");
  render(<MediaBin workspace="/w" slug="p" />);
}

const names = () => getTimelineState().timeline!.assets.map((a) => a.id);
const clipCount = () => getTimelineState().timeline!.compositions[0].tracks[0].clips.length;

beforeEach(async () => {
  vi.useFakeTimers();
  await setLanguage("en-US");
});
afterEach(() => {
  cleanup();
  resetTimelineStoreForTests();
  setTimelineIo();
  vi.useRealTimers();
});

it("removes unused media from its right-click menu without asking", async () => {
  await open();
  fireEvent.contextMenu(screen.getByText("Voz 2"));
  await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(t.removeMedia) })));
  expect(names()).toEqual(["Pantalla", "Voz"]);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  timelineActions.undo();
  expect(names()).toEqual(["Pantalla", "Voz", "Voz 2"]);
});

it("asks first when clips use it, and Cancel keeps everything", async () => {
  await open();
  fireEvent.contextMenu(screen.getByText("Pantalla"));
  await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(t.removeMedia) })));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(screen.getByText(t.removeMediaUsed.replace("{n}", "2"))).toBeTruthy();
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: t.cancel })));
  expect(names()).toHaveLength(3);
  expect(clipCount()).toBe(2);
});

it("removes the picked media with Delete, and their clips once confirmed", async () => {
  await open();
  fireEvent.click(screen.getByText("Voz"));
  fireEvent.click(screen.getByText("Pantalla"), { ctrlKey: true });
  fireEvent.keyDown(screen.getByText("Voz"), { key: "Delete" });
  expect(screen.getByText(t.removeMediaTitleMany.replace("{n}", "2"))).toBeTruthy();
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: t.removeConfirm })));
  expect(names()).toEqual(["Voz 2"]);
  expect(clipCount()).toBe(0);
  timelineActions.undo();
  expect(names()).toEqual(["Pantalla", "Voz", "Voz 2"]);
  expect(clipCount()).toBe(2);
});
