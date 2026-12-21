import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { characterFindings } from "../../../../src-tauri/resources/video-template/nyxs/lib/audit.mjs";
import { FOOT_SLIP_PX, handFindings, project } from "../../../../src-tauri/resources/video-template/nyxs/lib/auditHands.mjs";

type Finding = { code: string; severity: string; from: number; to: number; what: string };
type Note = Record<string, unknown>;

/** A camera's projection times view, as the kit notes it, from `x` along the street. */
const pv = (x = 0) => {
  const c = new THREE.PerspectiveCamera(40, 9 / 16, 0.1, 100);
  c.position.set(x, 1.6, 5);
  c.lookAt(x, 1.2, 0);
  c.updateMatrixWorld();
  return new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse).elements;
};

/** Ana in the middle of the picture, both feet down where they stand. */
const ana = (f: number, over: Note = {}): Note => ({
  f, s: 0, id: "a.1", n: "Ana", head: [0.4, 0.3, 0.6, 0.5], hands: [], body: [0, 0, 0, 0], foot: [0.5, 0.9], size: 0.6, d: 4,
  at: [0, 0, 0], legs: [0, 0], sit: 0, turn: 0, pv: pv(), ft: [[-0.09, 0, 0, 1], [0.09, 0, 0, 1]], held: [null, null], touch: [null, null], ...over,
});
const run = (n: number, over: (f: number) => Note = () => ({})) => Array.from({ length: n }, (_, f) => ana(f, over(f)));
const found = (notes: Note[]) => handFindings(notes) as Finding[];
const codes = (notes: Note[]) => found(notes).map((x) => `${x.code} ${x.from}-${x.to} ${x.severity}`);

describe("hands in what they hold or touch", () => {
  it("finds nothing in someone who stands holding a mug well", () => {
    expect(found(run(30, () => ({ held: [null, [0.004, 0.001, "the mug"]] })))).toEqual([]);
  });

  it("tells a hand inside what it holds, with who, which hand, what and how deep", () => {
    const notes = run(10, (f) => ({ held: [f >= 3 && f <= 6 ? [0, 0.012, "the phone"] : [0, 0, "the phone"], null] }));
    expect(codes(notes)).toEqual(["hand-inside 3-6 medium"]);
    expect(found(notes)[0].what).toBe("the left hand of Ana goes 1.2 cm into the phone, the thing it holds");
  });

  it("leaves one frame alone, and calls a hand through the thing high", () => {
    expect(found(run(10, (f) => ({ held: [f === 4 ? [0, 0.03, "the phone"] : null, null] })))).toEqual([]);
    expect(codes(run(10, (f) => ({ touch: [null, f >= 2 && f <= 5 ? ["thermostat#0", "thermostat", 0.03] : null] })))).toEqual(["hand-inside 2-5 high"]);
    expect(found(run(10, () => ({ touch: [null, ["thermostat#0", "thermostat", 0.03]] })))[0].what).toBe('the right hand of Ana goes 3.0 cm into "thermostat"');
  });

  it("doesn't count a hand on a thing, only one that goes in more than 5 mm", () => {
    expect(found(run(10, () => ({ touch: [["counter#0", "counter", 0.004], null] })))).toEqual([]);
  });

  it("tells a held thing off the palm, and one that floats away from it", () => {
    expect(codes(run(10, () => ({ held: [null, [0.025, 0, "the phone"]] })))).toEqual(["held-gap 0-9 medium"]);
    const flown = run(12, (f) => ({ held: [null, [f < 6 ? 0.005 : 0.02 * (f - 4), 0, "the shield"]] }));
    expect(codes(flown)).toEqual(["held-gap 6-11 high"]);
    expect(found(flown)[0].what).toBe("the shield is 14.0 cm off the palm of the right hand of Ana: it floats away from the hand");
    // Two frames are not a fault yet.
    expect(found(run(10, (f) => ({ held: [null, [f === 4 || f === 5 ? 0.03 : 0, 0, "the cup"]] })))).toEqual([]);
  });
});

