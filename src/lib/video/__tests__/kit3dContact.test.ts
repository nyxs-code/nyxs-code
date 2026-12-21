import { afterEach, describe, expect, it, vi } from "vitest";

// What the kit measures for the check of hands, feet and props: the grid of distances of a thing, what a hand
// touches, where a walking foot stands, and how a figure's note carries it.
vi.mock("remotion", () => ({
  random: () => 0.5,
  Internals: { useTimelinePosition: () => 0 },
}));

const KIT = "../../../../src-tauri/resources/video-template/nyxs/kit3d";
const THREE = await import("three");
const { addBody, boxDistance, buildField, fieldDistance, fieldOfTriangles, removeBody, touches, PALM_FACE } = await import(/* @vite-ignore */ `${KIT}/contactField.ts`);
const { footSpot, footfalls, pathWalkAt, walkAt } = await import(/* @vite-ignore */ `${KIT}/stride3d.ts`);

type Step = { frame: number; foot: "L" | "R"; at: [number, number]; speed: number };
const { AUDIT_MARK, noteFigure, noteProp } = await import(/* @vite-ignore */ `${KIT}/audit.ts`);

afterEach(() => vi.restoreAllMocks());

/** A cube of `size` metres as flat triangles. */
function cubeTriangles(size: number) {
  const g = new THREE.BoxGeometry(size, size, size).toNonIndexed();
  return new Float32Array(g.attributes.position.array as ArrayLike<number>);
}

describe("a thing's grid of distances", () => {
  it("reads metres to the surface, negative inside, within a cell", () => {
    const field = fieldOfTriangles(cubeTriangles(0.1))!;
    expect(field.cell).toBeLessThan(0.0025);
    expect(fieldDistance(field, new THREE.Vector3(0, 0, 0))).toBeCloseTo(-0.05, 2);
    expect(fieldDistance(field, new THREE.Vector3(0, 0, 0.04))).toBeCloseTo(-0.01, 2);
    expect(fieldDistance(field, new THREE.Vector3(0, 0, 0.065))).toBeCloseTo(0.015, 2);
    // Far outside the grid it is still at least as far as the grid's box.
    expect(fieldDistance(field, new THREE.Vector3(0, 0, 1))).toBeGreaterThan(0.06);
  });

  it("is right to a cell all the way from the middle to the surface", () => {
    const field = fieldOfTriangles(cubeTriangles(0.1))!;
    for (let z = 0; z <= 0.05; z += 0.0037) {
      const d = fieldDistance(field, new THREE.Vector3(0.01, -0.02, z));
      expect(Math.abs(-d - Math.min(0.05 - z, 0.03))).toBeLessThanOrEqual(field.cell * 1.01);
    }
  });

  it("is made in the thing's own space, so a scaled and moved model reads the same in metres", () => {
    const holder = new THREE.Group();
    holder.position.set(2, 1, -3);
    holder.scale.setScalar(0.5);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshBasicMaterial());
    holder.add(mesh);
    holder.updateMatrixWorld(true);
    const field = buildField(holder)!;
    const inv = holder.matrixWorld.clone().invert();
    // The cube is 0.1 m in the world, its middle at (2, 1, -3).
    const at = (x: number, y: number, z: number) => fieldDistance(field, new THREE.Vector3(x, y, z).applyMatrix4(inv));
    expect(at(2, 1, -3)).toBeCloseTo(-0.05, 2);
    expect(at(2, 1, -3 + 0.08)).toBeCloseTo(0.03, 2);
  });

  it("is a box's exact distance for a stage's solid", () => {
    expect(boxDistance([0, 0, 0], [1, 1, 1], new THREE.Vector3(0.5, 0.5, 0.5))).toBeCloseTo(-0.5, 6);
    expect(boxDistance([0, 0, 0], [1, 1, 1], new THREE.Vector3(0.5, 1.2, 0.5))).toBeCloseTo(0.2, 6);
  });
});

