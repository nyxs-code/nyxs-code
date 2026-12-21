import { keyframeFrames, getAnimatable } from "@/lib/video/timelineOps";
import { applyEasing, EASINGS, type Clip, type Easing, type EasingName, type Keyframe } from "@/lib/video/timelineSchema";

/** Where a clip goes from one keyframe to the next: what a curve shapes. Frames of the clip. */
export interface KeySegment {
  from: number;
  to: number;
  easing: Easing;
}

/** The stretch between keyframes a frame is in, or the nearest one; null with less than two. */
export function segmentAt(clip: Clip, frame: number): KeySegment | null {
  const segments = keyframeFrames(clip).flatMap(({ frame: from, paths }): KeySegment[] => {
    for (const path of paths) {
      const { keyframes } = getAnimatable(clip, path) as { keyframes: Keyframe<number>[] };
      const i = keyframes.findIndex((k) => k.frame === from);
      if (keyframes[i + 1]) return [{ from, to: keyframes[i + 1].frame, easing: keyframes[i].easing ?? "linear" }];
    }
    return [];
  });
  return segments.filter((s) => s.from <= frame).at(-1) ?? segments[0] ?? null;
}

/** The order of the menu: from the plainest to the most peculiar. */
export const CURVE_ORDER: readonly EasingName[] = ["linear", "ease-in-out", "ease-in", "ease-out", "back-in", "back-out", "elastic", "bounce", "spring", "hold"] satisfies typeof EASINGS;

export type Bezier = readonly [number, number, number, number];
/** The curve of one's own to begin with: slow at both ends, and more at the second one. */
export const FIRST_BEZIER: Bezier = [0.4, 0, 0.2, 1];

/** What the drawings show of a curve's values: some go under 0 or over 1. */
export const LOW = -0.32;
export const HIGH = 1.42;

export const curveX = (t: number, width: number, pad: number) => pad + t * (width - 2 * pad);
export const curveY = (v: number, height: number) => height * (1 - (v - LOW) / (HIGH - LOW));

const STEPS = 60;

/** A curve as an SVG path. */
export function curvePath(easing: Easing, width: number, height: number, pad: number): string {
  const x = (t: number) => curveX(t, width, pad).toFixed(1);
  const y = (v: number) => curveY(v, height).toFixed(1);
  if (easing === "hold") return `M${x(0)} ${y(0)}H${x(1)}V${y(1)}`;
  return `M${Array.from({ length: STEPS + 1 }, (_, i) => `${x(i / STEPS)} ${y(applyEasing(easing, i / STEPS))}`).join("L")}`;
}

const hundredths = (v: number) => Math.round(v * 100) / 100;

/** One handle of a curve of one's own put at a point, within what the drawing shows. */
export function moveHandle(b: Bezier, handle: 0 | 1, x: number, y: number): Bezier {
  const next = [...b] as [number, number, number, number];
  next[handle * 2] = hundredths(Math.min(1, Math.max(0, x)));
  next[handle * 2 + 1] = hundredths(Math.min(HIGH, Math.max(LOW, y)));
  return next;
}
