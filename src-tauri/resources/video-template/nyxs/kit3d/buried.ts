import { useFrame } from "@react-three/fiber";
import { useRef } from "react";
import * as Remotion from "remotion";
import * as THREE from "three";
import { auditing, PLAN_MARK } from "./audit";

// Someone lowered by hand to sit on the ground, with legs that bend as on a chair, had them under the paving
// (bakery-line, 2026-12-22) and nothing said so until the picture was looked at large. Now the sheets the agent
// looks at first say it with the plan's issues, and `check` with its findings.

/** Metres a knee, an ankle or the hips may be under the floor: a sole pressed into grass isn't a fault. */
export const BURIED = 0.05;
/** From this much a limb is plainly missing: high. */
export const BURIED_HIGH = 0.12;

/** How far under the floor (y 0) the lowest joint is, in metres; 0 above it, or with the whole body hidden below. */
export function buriedBy(joints: readonly THREE.Vector3[], neck: THREE.Vector3): number {
  if (neck.y < 0) return 0;
  const low = Math.min(...joints.map((v) => v.y));
  return low < -BURIED ? -low : 0;
}

const planning = () => Boolean((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.NYXS_PLAN);
const internals = (Remotion as unknown as { Internals?: { useTimelinePosition?: () => number } }).Internals;

/** Logs, in the frames drawn for the agent to look at, that a figure has a limb under the floor. */
export function useBuriedNote(name: string | undefined, root: { current: THREE.Object3D | null }, joints: readonly THREE.Vector3[], neckY: number) {
  // A page is drawn for that or it isn't, so the hook is always called or never. A check has its own notes.
  const at = planning() && !auditing() && internals?.useTimelinePosition ? internals.useTimelinePosition() : null;
  const said = useRef<number | null>(null);
  useFrame(() => {
    if (at === null || said.current === at || !root.current) return;
    root.current.updateWorldMatrix(true, false);
    const m = root.current.matrixWorld;
    const by = buriedBy(joints.map((v) => v.clone().applyMatrix4(m)), new THREE.Vector3(0, neckY, 0).applyMatrix4(m));
    if (!by) return;
    said.current = at;
    const what = `${name ?? "a character"} has a leg ${Math.round(by * 100)} cm under the floor (y 0). To sit on the ground, pose \`sit: 1\` with \`seat={0}\` and leave its position's y at 0; if the ground there is lower, it's meant`;
    console.log(PLAN_MARK + JSON.stringify([{ code: "buried", severity: by >= BURIED_HIGH ? "high" : "medium", from: at, to: at, what }]));
  });
}
