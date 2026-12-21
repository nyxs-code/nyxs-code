import * as THREE from "three";

// What hands, feet and props touch, measured for the check of `nyxs/review.mjs` (`lib/auditHands.mjs` reads the
// notes). Pure: three.js only, so the tests load it with no browser.
//
// A thing's shape is a grid of signed distances in its own space, made once the first time a hand comes near it:
// metres to its surface, negative inside. Then a hand's point costs one matrix product and one array read.
//
// Costs, written down so a change keeps them: a grid has at most 48 cells along the thing's longest side (cells of
// 2 mm at least), so at most ~170,000 cells in all; building one takes 2 to 30 ms (a 20,000-triangle model, once per
// world); a figure's two hands are 22 points, tested against every body's box (100 bodies: about 20 µs a frame) and
// against a grid only inside its box. Nothing is made per frame but the few vectors of the notes.

const CELLS = 48;
const MIN_CELL = 0.002;
/** Empty cells round the shape, so the outside is one piece and a point near it still reads a distance. */
const MARGIN = 3;
/** Models with more triangles than this get no grid: their hands are not measured against them. */
const MAX_TRIANGLES = 250_000;

/**
 * Signed distances in a thing's own space, scaled to metres (`scale` metres a unit of that space): `min` is the
 * grid's corner, `lo`..`hi` the thing's box.
 */
export type Field = { min: THREE.Vector3; lo: THREE.Vector3; hi: THREE.Vector3; cell: number; nx: number; ny: number; nz: number; d: Float32Array; scale: number };

/** Metres from a point of the thing's own space (in its units) to its surface: negative inside, a cell's accuracy. */
export function fieldDistance(f: Field, local: THREE.Vector3): number {
  const px = local.x * f.scale;
  const py = local.y * f.scale;
  const pz = local.z * f.scale;
  const i = Math.floor((px - f.min.x) / f.cell);
  const j = Math.floor((py - f.min.y) / f.cell);
  const k = Math.floor((pz - f.min.z) / f.cell);
  if (i < 0 || j < 0 || k < 0 || i >= f.nx || j >= f.ny || k >= f.nz) {
    // Outside the grid: as far as the thing's box, which is never further than the thing.
    return Math.hypot(Math.max(f.lo.x - px, px - f.hi.x, 0), Math.max(f.lo.y - py, py - f.hi.y, 0), Math.max(f.lo.z - pz, pz - f.hi.z, 0));
  }
  return f.d[i + f.nx * (j + f.ny * k)];
}

/** Every triangle of the meshes under `root`, in root's space times `scale`, as flat xyz triples. */
function trianglesOf(root: THREE.Object3D, scale: number): Float32Array | null {
  root.updateWorldMatrix(true, true);
  const inv = root.matrixWorld.clone().invert();
  const parts: { g: THREE.BufferGeometry; m: THREE.Matrix4 }[] = [];
  let count = 0;
  root.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
    const g = mesh.geometry;
    const n = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
    count += n;
    parts.push({ g, m: inv.clone().multiply(mesh.matrixWorld).premultiply(new THREE.Matrix4().makeScale(scale, scale, scale)) });
  });
  if (!count || count > MAX_TRIANGLES) return null;
  const out = new Float32Array(count * 9);
  const v = new THREE.Vector3();
  let w = 0;
  for (const { g, m } of parts) {
    const pos = g.attributes.position;
    const index = g.index;
    const n = index ? index.count : pos.count;
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(m);
      out[w++] = v.x;
      out[w++] = v.y;
      out[w++] = v.z;
    }
  }
  return out.subarray(0, w - (w % 9));
}

/**
 * The signed distance grid of the meshes under `root`, in root's space. Inside is what the outside can't reach
 * through empty cells, so a cup's hollow is outside and a closed box is solid; an open sheet has no inside.
 */
export function buildField(root: THREE.Object3D): Field | null {
  root.updateWorldMatrix(true, false);
  const scale = root.matrixWorld.getMaxScaleOnAxis();
  const tri = trianglesOf(root, scale);
  if (!tri || !tri.length) return null;
  return fieldOfTriangles(tri, scale);
}

