import { useEffect } from "react";
import * as Remotion from "remotion";
import type { CameraState } from "./camera";
import type { Scene } from "./direct";
import { STEPS_MARK, sceneSteps, stepView } from "./footsteps";
import { pathAt, type PathKey, type Vec3 } from "./math";
import { footfalls, type Walk } from "./stride3d";

// While nyxs/review.mjs collects a composition's footsteps (its `steps` task, NYXS_PLAN), every figure logs its
// landings, walking or stepping round as it turns, at the composition's frames, with the stretch of its <Sequence> so the task knows what it has seen.
// Outside that task nothing runs.

const planning = () => Boolean((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.NYXS_PLAN);
const internals = (Remotion as unknown as { Internals?: { useTimelinePosition?: () => number } }).Internals;

/** The composition's frame and the stretch of the <Sequence> drawing it, while collecting; null otherwise. */
function useWhere() {
  const { fps, width, height, durationInFrames } = Remotion.useVideoConfig();
  const local = Remotion.useCurrentFrame();
  // A page is of that task or it isn't, so the hook is always called or never.
  const whole = planning() && internals?.useTimelinePosition ? internals.useTimelinePosition() : null;
  return { whole, from: whole === null ? null : whole - local, length: durationInFrames, fps, aspect: width / height };
}

/** A walking `Figure`'s landings, seen from the camera of the frame drawn. */
export function useFigureSteps(o: {
  name?: string;
  id: string;
  walk?: Walk;
  path?: readonly PathKey[];
  /** A turn by frame steps round where it stands (`turnSteps.ts`); a fixed one doesn't. */
  turn?: number | ((frame: number) => number);
  position: Vec3;
  runFrom: number;
  height: number;
  worldFrame: number;
  camera: CameraState;
}) {
  const { whole, from, length, fps, aspect } = useWhere();
  const { name, id, walk, path, turn, position, runFrom, height, worldFrame, camera } = o;
  useEffect(() => {
    if (whole === null) return;
    const start = whole - worldFrame;
    // A figure standing still logs too, with no steps: the task then knows this stretch is seen and moves past it.
    const turning = typeof turn === "function" ? turn : undefined;
    const where = (f: number) => (path?.length ? pathAt(path, f) : position);
    const steps = footfalls({ walk, path, turn: turning, where, fps, height, runFrom }).map((s) => ({ ...s, ...stepView(s.at, camera, aspect), frame: s.frame + start }));
    console.log(STEPS_MARK + JSON.stringify({ name: name ?? id, start, from, length, at: whole, steps }));
  }, [whole, from, length, fps, aspect, name, id, walk, path, turn, position, runFrom, height, worldFrame, camera]);
}

/** A directed scene's cast member: the scene knows where its camera is on every frame, so each step gets its own. */
export function useDirectedSteps(scene: Scene, name: string, worldFrame: number, rest: Record<string, unknown>) {
  const { whole, from, length, fps, aspect } = useWhere();
  const design = rest.design as { height?: number } | undefined;
  const height = (design?.height ?? 1.7) * (typeof rest.scale === "number" ? rest.scale : 1);
  const runFrom = typeof rest.runFrom === "number" ? rest.runFrom : undefined;
  useEffect(() => {
    if (whole === null) return;
    const start = whole - worldFrame;
    const steps = sceneSteps(scene, name, { fps, height, runFrom, aspect });
    console.log(STEPS_MARK + JSON.stringify({ name, start, from, length, at: whole, directed: true, steps: steps.map((s) => ({ ...s, frame: s.frame + start })) }));
  }, [scene, name, whole, from, length, fps, aspect, height, runFrom, worldFrame]);
}
