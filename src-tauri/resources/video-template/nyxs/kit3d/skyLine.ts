import * as THREE from "three";

// Where the sky is in the picture of a frame, for the check's light rules (lib/auditPicture.mjs): a cloud is
// not a surface that glows like a lamp. Measured against the boxes of what the scene draws, not the pixels.

/** On a group, marks what is drawn in it as part of the sky (clouds, an overcast ceiling): it doesn't hide the sky. */
export const SKY_PART = Object.freeze({ sky: true });

/** The painted sky is a dome 600 m round the camera: nothing that far is a solid. */
const FAR = 400;
export const SKY_COLUMNS = 24;
export const SKY_ROWS = 32;

/** What one measure keeps between frames, so a frame makes no new objects but the boxes the scene grew by. */
export type SkyWork = { boxes: THREE.Box3[]; used: number; ray: THREE.Raycaster; ndc: THREE.Vector2; hit: THREE.Vector3; frustum: THREE.Frustum; view: THREE.Matrix4 };

export const skyWork = (): SkyWork => ({ boxes: [], used: 0, ray: new THREE.Raycaster(), ndc: new THREE.Vector2(), hit: new THREE.Vector3(), frustum: new THREE.Frustum(), view: new THREE.Matrix4() });

type Bounded = THREE.Object3D & { isMesh?: boolean; isSkinnedMesh?: boolean; geometry?: THREE.BufferGeometry; boundingBox?: THREE.Box3 | null; computeBoundingBox?: () => void };

/** The box of a mesh in its own space: an instanced or batched one's holds all its copies. */
function ownBox(o: Bounded) {
  if (o.computeBoundingBox && "boundingBox" in o) {
    if (!o.boundingBox) o.computeBoundingBox();
    return o.boundingBox ?? null;
  }
  const g = o.geometry;
  if (!g) return null;
  if (!g.boundingBox) g.computeBoundingBox();
  return g.boundingBox;
}

/**
 * The boxes in the world of the visible meshes in front of the camera, sky parts left out. A character's
 * skinned body is left out too: its box doesn't follow its bones, and the check knows its head and feet.
 */
function solids(scene: THREE.Object3D, camera: THREE.Camera, work: SkyWork) {
  work.frustum.setFromProjectionMatrix(work.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  work.used = 0;
  const walk = (o: Bounded) => {
    if (!o.visible || o.userData?.sky) return;
    if (o.isMesh && !o.isSkinnedMesh) {
      const own = ownBox(o);
      if (own && !own.isEmpty()) {
        const box = (work.boxes[work.used] ??= new THREE.Box3());
        box.copy(own).applyMatrix4(o.matrixWorld);
        if (work.frustum.intersectsBox(box)) work.used++;
      }
    }
    for (const c of o.children) walk(c as Bounded);
  };
  walk(scene as Bounded);
}

/**
 * For each of `SKY_COLUMNS` columns of the picture, the share of its height from the top that is sky: down
 * to the first of `SKY_ROWS` rays that meets a solid's box nearer than the dome. A box is bigger than what
 * it holds, so the sky is never overstated: between a tree's branches it counts as the tree.
 */
export function skyLine(scene: THREE.Object3D, camera: THREE.Camera, work: SkyWork = skyWork()): number[] {
  scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  solids(scene, camera, work);
  const top: number[] = [];
  const { ray, ndc, hit, boxes, used } = work;
  for (let c = 0; c < SKY_COLUMNS; c++) {
    let row = 0;
    for (; row < SKY_ROWS; row++) {
      ndc.set(((c + 0.5) / SKY_COLUMNS) * 2 - 1, 1 - ((row + 0.5) / SKY_ROWS) * 2);
      ray.setFromCamera(ndc, camera);
      let solid = false;
      for (let i = 0; i < used && !solid; i++) solid = ray.ray.intersectBox(boxes[i], hit) !== null && hit.distanceTo(ray.ray.origin) < FAR;
      if (solid) break;
    }
    top.push(row / SKY_ROWS);
  }
  return top;
}