/** The grid of triangles already in metres (xyz triples); `scale` is kept to read points of the thing's own units. */
export function fieldOfTriangles(tri: Float32Array, scale = 1): Field | null {
  const lo = new THREE.Vector3(Infinity, Infinity, Infinity);
  const hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  for (let i = 0; i < tri.length; i += 3) {
    lo.set(Math.min(lo.x, tri[i]), Math.min(lo.y, tri[i + 1]), Math.min(lo.z, tri[i + 2]));
    hi.set(Math.max(hi.x, tri[i]), Math.max(hi.y, tri[i + 1]), Math.max(hi.z, tri[i + 2]));
  }
  const size = hi.clone().sub(lo);
  const longest = Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(longest) || longest <= 0) return null;
  const cell = Math.max(longest / CELLS, MIN_CELL);
  const nx = Math.ceil(size.x / cell) + 1 + 2 * MARGIN;
  const ny = Math.ceil(size.y / cell) + 1 + 2 * MARGIN;
  const nz = Math.ceil(size.z / cell) + 1 + 2 * MARGIN;
  const min = lo.clone().subScalar(MARGIN * cell);
  const total = nx * ny * nz;
  // 0 empty, 1 surface, 2 outside.
  const kind = new Uint8Array(total);
  const at = (x: number, y: number, z: number) => {
    const i = Math.floor((x - min.x) / cell);
    const j = Math.floor((y - min.y) / cell);
    const k = Math.floor((z - min.z) / cell);
    if (i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz) kind[i + nx * (j + ny * k)] = 1;
  };
  // Each triangle sampled at half a cell, so no cell it crosses is missed.
  for (let t = 0; t < tri.length; t += 9) {
    const ax = tri[t], ay = tri[t + 1], az = tri[t + 2];
    const ux = tri[t + 3] - ax, uy = tri[t + 4] - ay, uz = tri[t + 5] - az;
    const vx = tri[t + 6] - ax, vy = tri[t + 7] - ay, vz = tri[t + 8] - az;
    const edge = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(ux - vx, uy - vy, uz - vz));
    const steps = Math.min(400, Math.max(1, Math.ceil(edge / (cell * 0.5))));
    for (let a = 0; a <= steps; a++) {
      for (let b = 0; a + b <= steps; b++) {
        const s = a / steps;
        const r = b / steps;
        at(ax + ux * s + vx * r, ay + uy * s + vy * r, az + uz * s + vz * r);
      }
    }
  }
  // The outside: every empty cell reached from a corner, which the margin keeps empty.
  const stack = new Int32Array(total);
  let top = 0;
  kind[0] = 2;
  stack[top++] = 0;
  const plane = nx * ny;
  while (top) {
    const c = stack[--top];
    const i = c % nx;
    const j = Math.floor(c / nx) % ny;
    const k = Math.floor(c / plane);
    const push = (n: number) => {
      if (kind[n] === 0) {
        kind[n] = 2;
        stack[top++] = n;
      }
    };
    if (i > 0) push(c - 1);
    if (i < nx - 1) push(c + 1);
    if (j > 0) push(c - nx);
    if (j < ny - 1) push(c + nx);
    if (k > 0) push(c - plane);
    if (k < nz - 1) push(c + plane);
  }
  // Distance in cells to the nearest surface cell: two chamfer passes over the 26 neighbours.
  const d = new Float32Array(total);
  for (let c = 0; c < total; c++) d[c] = kind[c] === 1 ? 0 : 1e9;
  const R2 = Math.SQRT2;
  const R3 = Math.sqrt(3);
  const offsets: [number, number, number, number][] = [];
  for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    const n = Math.abs(di) + Math.abs(dj) + Math.abs(dk);
    if (n) offsets.push([di, dj, dk, n === 1 ? 1 : n === 2 ? R2 : R3]);
  }
  const before = offsets.filter(([di, dj, dk]) => dk < 0 || (dk === 0 && (dj < 0 || (dj === 0 && di < 0))));
  const after = offsets.filter((o) => !before.includes(o));
  const pass = (list: typeof offsets, forward: boolean) => {
    for (let s = 0; s < total; s++) {
      const c = forward ? s : total - 1 - s;
      if (d[c] === 0) continue;
      const i = c % nx;
      const j = Math.floor(c / nx) % ny;
      const k = Math.floor(c / plane);
      let best = d[c];
      for (const [di, dj, dk, w] of list) {
        const a = i + di, b = j + dj, e = k + dk;
        if (a < 0 || b < 0 || e < 0 || a >= nx || b >= ny || e >= nz) continue;
        const v = d[a + nx * (b + ny * e)] + w;
        if (v < best) best = v;
      }
      d[c] = best;
    }
  };
  pass(before, true);
  pass(after, false);
  // A surface cell's middle is within half a cell of the surface: each distance is cut by half a cell, so what is
  // reported is about what is there, to a cell.
  for (let c = 0; c < total; c++) {
    const metres = Math.max(0, d[c] - 0.5) * cell;
    d[c] = kind[c] === 0 ? -metres : metres;
  }
  return { min, lo, hi, cell, nx, ny, nz, d, scale };
}