describe("what a hand touches", () => {
  const cube = (size: number, at: [number, number, number]) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshBasicMaterial());
    m.position.set(...at);
    m.updateMatrixWorld(true);
    return m;
  };

  it("measures the palm's gap to what it holds and how far any point goes in", () => {
    const held = new THREE.Group();
    held.add(cube(0.08, [0, 0, 0]));
    held.updateMatrixWorld(true);
    // The palm's face 3 cm off the cube's side, a fingertip 1 cm into it.
    const palm = PALM_FACE.map(() => new THREE.Vector3(0.07, 0, 0));
    const tip = new THREE.Vector3(0.03, 0, 0);
    const [hand] = touches({}, new THREE.Group(), [{ points: [...palm, tip], palm: palm.length, held, heldName: "the phone" }]);
    expect(hand.held.name).toBe("the phone");
    expect(hand.held.gap).toBeCloseTo(0.03, 2);
    expect(hand.held.into).toBeCloseTo(0.01, 2);
  });

  it("finds the body of the world a hand goes into, and leaves out what is inside the figure", () => {
    const scene = {};
    const figure = new THREE.Group();
    const wall = cube(0.3, [0, 1, 0]);
    const own = cube(0.3, [0, 1, 0]);
    figure.add(own);
    figure.updateMatrixWorld(true);
    const a = addBody(scene, { name: "thermostat", object: wall, touch: true, rests: false });
    const b = addBody(scene, { name: "thermostat", object: own, touch: true, rests: false });
    expect([a.id, b.id]).toEqual(["thermostat#0", "thermostat#1"]);
    const solid = addBody(scene, { name: "counter", box: { min: [2, 0, 0], max: [3, 1, 1] }, touch: true, rests: false });
    const [inWall, onCounter, away] = touches(scene, figure, [
      { points: [new THREE.Vector3(0, 1, 0.13)], palm: 1, held: null },
      { points: [new THREE.Vector3(2.5, 0.99, 0.5)], palm: 1, held: null },
      { points: [new THREE.Vector3(5, 1, 0)], palm: 1, held: null },
    ]);
    expect(inWall.touch.id).toBe("thermostat#0");
    expect(inWall.touch.into).toBeCloseTo(0.02, 2);
    expect(onCounter.touch).toMatchObject({ id: "counter#0", name: "counter" });
    expect(onCounter.touch.into).toBeCloseTo(0.01, 4);
    expect(away.touch).toBeUndefined();
    removeBody(scene, solid);
    expect(touches(scene, figure, [{ points: [new THREE.Vector3(2.5, 0.99, 0.5)], palm: 1, held: null }])[0].touch).toBeUndefined();
  });

  it("leaves out models too big to hold, a room or a house", () => {
    const scene = {};
    addBody(scene, { name: "house", object: cube(6, [0, 3, 0]), touch: true, rests: false });
    expect(touches(scene, new THREE.Group(), [{ points: [new THREE.Vector3(0, 3, 0)], palm: 1, held: null }])[0].touch).toBeUndefined();
  });
});

