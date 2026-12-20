import { describe, expect, it } from "vitest";
import type { Track } from "@/lib/video/timelineSchema";
import { draggedFiles, dropPlan, kindOfMime, MIN_REPLACE_PX } from "../dropPlan";

const track = (extra: Partial<Track> = {}): Track => ({
  id: "t",
  name: "V",
  kind: "video",
  clips: [
    { id: "a", type: "video", assetId: "lake", from: 100, durationInFrames: 200, trimStart: 0 },
    { id: "b", type: "shape", shape: "rect", fill: "#fff", width: 10, height: 10, from: 300, durationInFrames: 200 },
  ],
  ...extra,
});
const beach = { kind: "video" as const, assetId: "beach", frames: 60 };

describe("dropPlan", () => {
  it("replaces over the middle of a clip and adds at its edges", () => {
    expect(dropPlan(track(), 200, 1, beach)).toEqual({ kind: "replace", clipId: "a" });
    expect(dropPlan(track(), 110, 1, beach)).toEqual({ kind: "add", frame: 500 });
    expect(dropPlan(track(), 290, 1, beach)).toEqual({ kind: "add", frame: 500 });
    expect(dropPlan(track(), 20, 1, beach)).toEqual({ kind: "add", frame: 20 });
  });

  it("adds over a clip too narrow to have a middle", () => {
    const zoom = (MIN_REPLACE_PX - 1) / 200;
    expect(dropPlan(track(), 200, zoom, beach).kind).toBe("add");
    expect(dropPlan(track(), 200, MIN_REPLACE_PX / 200, beach).kind).toBe("replace");
  });

  it("doesn't offer what can't be: locked, another kind, its own file, a clip with no file", () => {
    expect(dropPlan(track({ locked: true }), 200, 1, beach)).toEqual({ kind: "add", frame: null });
    expect(dropPlan(track(), 200, 1, { kind: "audio", frames: 60 })).toEqual({ kind: "add", frame: null });
    expect(dropPlan(track(), 200, 1, { ...beach, assetId: "lake" }).kind).toBe("add");
    expect(dropPlan(track(), 400, 1, beach).kind).toBe("add");
    expect(dropPlan(null, 0, 1, beach)).toEqual({ kind: "add", frame: null });
  });

  it("knows a system file by its type, and takes one at a time", () => {
    expect(["image/png", "audio/mpeg", "video/mp4", "font/woff2", "", "application/x-subrip"].map(kindOfMime)).toEqual(["image", "audio", "video", "font", null, null]);
    const dt = (types: string[]) => ({ items: types.map((type) => ({ kind: "file", type })) }) as unknown as DataTransfer;
    expect(draggedFiles(dt(["image/png"]))).toEqual({ kind: "image" });
    expect(draggedFiles(dt(["image/png", "image/png"]))).toBeNull();
    expect(draggedFiles(dt([""]))).toBeNull();
  });
});
