// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyTimeline } from "@/lib/video/timelineSchema";
import { closeTimeline, getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";
import { loadResume, trackResume } from "../projectResume";

/** Opens the video again, its document as it is now on disk. */
async function reopen(durationInFrames: number, compositionId = "Main") {
  await closeTimeline();
  const json = JSON.stringify(emptyTimeline({ width: 100, height: 100, fps: 30, durationInFrames, compositionId }));
  setTimelineIo({ read: async () => json, write: async () => undefined, watch: () => () => undefined });
  await openTimeline("ws", "trip");
}

const marks = () => {
  const { inPoint, outPoint } = getTimelineState();
  return [inPoint, outPoint];
};

afterEach(() => {
  resetTimelineStoreForTests();
  setTimelineIo();
  localStorage.clear();
  vi.useRealTimers();
});

describe("reopening a video", () => {
  it("brings back the in/out marks of the composition it was left on", async () => {
    await reopen(300);
    const stop = trackResume("ws", "trip");
    timelineActions.setInOut(30, 200);
    stop();
    const saved = loadResume("ws", "trip")!;
    expect(saved).toMatchObject({ compositionId: "Main", inPoint: 30, outPoint: 200 });

    await reopen(300);
    expect(marks()).toEqual([null, null]);
    timelineActions.restoreView(saved);
    expect(marks()).toEqual([30, 200]);
    // Shorter since: a mark past its end goes.
    await reopen(120);
    timelineActions.restoreView(saved);
    expect(marks()).toEqual([30, null]);
    // Opened on another composition, they aren't its marks.
    await reopen(300, "Short-1");
    timelineActions.restoreView(saved);
    expect(marks()).toEqual([null, null]);
  });
});