/** Metres from `p` to a box's surface, negative inside. */
export function boxDistance(min: readonly number[], max: readonly number[], p: THREE.Vector3): number {
  const q = [0, 1, 2].map((i) => Math.abs(p.getComponent(i) - (min[i] + max[i]) / 2) - (max[i] - min[i]) / 2);
  const outside = Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0));
  return outside + Math.min(Math.max(q[0], q[1], q[2]), 0);
}

// ---------------------------------------------------------------- bodies of a world

/**
 * Something hands may touch or a prop that rests on something: a model, a car, a solid of the stage, or what a
 * scene wraps in `<Touchable>`. Its id is its name and the order it came into its world, the same in every tab of a
 * check because a world mounts its pieces in the same order.
 */
export type Body = {
  id: string;
  name: string;
  /** Its meshes; its origin is where it stands (a model's and a car's are on the ground, in their middle). */
  object?: THREE.Object3D;
  /** A box of the world instead (a stage's solid): it never moves. */
  box?: { min: readonly number[]; max: readonly number[] };
  /** Hands are measured against it: not too big to hold or press (a room or a house is left out). */
  touch: boolean;
  /** It stands on something and should stay there unless it rolls (`roll`) or someone takes it. */
  rests: boolean;
  /** Metres its wheels rolled forward (its +z) since the frame before: a car driving doesn't slide. */
  roll?: () => number;
  /** Kept between frames: its box in its own space and its grid, made when first needed. */
  local?: THREE.Box3 | null;
  field?: Field | null;
  /** How it was in the first frame this page saw it: still bodies are noted once a page. */
  seen?: THREE.Matrix4;
};

/** Bigger than this along any side, nobody holds or presses it as a thing: a room, a house, a bus. */
export const TOUCH_MAX = 2.5;

const WORLDS = new WeakMap<object, { bodies: Set<Body>; named: Map<string, number> }>();

const worldOf = (scene: object) => {
  let w = WORLDS.get(scene);
  if (!w) WORLDS.set(scene, (w = { bodies: new Set(), named: new Map() }));
  return w;
};

/** Adds a body to a world (its three.js scene); returns how to take it away. */
export function addBody(scene: object, body: Omit<Body, "id">): Body {
  const w = worldOf(scene);
  const n = w.named.get(body.name) ?? 0;
  w.named.set(body.name, n + 1);
  const made: Body = { ...body, id: `${body.name}#${n}` };
  w.bodies.add(made);
  return made;
}

export function removeBody(scene: object, body: Body) {
  WORLDS.get(scene)?.bodies.delete(body);
}

export const bodiesOf = (scene: object): readonly Body[] => [...(WORLDS.get(scene)?.bodies ?? [])];

/** Whether `o` is `root` or inside it. */
export function within(o: THREE.Object3D, root: THREE.Object3D) {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === root) return true;
  return false;
}

/** A body's box in its own space, from its meshes' boxes, once. */
function localBox(b: Body): THREE.Box3 | null {
  if (b.local !== undefined) return b.local;
  const o = b.object!;
  o.updateWorldMatrix(true, true);
  const inv = o.matrixWorld.clone().invert();
  const box = new THREE.Box3();
  o.traverseVisible((x) => {
    const mesh = x as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    box.union(mesh.geometry.boundingBox!.clone().applyMatrix4(inv.clone().multiply(mesh.matrixWorld)));
  });
  // A model still loading has nothing yet: try again on a later frame.
  if (box.isEmpty()) return null;
  b.local = box;
  return box;
}

const P = new THREE.Vector3();
const INV = new THREE.Matrix4();

