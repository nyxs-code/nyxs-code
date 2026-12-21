import { describe, expect, it } from "vitest";
import { EASINGS, type Clip } from "@/lib/video/timelineSchema";
import { CURVE_ORDER, curvePath, HIGH, LOW, moveHandle, segmentAt } from "../inspector/keyCurve";

const clip = (over: Partial<Clip>) => ({ id: "c", type: "image", assetId: "a", from: 0, durationInFrames: 100, ...over }) as Clip;

describe("the stretch between two keyframes", () => {
  const two = clip({
    opacity: { keyframes: [{ frame: 10, value: 0, easing: "bounce" }, { frame: 40, value: 1 }] },
    transform: { x: { keyframes: [{ frame: 40, value: 0 }, { frame: 80, value: 9 }] }, y: 0, scale: 1, rotation: 0 },
  });

  it("is the one the playhead is in, or the nearest", () => {
    expect(segmentAt(two, 25)).toEqual({ from: 10, to: 40, easing: "bounce" });
    expect(segmentAt(two, 40)).toEqual({ from: 40, to: 80, easing: "linear" });
    expect(segmentAt(two, 0)?.from).toBe(10);
    expect(segmentAt(two, 99)?.from).toBe(40);
  });

  it("needs two keyframes", () => {
    expect(segmentAt(clip({}), 0)).toBeNull();
    expect(segmentAt(clip({ opacity: { keyframes: [{ frame: 5, value: 1 }] } }), 5)).toBeNull();
  });
});

it("the menu has every curve there is", () => {
  expect([...CURVE_ORDER].sort()).toEqual([...EASINGS].sort());
  for (const e of CURVE_ORDER) expect(curvePath(e, 86, 46, 9)).not.toContain("NaN");
});

it("a handle stays within the drawing", () => {
  expect(moveHandle([0.4, 0, 0.2, 1], 0, -3, 9)).toEqual([0, HIGH, 0.2, 1]);
  expect(moveHandle([0.4, 0, 0.2, 1], 1, 0.333, -9)).toEqual([0.4, 0, 0.33, LOW]);
});
