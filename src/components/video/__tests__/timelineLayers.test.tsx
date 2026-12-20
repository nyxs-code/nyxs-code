// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Timeline as Doc } from "@/lib/video/timelineSchema";
import { openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";

vi.mock("../timeline/mediaCache", () => ({ useImageThumbnail: () => undefined, useWaveform: () => [], useFrames: () => new Map() }));
const { Timeline } = await import("../timeline/Timeline");

const doc: Doc = {
  version: 1,
  assets: [{ id: "pic", kind: "image", src: "media/p.png", name: "p.png" }],
  compositions: [{ id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 900, background: "#000000", markers: [], tracks: [{ id: "v", name: "v", kind: "video", clips: [{ id: "a", type: "image", assetId: "pic", from: 0, durationInFrames: 300 }] }] }],
};

beforeEach(async () => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  setTimelineIo({ read: async () => JSON.stringify(doc), write: async () => {}, watch: () => () => {} });
  await openTimeline("ws", "p");
  render(<Timeline />);
  act(() => { timelineActions.setPlayhead(40); timelineActions.setInOut(20, 200); });
});
afterEach(() => {
  cleanup();
  resetTimelineStoreForTests();
  setTimelineIo();
});

const layer = (el: Element) => Number(/(?:^|\s)z-\[?(\d+)/.exec(el.getAttribute("class") ?? "")?.[1] ?? 0);

it("keeps all that moves with the lanes under the track icons, however high it is among the clips", () => {
  const lanes = document.querySelector<HTMLElement>("[data-lanes]")!;
  const icons = lanes.previousElementSibling!;
  expect(icons.className).toContain("sticky");
  // The playhead's line, for one, is as high as the icons and comes after them.
  expect([...lanes.querySelectorAll("*")].some((el) => layer(el) >= layer(icons))).toBe(true);
  expect(lanes.className.split(" ")).toContain("isolate");
  expect(layer(lanes)).toBeLessThan(layer(icons));
});

it("draws the whole line of the playhead at the start, beside the icons", () => {
  act(() => timelineActions.setPlayhead(0));
  expect([...document.querySelectorAll<HTMLElement>("[data-playhead]")].map((el) => el.style.left)).toEqual(["0px", "0px"]);
  act(() => timelineActions.setPlayhead(40));
  const [head, line] = [...document.querySelectorAll<HTMLElement>("[data-playhead]")].map((el) => parseFloat(el.style.left));
  expect(head).toBe(line);
  expect(line).toBeGreaterThan(0);
});
