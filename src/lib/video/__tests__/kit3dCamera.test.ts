import { describe, expect, it, vi } from "vitest";

// Remotion is only installed in the runtime. The kit takes a seeded number from it, nothing else.
vi.mock("remotion", () => ({
  random: (seed: string) => {
    let h = 2166136261;
    for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  },
}));

// Loaded by path at run time: the kit is typed with the runtime's packages, not the app's.
const kit = (file: string) => import(/* @vite-ignore */ `../../../../src-tauri/resources/video-template/nyxs/kit3d/${file}.ts`);
const { direct, SMOOTH_MISS } = await kit("direct");
const { project, stage, SAFE_TALL } = await kit("place");
const { STEADY, isolated, stretches } = await kit("steady");
const { cameraAt, sampleTrack, smoothTrack, trackAt } = await kit("camera");

type V3 = readonly [number, number, number];
type AnyScene = ReturnType<typeof direct>;
type Issue = { code: string; severity: string; from: number; to: number; what: string };
const ASPECT = 9 / 16;

const ROOM = stage({
  marks: { desk: [-1, 0.8], behind: [-2.3, -0.8], lift: [1.4, -1.6], far: [2.6, 0.6], door: { pos: [3.2, 2.4], out: true } },
  things: { dial: { pos: [1.4, 2.9, -2.4], size: [1.1, 0.6] }, book: { pos: [-2.2, 1.12, 0.3], size: [0.34, 0.24] } },
  solids: { counter: [[-3, 0, -0.3], [-1.6, 1.05, 0.5]], wall: [[-4, 0, -2.9], [4, 4, -2.5]] },
  room: { x: [-4, 4], z: [-2.5, 6], top: 4 },
});
const OPEN = stage({ marks: { a: [0, 0], b: [1.6, 0], c: [-3, 0] } });

/** The scene of the kit's own test "a plain scene told well", with a flow to choose. */
const lobby = (flow: boolean | "smooth", extra: object = {}) =>
  direct({
    stage: ROOM, length: 240, flow, props: { logbook: "book" },
    cast: {
      guard: { at: "desk", height: 1.66, wide: 1.3, holds: "mug", look: "dial", beats: [{ at: 12, do: "flinch" }, { at: 110, look: "boss" }, { at: 150, do: "shrug" }] },
      boss: { height: 1.94, wide: 0.8, beats: [{ at: 80, enter: "door", to: "far" }, { at: 150, do: "laugh" }, { at: 200, look: "guard" }] },
    },
    camera: [{ at: 0, on: ["guard", "dial"], size: "wide" }, { at: 70, on: "dial", size: "detail" }, { at: 150, on: ["guard", "boss"], size: "full" }, { at: 220, on: "boss", size: "close" }],
    ...extra,
  });