describe("where a walking foot stands", () => {
  const unit = 1.7 / 900;

  it("stays put on the ground while the foot rolls from the heel to the ball", () => {
    // The spot the figure notes for the check must not move under a foot that bears weight, or every walk slips.
    const walk = { from: [0, 0, 0] as [number, number, number], to: [0, 0, 4] as [number, number, number], start: 0 };
    for (const i of [0, 1]) {
      let spot: number | null = null;
      for (let f = 0; f < 140; f++) {
        const w = walkAt(walk, f, unit);
        const foot = w.feet[i];
        if (!foot.planted) {
          spot = null;
          continue;
        }
        const z = w.pos[2] + footSpot(foot.z, foot.tilt) * unit;
        if (spot !== null) expect(Math.abs(z - spot)).toBeLessThan(0.001);
        spot = z;
      }
    }
  });

  it("lands each foot in turn, a stride apart, beside the line walked", () => {
    const walk = { from: [1, 0, 0] as [number, number, number], to: [1, 0, 4] as [number, number, number], start: 10 };
    const steps: Step[] = footfalls({ walk, fps: 30 });
    expect(steps.length).toBeGreaterThan(4);
    expect(steps[0].frame).toBeGreaterThanOrEqual(10);
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i].frame).toBeGreaterThan(steps[i - 1].frame);
      expect(steps[i].foot).not.toBe(steps[i - 1].foot);
    }
    for (const s of steps) {
      expect(Math.abs(Math.abs(s.at[0] - 1) - 0.09)).toBeLessThan(0.01);
      expect(s.at[1]).toBeGreaterThan(-0.3);
      expect(s.at[1]).toBeLessThan(4.3);
    }
    // The left and right feet land on their own sides.
    expect(new Set(steps.map((s) => `${s.foot}${Math.sign(s.at[0] - 1)}`)).size).toBe(2);
    expect(footfalls({ fps: 30 })).toEqual([]);
  });

  // Two keys of a path start and stop softly: the pace changes all the way. The step's phase came from the metres
  // walked over the stride of each frame's pace, so it jumped as the pace changed: two left feet in a row, and a
  // last step 3 frames after the one before (short 24, the boss crossing the office, 2026-12-21).
  const braking = [
    { name: "the boss in short 24", path: [{ at: 0, pos: [0, 0, -0.9] }, { at: 118, pos: [0, 0, 2.6] }] },
    { name: "a hurry to 2.7 m/s and a stop", path: [{ at: 10, pos: [0, 0, 0] }, { at: 100, pos: [0, 0, 4] }] },
  ];

  it.each(braking)("lands the feet in turn while speeding up and braking: $name", ({ path }) => {
    const steps: Step[] = footfalls({ path, fps: 30 });
    expect(steps.length).toBeGreaterThan(6);
    for (let i = 1; i < steps.length; i++) expect(steps[i].foot, `step ${i} at ${steps[i].frame}`).not.toBe(steps[i - 1].foot);
    // Slowing down, steps come further apart, never closer: the last one lands no sooner than the one before it did.
    const gaps = steps.slice(1).map((x, i) => x.frame - steps[i].frame);
    const slowest = gaps.indexOf(Math.min(...gaps));
    for (let i = slowest + 1; i < gaps.length; i++) expect(gaps[i]).toBeGreaterThanOrEqual(gaps[i - 1] - 1);
  });

  it.each(braking)("keeps a foot on the ground still while the pace changes: $name", ({ path }) => {
    for (const i of [0, 1]) {
      let spot: number | null = null;
      for (let f = path[0].at - 2; f <= path[1].at + 4; f++) {
        const w = pathWalkAt(path, f, 30, unit);
        const foot = w.feet[i];
        if (!foot.planted) {
          spot = null;
          continue;
        }
        const z = w.pos[2] + footSpot(foot.z, foot.tilt) * unit;
        // Under 2 mm a frame: under a pixel for a whole person in a short.
        if (spot !== null) expect(Math.abs(z - spot), `foot ${i} at ${f}`).toBeLessThan(0.002);
        spot = z;
      }
    }
  });
});

describe("the notes of a check", () => {
  const camera = () => {
    const c = new THREE.PerspectiveCamera(40, 9 / 16, 0.1, 100);
    c.position.set(0, 1.6, 5);
    c.lookAt(0, 1.2, 0);
    c.updateMatrixWorld();
    return c;
  };
  const read = (log: { mock: { calls: unknown[][] } }) =>
    log.mock.calls.map((c) => String(c[0])).map((t) => JSON.parse(t.slice(t.indexOf(AUDIT_MARK) + AUDIT_MARK.length)));

  it("carry a figure's feet, hands and camera in metres", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const head = [-0.1, 0.1].flatMap((x) => [1.5, 1.75].map((y) => new THREE.Vector3(x, y, 0)));
    noteFigure({
      at: 3, frame: 3, id: "a.1", name: "Ana", camera: camera(), head, hands: [], foot: new THREE.Vector3(), distance: 5, legs: [0, 0], sit: 0, turn: 0,
      grips: [{ held: { name: "the mug", gap: 0.0123, into: 0.004 } }, { touch: { id: "thermostat#0", name: "thermostat", into: 0.03 } }],
      feet: [{ at: new THREE.Vector3(-0.09, 0, 0.1), planted: true }, { at: new THREE.Vector3(0.09, 0.05, 0.3), planted: false }],
    });
    const [note] = read(log);
    expect(note.pv).toHaveLength(16);
    expect(note.ft).toEqual([[-0.09, 0, 0.1, 1], [0.09, 0.05, 0.3, 0]]);
    expect(note.held).toEqual([[0.0123, 0.004, "the mug"], null]);
    expect(note.touch).toEqual([null, ["thermostat#0", "thermostat", 0.03]]);
  });

  it("carry a prop only on the frames it isn't where the page first saw it", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const parent = new THREE.Group();
    const car = new THREE.Group();
    parent.add(car);
    const body = { id: "coupe car#0", name: "coupe car", object: car, touch: false, rests: true };
    noteProp(body, 0, 0, camera());
    noteProp(body, 1, 1, camera());
    car.position.x = 0.05;
    noteProp(body, 2, 2, camera());
    const notes = read(log);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ k: "prop", f: 2, s: 0, id: "coupe car#0", n: "coupe car", l: [0.05, 0, 0], roll: 0 });
    expect(notes[0].pv).toHaveLength(16);
  });
});