/** Signed metres from world points to a body, the nearest of them, or null when it can't be told. */
export function bodyDistance(b: Body, points: readonly THREE.Vector3[], near = 0.03): number | null {
  if (b.box) return Math.min(...points.map((p) => boxDistance(b.box!.min, b.box!.max, p)));
  const o = b.object;
  if (!o) return null;
  const box = localBox(b);
  if (!box) return null;
  o.updateWorldMatrix(true, false);
  INV.copy(o.matrixWorld).invert();
  const scale = o.matrixWorld.getMaxScaleOnAxis();
  const grown = box.clone().expandByScalar(near / (scale || 1));
  let any = false;
  for (const p of points) if (grown.containsPoint(P.copy(p).applyMatrix4(INV))) any = true;
  if (!any) return null;
  if (b.field === undefined) b.field = buildField(o);
  if (!b.field) return null;
  let best = Infinity;
  for (const p of points) best = Math.min(best, fieldDistance(b.field, P.copy(p).applyMatrix4(INV)));
  return best;
}

/** A body's largest side in metres. */
export function bodySize(b: Body): number {
  if (b.box) return Math.max(...[0, 1, 2].map((i) => b.box!.max[i] - b.box!.min[i]));
  const box = b.object ? localBox(b) : null;
  if (!box || !b.object) return 0;
  const s = box.getSize(new THREE.Vector3()).multiplyScalar(b.object.matrixWorld.getMaxScaleOnAxis());
  return Math.max(s.x, s.y, s.z);
}

// ---------------------------------------------------------------- a figure's hands

/**
 * Points of a hand in its own space (design units, the palm's middle at 0,2,0, the palm facing -z, the fingers
 * along -y): the palm's face first, then its back. The fingertips are added from the drawn digits.
 */
export const PALM_FACE: readonly (readonly [number, number, number])[] = [[0, 2, -9], [-10, -8, -7.5], [10, -8, -7.5], [-10, 10, -7.5], [10, 10, -7.5]];
export const PALM_BACK: readonly [number, number, number] = [0, 2, 9];

/** A hand's points in the world: `palm` of them are the palm's face; `held` is what it holds, if a 3D thing. */
export type HandPoints = { points: THREE.Vector3[]; palm: number; held: THREE.Object3D | null; heldName?: string };

/** What a hand touches: metres it is from what it holds and into it, and the deepest body of the world it goes into. */
export type HandTouch = {
  held?: { name: string; gap: number; into: number };
  touch?: { id: string; name: string; into: number };
};

const HELD = new WeakMap<THREE.Object3D, { key: string; field: Field | null }>();

/** The key of what is under a held group: its meshes, so a new object in the same hand gets a new grid. */
function meshKey(o: THREE.Object3D) {
  const ids: string[] = [];
  o.traverseVisible((x) => {
    if ((x as THREE.Mesh).isMesh) ids.push((x as THREE.Mesh).geometry.uuid);
  });
  return ids.join(",");
}

function heldField(o: THREE.Object3D): Field | null {
  const key = meshKey(o);
  const known = HELD.get(o);
  if (known && known.key === key) return known.field;
  const field = key ? buildField(o) : null;
  HELD.set(o, { key, field });
  return field;
}

/**
 * What each hand of a figure touches this frame: its held thing (by its grid, in the held group's space) and the
 * bodies of its world, all but those inside the figure. A body counts when a point is within 1 cm of it.
 */
export function touches(scene: object, figure: THREE.Object3D, hands: readonly HandPoints[]): HandTouch[] {
  const bodies = bodiesOf(scene).filter((b) => b.touch && (!b.object || !within(b.object, figure)));
  return hands.map((h) => {
    const out: HandTouch = {};
    if (h.held) {
      const field = heldField(h.held);
      if (field) {
        h.held.updateWorldMatrix(true, false);
        INV.copy(h.held.matrixWorld).invert();
        const d = h.points.map((p) => fieldDistance(field, P.copy(p).applyMatrix4(INV)));
        out.held = { name: h.heldName ?? "what it holds", gap: Math.min(...d.slice(0, h.palm)), into: Math.max(0, -Math.min(...d)) };
      }
    }
    for (const b of bodies) {
      // A solid of the stage is a box, cheap at any size; a big model would be a room or a house.
      if (!b.box && bodySize(b) > TOUCH_MAX) continue;
      const d = bodyDistance(b, h.points);
      if (d === null || d > 0.01) continue;
      if (!out.touch || -d > out.touch.into) out.touch = { id: b.id, name: b.name, into: Math.max(0, -d) };
    }
    return out;
  });
}