describe("feet that bear weight", () => {
  it("finds nothing in feet that stay, also with the camera going along the street", () => {
    expect(found(run(30))).toEqual([]);
    expect(found(run(30, (f) => ({ pv: pv(f * 0.05) })))).toEqual([]);
  });

  it("tells a foot that slides while it is down, in pixels of a phone's picture", () => {
    const notes = run(12, (f) => ({ ft: [[-0.09 + (f >= 4 ? (f - 3) * 0.01 : 0), 0, 0, 1], [0.09, 0, 0, 1]] }));
    const [slip] = found(notes);
    expect(slip.code).toBe("foot-slip");
    expect([slip.from, slip.to]).toEqual([4, 11]);
    const step = Math.hypot(...[0, 1].map((i) => project(pv(), [-0.08, 0, 0])[i] - project(pv(), [-0.09, 0, 0])[i]));
    expect(step).toBeGreaterThan(FOOT_SLIP_PX);
    expect(slip.what).toBe(`the left foot of Ana slides up to ${step.toFixed(1)} px a frame while it bears weight (limit 2 px at 1080x1920)`);
  });

  it("slides with the camera standing still and the foot going with it: the camera can't hide it", () => {
    const notes = run(12, (f) => ({ pv: pv(f * 0.01), ft: [[f * 0.01 - 0.09, 0, 0, 1], [0.09, 0, 0, 1]] }));
    expect(codes(notes)).toEqual(["foot-slip 1-11 medium"]);
  });

  it("doesn't count a foot in the air, a new shot or a single small pop", () => {
    expect(found(run(12, (f) => ({ ft: [[f * 0.02, 0.05, 0, 0], [0.09, 0, 0, 1]] })))).toEqual([]);
    expect(found(run(12, (f) => ({ s: f < 6 ? 0 : 6, ft: [[f < 6 ? 0 : 1, 0, 0, 1], [0.09, 0, 0, 1]] })))).toEqual([]);
    expect(found(run(12, (f) => ({ ft: [[f >= 6 ? 0.008 : 0, 0, 0, 1], [0.09, 0, 0, 1]] })))).toEqual([]);
    expect(codes(run(12, (f) => ({ ft: [[f >= 6 ? 0.05 : 0, 0, 0, 1], [0.09, 0, 0, 1]] })))).toEqual(["foot-slip 6-6 high"]);
  });

  it("doesn't count a foot out of the picture, but one that slides into it", () => {
    // Ten metres to the left of a picture that shows about two across.
    const away = (dx: number) => ({ ft: [[-10 + dx, 0, 0, 1], [-9.8, 0, 0, 1]] });
    expect(found(run(12, (f) => away(f >= 6 ? 0.2 : 0)))).toEqual([]);
    const into = run(12, (f) => ({ ft: [[f < 6 ? -1.6 : -0.2, 0, 0, 1], [0.09, 0, 0, 1]] }));
    expect(project(pv(), [-1.6, 0, 0])[0]).toBeLessThan(0);
    expect(codes(into)).toEqual(["foot-slip 6-6 high"]);
  });
});

describe("props that slide over what holds them", () => {
  /** A parked car's note: its place along the street (`x`), its wheels' roll since the frame before. */
  const car = (f: number, x: number, roll = 0, camera = 0): Note => ({
    k: "prop", f, s: 0, id: "coupe car#0", n: "coupe car", l: [x, 0, 2], fw: [1, 0], roll, pq: [0, 0, 0, 1], w: [x, 0, 2], pv: pv(camera),
  });

  it("tells a car that goes along the street with its wheels still, also as the camera follows it", () => {
    const notes = Array.from({ length: 10 }, (_, f) => car(f, f * 0.03, 0, f * 0.03));
    expect(codes(notes)).toEqual(["prop-slide 1-9 high"]);
    expect(found(notes)[0].what).toMatch(/^"coupe car" slides over what holds it, up to \d+\.\d px a frame \(3\.0 cm on the last one\), with nobody moving it$/);
  });

  it("leaves a car that drives, its wheels rolling as far as it goes, and a still one", () => {
    expect(found(Array.from({ length: 10 }, (_, f) => car(f, f * 0.03, 0.03)))).toEqual([]);
    expect(found(Array.from({ length: 10 }, (_, f) => car(f, 1)))).toEqual([]);
  });

  it("leaves a thing someone's hand is on: it is carried or pushed", () => {
    const props = Array.from({ length: 10 }, (_, f) => ({ ...car(f, f * 0.03), id: "crate#0", n: "crate" }));
    const pushing = run(10, () => ({ touch: [null, ["crate#0", "crate", 0]] }));
    expect(found([...props, ...pushing])).toEqual([]);
  });

  it("reaches the check through characterFindings, where props are no characters", () => {
    const notes = [...run(10), ...Array.from({ length: 10 }, (_, f) => car(f, f * 0.03))];
    const all = (characterFindings(notes, { shots: [{ from: 0, to: 10 }] }) as Finding[]).map((x) => x.code);
    expect(all).toContain("prop-slide");
    expect(all).not.toContain("appears");
  });
});
