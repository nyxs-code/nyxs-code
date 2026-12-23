import * as Remotion from "remotion";
import * as THREE from "three";
import type { Body, HandTouch } from "./contactField";

// What a person looks like on screen, frame by frame, for the check of `nyxs/review.mjs`: where its
// head and hands are in the picture, whether it moves without walking. `lib/audit.mjs` reads it.

/** review.mjs finds the notes among the page's logs by this. */
export const AUDIT_MARK = "[nyxs-audit]";
/** How a scene plan's issues start in the page's logs: nyxs/review.mjs reads them from there. */
export const PLAN_MARK = "[nyxs-plan]";

/** Set by nyxs/review.mjs for a check. */
export const auditing = () => Boolean((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.NYXS_AUDIT);

const internals = (Remotion as unknown as { Internals?: { useTimelinePosition?: () => number } }).Internals;

/**
 * The frame of the whole composition. Null outside a check, so that nothing else depends on Remotion's
 * internals, and in an adopted project whose Remotion can't tell. A page is of a check or it isn't, so
 * the hook is always called or never.
 */
export const useCompositionFrame = (): number | null => (auditing() && internals?.useTimelinePosition ? internals.useTimelinePosition() : null);

/**
 * The frames a figure goes by. It is drawn at its world's frame, that of the `<Sequence>` it is in, as the
 * camera is: a scene that starts later in the video plays from its own 0, in a check as in a render. In a
 * check it is also noted at the composition's frame (`at`), which is where the notes say it is; null outside one.
 */
export function useFigureFrames(worldFrame: number): { frame: number; at: number | null } {
  return { frame: worldFrame, at: useCompositionFrame() };
}

function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

const round = (v: number) => Math.round(v * 1000) / 1000;

export type NotedFigure = {
  /** Of the composition. */
  at: number;
  /** Of the world it is in. */
  frame: number;
  name?: string;
  /** Same design and seed, same character. */
  id: string;
  camera: THREE.Camera;
  /** The corners of the box round the head, in the world. */
  head: readonly THREE.Vector3[];
  /** Each palm in the world, a point a hand's width beside it, and how far it is from the neck in body units. */
  hands: readonly { at: THREE.Vector3; side: THREE.Vector3; fromNeck: readonly [number, number] }[];
  /** On the floor, between the feet. */
  foot: THREE.Vector3;
  /** Metres from the camera to the head. */
  distance: number;
  /** Each foot's place along the stride, changing only while it steps. */
  legs: readonly [number, number];
  sit: number;
  /** Metres its lowest joint is under the floor, 0 when none is (buried.ts). */
  buried: number;
  /** Degrees it is turned from the camera: 0 faces it, 180 shows its back. */
  turn: number;
  /** What each hand (left, right) holds and touches (`contactField.ts`'s `touches`). */
  grips?: readonly HandTouch[];
  /** Where each foot stands in the world, and whether it bears weight there. */
  feet?: readonly { at: THREE.Vector3; planted: boolean }[];
};

const mm = (v: number) => Math.round(v * 10000) / 10000;

/** The camera's projection times its view, to put any point of the world in the picture of that frame. */
function projectionOf(camera: THREE.Camera) {
  return new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements.map((v) => Math.round(v * 1e6) / 1e6);
}

/** Notes one figure of one frame. Positions are shares of the picture, from its top left. */
export function noteFigure(o: NotedFigure) {
  o.camera.updateMatrixWorld();
  const view = new THREE.Vector3();
  const middle = o.head.reduce((m, p) => m.add(p), new THREE.Vector3()).divideScalar(o.head.length);
  // Behind the camera everything projects back to front.
  if (view.copy(middle).applyMatrix4(o.camera.matrixWorldInverse).z >= 0) return;
  const on = (p: THREE.Vector3): [number, number] => {
    view.copy(p).project(o.camera);
    return [round((view.x + 1) / 2), round((1 - view.y) / 2)];
  };
  const corners = o.head.map(on);
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const foot = on(o.foot);
  console.log(
    AUDIT_MARK +
      JSON.stringify({
        f: o.at,
        s: o.at - o.frame,
        id: o.id,
        n: o.name,
        head: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
        // A 3D hand is always drawn whole: it counts as fully shown.
        hands: o.hands.map((h) => {
          const at = on(h.at);
          return [at[0], at[1], round(Math.abs(on(h.side)[0] - at[0])), 1];
        }),
        body: o.hands.flatMap((h) => h.fromNeck.map(Math.round)),
        foot,
        size: round(foot[1] - Math.min(...ys)),
        d: round(o.distance),
        at: o.foot.toArray().map(round),
        legs: o.legs.map(round),
        sit: round(o.sit),
        ...(o.buried ? { low: round(o.buried) } : {}),
        turn: round(o.turn),
        back: Math.abs(o.turn) > 120 || undefined,
        // For lib/auditHands.mjs: metres of the world, and the camera to see them with.
        ...(o.feet?.length || o.grips?.some((g) => g.held || g.touch)
          ? {
              pv: projectionOf(o.camera),
              ft: o.feet?.map((f) => [...f.at.toArray().map(mm), f.planted ? 1 : 0]),
              held: o.grips?.map((g) => (g.held ? [mm(g.held.gap), mm(g.held.into), g.held.name] : null)),
              touch: o.grips?.map((g) => (g.touch ? [g.touch.id, g.touch.name, mm(g.touch.into)] : null)),
            }
          : {}),
      }),
  );
}

/** A figure's id in the notes: its design and its seed. */
export const noteId = (design: unknown, seed: number) => `${hash(JSON.stringify(design ?? {}))}.${seed}`;

/**
 * Notes a body that stands on something (a model, a car) on a frame it is not where this page first saw it, or its
 * wheels roll: `lib/auditHands.mjs` finds the ones that slide over what holds them. Still ones are never noted, so a
 * street of fifty still models adds nothing to the check. `l` is its place in its parent's space in metres, `fw` its
 * forward there, `pq` its parent's turn in the world, `w` its place in the world.
 */
export function noteProp(b: Body, at: number, frame: number, camera: THREE.Camera) {
  const o = b.object;
  if (!o) return;
  const roll = b.roll?.() ?? 0;
  o.updateMatrix();
  if (!b.seen) b.seen = o.matrix.clone();
  if (!roll && b.seen.equals(o.matrix)) return;
  o.updateWorldMatrix(true, false);
  const parentScale = o.parent ? o.parent.matrixWorld.getMaxScaleOnAxis() : 1;
  const parentTurn = o.parent ? new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(o.parent.matrixWorld)) : new THREE.Quaternion();
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(o.quaternion);
  console.log(
    AUDIT_MARK +
      JSON.stringify({
        k: "prop",
        f: at,
        s: at - frame,
        id: b.id,
        n: b.name,
        l: o.position.toArray().map((v) => mm(v * parentScale)),
        fw: [round(forward.x), round(forward.z)],
        roll: mm(roll),
        pq: parentTurn.toArray().map(round),
        w: new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).toArray().map(mm),
        pv: projectionOf(camera),
      }),
  );
}
