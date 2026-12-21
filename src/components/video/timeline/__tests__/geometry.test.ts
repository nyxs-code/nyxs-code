import { describe, expect, it } from "vitest";
import type { Composition } from "@/lib/video/timelineSchema";
import { TAIL_PX, fitZoom, laneWidthFor, layoutRows, rowAt, rulerLabel, rulerStep, rulerTicks, visibleClips } from "../geometry";

describe("timeline geometry", () => {
  it("picks ruler steps that keep labels apart at any zoom", () => {
    expect(rulerStep(40, 30).major).toBe(5);
    expect(rulerStep(3, 30).major).toBe(30);
    expect(rulerStep(0.05, 30).major).toBe(60 * 30);
    for (const zoom of [0.02, 0.3, 1, 4, 12, 40]) expect(rulerStep(zoom, 60).major * zoom).toBeGreaterThanOrEqual(90);
  });

  it("formats labels with frames only for sub-second steps", () => {
    expect(rulerLabel(95, 30, false)).toBe("0:03");
    expect(rulerLabel(95, 30, true)).toBe("0:03:05");
    expect(rulerLabel(30 * 3725, 30, false)).toBe("1:02:05");
  });

  it("draws the top layer first and finds rows by y", () => {
    const comp = {
      tracks: [
        { id: "bottom", name: "", kind: "video", clips: [] },
        { id: "top", name: "", kind: "text", clips: [] },
      ],
    } as unknown as Composition;
    const { rows, height } = layoutRows(comp);
    expect(rows.map((r) => r.track.id)).toEqual(["top", "bottom"]);
    expect(height).toBe(rows[0].height + rows[1].height);
    expect(rowAt(rows, 1)?.track.id).toBe("top");
    expect(rowAt(rows, rows[0].height + 1)?.track.id).toBe("bottom");
    expect(rowAt(rows, 9999)?.track.id).toBe("bottom");
  });

  it("returns only the clips in the visible range", () => {
    const clips = Array.from({ length: 500 }, (_, i) => ({ id: i, from: i * 10, durationInFrames: 10 }));
    expect(visibleClips(clips, 1005, 1031).map((c) => c.id)).toEqual([100, 101, 102, 103]);
    expect(visibleClips(clips, 6000, 7000)).toEqual([]);
  });
});

describe("how far the timeline scrolls", () => {
  // A 1:27 video at 30 fps in a 1900 px view, as the timeline that scrolled 25 % past its end.
  const frames = 87 * 30;
  const view = 1900;

  it("doesn't scroll when the whole video fits, fitted or not", () => {
    expect(laneWidthFor(frames, fitZoom(frames, view), view)).toBe(view);
    expect(laneWidthFor(frames, 1253 / frames, view)).toBe(view);
  });

  it("zoomed in, scrolls to the end and a short tail past it, never more", () => {
    const zoom = 1.5;
    expect(laneWidthFor(frames, zoom, view)).toBe(frames * zoom + TAIL_PX);
  });

  it("keeps room past the end while a clip is dragged, also in a fitted timeline", () => {
    const zoom = fitZoom(frames, view);
    expect(laneWidthFor(frames, zoom, view, true)).toBe(frames * zoom + TAIL_PX);
  });

  it("draws no ruler tick past the lanes, however far the view's window reaches", () => {
    const zoom = 1253 / frames;
    // The view's window is rounded out to 256 px and one more: 2304 for a 1900 px view.
    const { ticks } = rulerTicks(0, 2304, zoom, 30, view);
    expect(ticks.length).toBeGreaterThan(0);
    expect(Math.max(...ticks.map((t) => t.x))).toBeLessThanOrEqual(view);
    // Scrolled into a long timeline, the ticks still cover the view.
    const long = rulerTicks(4096, 6400, 3, 30, 20000).ticks;
    expect(long[0].x).toBeLessThanOrEqual(4096);
    expect(long[long.length - 1].x).toBeGreaterThan(6300);
  });
});