const issuesOf = (scene: AnyScene, code: string): Issue[] => scene.issues.filter((i: Issue) => i.code === code);
const speeds = (scene: AnyScene, from = 0, to = scene.length - 2) => Array.from({ length: to - from + 1 }, (_, i) => scene.screenSpeed(from + i));
const inSafe = (s: { x: number; y: number; z: number }, pad = 0.03) => s.z > 0 && s.x >= SAFE_TALL.left - pad && s.x <= 1 - SAFE_TALL.right + pad && s.y >= SAFE_TALL.top - pad && s.y <= 1 - SAFE_TALL.bottom + pad;
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe("how the camera moves on the screen", () => {
  it("is measured from the lens alone: still is 0, a pan moves the picture the other way", () => {
    const still = direct({ stage: OPEN, length: 60, cast: { ana: { at: "a" } }, camera: [{ at: 0, pos: [0, 1.6, 5], look: [0, 1.2, 0], push: 0 }] });
    expect(Math.max(...speeds(still))).toBeLessThan(0.01);
    const pan = direct({ stage: OPEN, length: 60, cast: { ana: { at: "a" } }, camera: [{ at: 0, pos: [0, 1.6, 5], look: (f: number) => [-0.5 + f * 0.02, 1.2, 0] as V3, push: 0 }] });
    const v = speeds(pan, 5, 50);
    expect(Math.min(...v)).toBeGreaterThan(STEADY.moving);
    // Steady: a pan at one speed reads as one speed on every frame.
    expect(Math.max(...v) / Math.min(...v)).toBeLessThan(1.2);
    // Looking more to the right, everything seen goes left.
    expect(pan.screenShift(20)[0]).toBeLessThan(0);
    expect(pan.moving).toBe(1);
  });

  it("finds runs and lone sharp peaks, and never across a cut or past an end", () => {
    const x = Float32Array.from([9, 1, 1, 1, 9, Number.NaN, 1, 1, 9, 9, 1]);
    expect(stretches(x, 2, 3)).toEqual([[1, 3]]);
    const peaks = Float32Array.from([1, 1, 1, 1, 1, 8, 1, 1, 1, 1, 1, Number.NaN, 1, 1, 1, 9, 1]);
    expect(isolated(peaks, 2, 0, peaks.length - 1, 3)).toEqual([[5, 7]]);
    // A round top stands over the frames three away as much, but not over the frames next to it.
    const round = Float32Array.from(Array.from({ length: 21 }, (_, i) => 10 - 0.5 * (i - 10) ** 2 / 4));
    expect(isolated(round, 0.5, 0, 20, 3)).toEqual([]);
  });

  it("says when a flowing scene's picture stands still: on fewer than 85 % of the frames, or nearly stopped for a while", () => {
    const flow = lobby(true);
    expect(flow.moving).toBeLessThan(STEADY.flowShare);
    const [still] = issuesOf(flow, "camera-still");
    expect(still.what).toMatch(new RegExp(`moves on ${Math.round(flow.moving * 100)} % of the frames`));
    expect(still.what).toMatch(/flow: "smooth"/);
    const held = direct({ stage: OPEN, length: 120, flow: true, cast: { ana: { at: "a" } }, camera: [{ at: 0, on: "ana", size: "wide", push: 0 }, { at: 90, on: "ana", size: "close" }] });
    const [stop] = issuesOf(held, "camera-stop");
    expect(stop).toMatchObject({ severity: "medium", from: 0 });
    expect(stop.to).toBeGreaterThan(20);
    // Without flow a still framing is the scene's own choice.
    const calm = direct({ stage: OPEN, length: 120, cast: { ana: { at: "a" } }, camera: [{ at: 0, on: "ana", size: "wide", push: 0 }, { at: 90, on: "ana", size: "close" }] });
    expect(issuesOf(calm, "camera-stop")).toEqual([]);
    expect(issuesOf(calm, "camera-still")).toEqual([]);
  });

  it("finds a frame out of place, and nothing in plain eased moves and pushes", () => {
    const glitch = direct({ stage: OPEN, length: 90, cast: { ana: { at: "a" } }, camera: [{ at: 0, pos: (f: number) => [f === 40 ? 0.06 : 0, 1.6, 5 - f * 0.01] as V3, look: [0, 1.2, 0], push: 0 }] });
    const [jolt] = issuesOf(glitch, "camera-jerk");
    expect(jolt.from).toBeGreaterThanOrEqual(36);
    expect(jolt.to).toBeLessThanOrEqual(44);
    expect(jolt.what).toMatch(/jolts at @\d+/);
    for (const flow of [false, true, "smooth"] as const) expect(issuesOf(lobby(flow), "camera-jerk"), String(flow)).toEqual([]);
  });

  it("brings the slow push in softly after a move, with no step in speed", () => {
    const keys = [{ at: 0, pos: [0, 1.6, 6] as V3, look: [0, 1.2, 0] as V3 }, { at: 30, pos: [2, 1.6, 5] as V3, look: [0, 1.2, 0] as V3, over: 30, push: 0.01 }];
    // The push starts 60 % into the move: the speed changes there by less than the move's own frame-to-frame change.
    const step = (f: number) => dist(cameraAt(keys, f + 1).pos, cameraAt(keys, f).pos);
    const start = 30 + 18;
    const jump = Math.abs(step(start) - 2 * step(start - 1) + step(start - 2));
    const around = Math.abs(step(start - 3) - 2 * step(start - 4) + step(start - 5));
    expect(jump).toBeLessThan(around * 3 + 1e-4);
  });
});

