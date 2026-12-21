// The footsteps of a scene, for the sound: every frame a foot lands, where, how far from the camera and to which side
// of the picture. Pure, so a test runs it without a browser; `stepsNote.ts` logs them while nyxs/review.mjs collects a
// composition's steps (its `steps` task), and the app makes one sound per landing.
import type { CameraState } from "./camera";
import type { ActorState } from "./direct";
import type { PathKey, Vec3 } from "./math";
import { footfalls } from "./stride3d";
import { actorTurn } from "./turnSteps";

/** How the steps start in the page's logs: nyxs/review.mjs reads them from there. */
export const STEPS_MARK = "[nyxs-steps]";

export type SceneStep = {
  /** Frame of the world the heel lands on. */
  frame: number;
  foot: "L" | "R";
  /** Metres on the ground, x and z of the world. */
  at: readonly [number, number];
  /** Metres a second. */
  speed: number;
  /** Metres from the camera of that frame. */
  d: number;
  /** -1 the left edge of the picture, 1 the right, beyond them when it is out of sight. */
  side: number;
};

type Directed = { length: number; actor(name: string, frame: number): ActorState | null; lens(frame: number): CameraState; where(name: string, frame: number): Vec3 | null };

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * How a landing at `at` (x, z of the world) is seen from a camera: metres away, and its side of the picture (-1 the
 * left edge, 1 the right, beyond them out of sight). `aspect` is the picture's width over its height.
 */
export function stepView(at: readonly [number, number], cam: Pick<CameraState, "pos" | "look" | "fov">, aspect: number): { d: number; side: number } {
  const dx = at[0] - cam.pos[0];
  const dz = at[1] - cam.pos[2];
  const fx = cam.look[0] - cam.pos[0];
  const fz = cam.look[2] - cam.pos[2];
  const fl = Math.hypot(fx, fz) || 1;
  // Ahead along the lens and across it on the ground: the camera's right is (-fz, fx).
  const ahead = (dx * fx + dz * fz) / fl;
  const across = (dx * -fz + dz * fx) / fl;
  const halfWidth = Math.tan(((cam.fov / 2) * Math.PI) / 180) * aspect;
  return { d: round2(Math.hypot(dx, cam.pos[1], dz)), side: round2(Math.max(-3, Math.min(3, across / Math.max(0.3, ahead) / halfWidth))) };
}

/**
 * Every landing of `name` in the scene: its walks, and its steps round where it turns standing (`turnSteps.ts`). A walk
 * is the path the scene gives it on each frame, and only the frames it has that path count, so two legs never give the
 * same step twice. `aspect` is the picture's width over its height.
 */
export function sceneSteps(scene: Directed, name: string, o: { fps: number; height?: number; runFrom?: number; aspect: number }): SceneStep[] {
  // Its stretches: one per path it walks, and the frames it stands, where it may step round as it turns.
  const spans: { path: readonly PathKey[] | null; a: number; b: number }[] = [];
  for (let f = 0; f < scene.length; f++) {
    const now = scene.actor(name, f);
    if (!now) continue;
    const path = now.path?.length ? now.path : null;
    const last = spans.at(-1);
    if (last && last.path === path && last.b === f - 1) last.b = f;
    else if (!path || !spans.some((s) => s.path === path)) spans.push({ path, a: f, b: f });
  }
  const turn = actorTurn(scene, name);
  const where = (f: number) => scene.where(name, f);
  const out: SceneStep[] = [];
  for (const { path, a, b } of spans) {
    for (const s of footfalls({ ...(path ? { path } : {}), turn, where, fps: o.fps, height: o.height, runFrom: o.runFrom, from: a, to: b })) {
      if (s.frame < a || s.frame > b) continue;
      out.push({ frame: s.frame, foot: s.foot, at: s.at, speed: s.speed, ...stepView(s.at, scene.lens(s.frame), o.aspect) });
    }
  }
  return out.sort((x, y) => x.frame - y.frame);
}