describe('flow: "smooth"', () => {
  it("goes through the framings without braking, and keeps moving at both ends", () => {
    const [flow, smooth] = [lobby(true), lobby("smooth")];
    expect(smooth.moving).toBeGreaterThanOrEqual(STEADY.flowShare);
    expect(smooth.moving).toBeGreaterThan(flow.moving);
    const v = speeds(smooth);
    expect(Math.min(...v)).toBeGreaterThan(STEADY.still);
    expect(Math.min(...speeds(flow))).toBeLessThan(STEADY.still * 2);
    expect(smooth.screenSpeed(0)).toBeGreaterThan(STEADY.still);
    for (const code of ["camera-still", "camera-stop", "camera-jerk", "smooth-miss"]) expect(issuesOf(smooth, code), code).toEqual([]);
  });

  it("still lands each framing on its word, within the written tolerance", () => {
    const scene = lobby("smooth");
    expect(scene.smooth.sd).toBeGreaterThan(0);
    expect(scene.smooth.landings.map((l: { at: number }) => l.at)).toEqual([0, 70, 150, 220]);
    for (const l of scene.smooth.landings) {
      expect(l.shift, `@${l.at}`).toBeLessThanOrEqual(SMOOTH_MISS.shift);
      expect(l.size, `@${l.at}`).toBeLessThanOrEqual(SMOOTH_MISS.size);
    }
    expect(inSafe(project(scene.lens(70), ASPECT, ROOM.things.dial.pos))).toBe(true);
    const boss = scene.where("boss", 220)!;
    expect(inSafe(project(scene.lens(220), ASPECT, [boss[0], boss[1] + 1.94 * 0.8, boss[2]]))).toBe(true);
    expect(scene.describe().at(-1)).toMatch(/eased by a gaussian of \d+ frames/);
  });

  it("is one continuous curve: no step between frames bigger than its neighbours'", () => {
    const scene = lobby("smooth");
    const pos = Array.from({ length: scene.length }, (_, f) => scene.lens(f).pos as V3);
    for (let f = 2; f < scene.length - 1; f++) {
      const [a, b] = [dist(pos[f], pos[f - 1]), dist(pos[f - 1], pos[f - 2])];
      expect(Math.abs(a - b), `@${f}`).toBeLessThan(0.02);
    }
    // Between two frames (motion blur asks for those) it is between them.
    const [x, y, mid] = [scene.lens(100).pos, scene.lens(101).pos, scene.lens(100.5).pos];
    expect(dist(mid, x) + dist(mid, y)).toBeCloseTo(dist(x, y), 6);
  });

  it("doesn't smooth across a cut: the framing cut to is exactly as asked", () => {
    const camera = [{ at: 0, on: "ana", size: "wide" }, { at: 60, on: "ana", size: "close", from: "left" }, { at: 120, on: "leo", size: "medium", cut: true }, { at: 200, on: "leo", size: "close" }];
    const cast = { ana: { at: "a" }, leo: { at: "c" } };
    const [keyed, smooth] = [direct({ stage: OPEN, length: 260, cast, camera }), direct({ stage: OPEN, length: 260, flow: "smooth", cast, camera })];
    expect(smooth.smooth.landings.find((l: { at: number }) => l.at === 120)!.shift).toBeLessThan(1e-9);
    // On the cut the camera jumps; on either side it is moving.
    expect(dist(smooth.lens(120).pos, smooth.lens(119).pos)).toBeGreaterThan(1);
    expect(smooth.screenSpeed(118)).toBeGreaterThan(STEADY.still);
    expect(smooth.screenSpeed(121)).toBeGreaterThan(STEADY.still);
    expect(keyed.smooth).toBeNull();
  });

  it("says when the eased way can't keep a framing: in and straight back out, too soon after", () => {
    const scene = direct({
      stage: OPEN, length: 330, flow: "smooth", cast: { ana: { at: "a" } },
      camera: [{ at: 0, on: "ana", size: "wide" }, { at: 100, on: "ana", size: "face" }, { at: 112, on: "ana", size: "wide" }, { at: 212, on: "ana", size: "close" }, { at: 312, on: "ana", size: "full" }],
    });
    const misses = issuesOf(scene, "smooth-miss");
    expect(misses.map((i) => i.from)).toContain(100);
    expect(misses.map((i) => i.from).filter((f) => f > 112)).toEqual([]);
    expect(misses[0].what).toMatch(/lands \d+ % of the picture off what it asked, \d+ % (bigger|smaller)/);
  });

  it("keeps moving on a framing repeated to hold it, and what it looks at stays where it is", () => {
    const camera = [{ at: 0, on: "ana", size: "wide" }, { at: 60, on: "ana", size: "medium" }, { at: 120, on: "ana", size: "medium" }, { at: 200, on: "ana", size: "medium" }, { at: 260, on: "ana", size: "close" }];
    const plan = (flow: boolean | "smooth") => direct({ stage: OPEN, length: 300, flow, cast: { ana: { at: "a" }, leo: { at: "c" } }, camera });
    const [flow, smooth] = [plan(true), plan("smooth")];
    expect(issuesOf(flow, "camera-stop").length + issuesOf(flow, "camera-still").length).toBeGreaterThan(0);
    for (const code of ["camera-still", "camera-stop", "camera-jerk", "smooth-miss"]) expect(issuesOf(smooth, code), code).toEqual([]);
    expect(Math.min(...speeds(smooth, 60, 200))).toBeGreaterThan(STEADY.moving);
    // The head stays put in the picture while the camera orbits: it moves less than the picture round it.
    const head = (f: number) => project(smooth.lens(f), ASPECT, [0, 1.7 * 0.85, 0]);
    expect(Math.abs(head(180).x - head(80).x)).toBeLessThan(0.05);
    expect(inSafe(head(80)) && inSafe(head(180))).toBe(true);
  });

  it("is worked out once: the scene's camera is one key reading a table", () => {
    const scene = lobby("smooth");
    expect(scene.camera).toHaveLength(1);
    expect(typeof scene.camera[0].track).toBe("function");
    // The table itself: a straight way at one speed stays straight and on time through the gaussian.
    const line = (f: number) => ({ pos: [f * 0.05, 1.6, 5] as V3, look: [f * 0.05, 1.2, 0] as V3, focus: [0, 1.2, 0] as V3, fov: 34, roll: 0, blur: 0 });
    const eased = smoothTrack(sampleTrack(line, 101), [[0, 100]], 10);
    for (const f of [0, 17, 50, 100]) expect(trackAt(eased, f).pos[0]).toBeCloseTo(f * 0.05, 9);
  });
});
