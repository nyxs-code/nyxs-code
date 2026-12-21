import { describe, expect, it, vi } from "vitest";
import { nextFrame, readStepsLine, sceneClips, STEPS_MARK, walkersOf } from "../../../../src-tauri/resources/video-template/nyxs/lib/sceneSteps.mjs";
import { placeCues, placeSteps, readAutoSteps, readCues, type FootstepsResult, type SfxResult } from "@/lib/video/sfxTool";
import { emptyTimeline, validateTimeline, type AudioClip, type Timeline } from "@/lib/video/timelineSchema";

// Remotion is only installed in the runtime. The kit takes a seeded number from it, nothing else.
vi.mock("remotion", () => ({
  random: (seed: string) => {
    let h = 2166136261;
    for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  },
}));

type Vec3 = [number, number, number];
type PathKey = { at: number; pos: Vec3; ease?: "ease" | "linear" };
type Step = { frame: number; foot: "L" | "R"; side: number; d: number };
type Steps = (scene: unknown, name: string, o: { fps: number; height?: number; aspect: number }) => Step[];

// Loaded by path at run time: the kit is typed with the runtime's packages, not the app's.
const kit = (file: string) => import(/* @vite-ignore */ `../../../../src-tauri/resources/video-template/nyxs/kit3d/${file}.ts`);
const { sceneSteps } = (await kit("footsteps")) as { sceneSteps: Steps };

const base = () => emptyTimeline({ width: 1080, height: 1920, fps: 30, durationInFrames: 300 });

const walkOf = (name: string, startFrame: number, steps = 6): FootstepsResult["walks"][number] => ({
  name,
  startFrame,
  steps,
  surfaces: ["wood"],
  durationSecs: 3,
  lufs: -27,
  asset: { id: `steps-${name}-${startFrame}`, kind: "audio", src: `media/steps-${name}.wav`, name: `Steps ${name}`, durationInFrames: 90, fps: 30 },
});

function stepClips(tl: Timeline) {
  return tl.compositions[0].tracks.filter((t) => t.name.startsWith("Steps")).flatMap((t) => t.clips as AudioClip[]);
}

describe("generated sounds in sfx", () => {
  it("are click and step always, and thud, whoosh, chime when asked", () => {
    const comp = base().compositions[0];
    const { sounds } = readCues(
      [
        { kind: "click", frame: 3 },
        { kind: "step", frame: 10, surface: "gravel" },
        { kind: "whoosh", frame: 20, generated: true },
        { kind: "whoosh", frame: 40 },
      ],
      comp,
    );
    expect(sounds.map((s) => [s.kind, s.generated ?? false, s.surface ?? null])).toEqual([
      ["click", true, null],
      ["step", true, "gravel"],
      ["whoosh", true, null],
      ["whoosh", false, null],
    ]);
    // A generated whoosh and a recorded one are two files.
    expect(new Set(sounds.map((s) => s.key)).size).toBe(4);
  });

  it("refuse what code can't make, a ground that isn't one and words for a generated one", () => {
    const comp = base().compositions[0];
    expect(() => readCues([{ kind: "bark", frame: 1, generated: true }], comp)).toThrow(/only click, step/);
    expect(() => readCues([{ kind: "step", frame: 1, surface: "lava" }], comp)).toThrow(/grass, gravel/);
    expect(() => readCues([{ kind: "click", frame: 1, describe: "a switch" }], comp)).toThrow(/describe is for recordings/);
  });

  it("land like the recorded ones", () => {
    const tl = base();
    const comp = tl.compositions[0];
    const { cues, sounds } = readCues([{ kind: "click", frame: 30 }], comp);
    const made: SfxResult = { elapsedMs: 1, sounds: sounds.map((s) => ({ ...s, hitSecs: 0, durationSecs: 0.3, lufs: -26, asset: { id: "g1", kind: "audio", src: "media/gen-click.wav", name: "SFX click", durationInFrames: 9, fps: 30 }, source: "generated" })) };
    const r = placeCues(tl, comp.id, cues, made, false, 0);
    expect(validateTimeline(r.timeline).ok).toBe(true);
    expect(r.message).toContain("click @30");
  });
});

describe("auto_steps", () => {
  it("takes every default with true, and checks each zone", () => {
    expect(readAutoSteps(undefined)).toBeNull();
    expect(readAutoSteps(true)).toEqual({ request: {}, volume: 1 });
    expect(readAutoSteps({ generated: false })).toEqual({ request: { generated: false }, volume: 1 });
    const r = readAutoSteps({ surface: "wood", zones: [{ surface: "grass", frames: [10, 90] }, { surface: "water", area: [[0, 0], [2, 2]] }, { surface: "snow", who: "Ada" }], who: ["Ada"], room: false, volume: 0.8 });
    expect(r).toEqual({
      request: { surface: "wood", zones: [{ surface: "grass", frames: [10, 90] }, { surface: "water", area: [[0, 0], [2, 2]] }, { surface: "snow", who: "Ada" }], who: ["Ada"], room: false },
      volume: 0.8,
    });
    expect(() => readAutoSteps({ surface: "mud" })).toThrow(/grass, gravel/);
    expect(() => readAutoSteps({ zones: [{ surface: "grass" }] })).toThrow(/frames, area or who/);
    expect(() => readAutoSteps({ zones: [{ surface: "grass", area: [[0, 0]] }] })).toThrow(/two corners/);
    expect(() => readAutoSteps({ volume: 3 })).toThrow(/between 0 and 2/);
  });

  it("puts each walk at its frame on a Steps track, and a new run replaces the old one", () => {
    const tl = base();
    const comp = tl.compositions[0];
    const first = placeSteps(tl, comp.id, { walks: [walkOf("Ada", 12), walkOf("Bo", 40)], scenes: 2, elapsedMs: 1 }, 0);
    expect(validateTimeline(first.timeline).ok).toBe(true);
    const clips = stepClips(first.timeline);
    expect(clips.map((c) => [c.name, c.from, c.durationInFrames])).toEqual([
      ["Steps Ada", 12, 90],
      ["Steps Bo", 40, 90],
    ]);
    // Two walks at once go on two lanes.
    expect(first.timeline.compositions[0].tracks.filter((t) => t.name.startsWith("Steps")).map((t) => t.name)).toEqual(["Steps", "Steps 2"]);
    const again = placeSteps(first.timeline, comp.id, { walks: [walkOf("Ada", 200)], scenes: 1, elapsedMs: 1 }, 0, 0.5);
    expect(stepClips(again.timeline).map((c) => [c.from, c.durationInFrames, c.volume])).toEqual([[200, 90, 0.5]]);
    expect(again.message).toContain("Replaced 2 step clips");
    const none = placeSteps(again.timeline, comp.id, { walks: [], scenes: 3, elapsedMs: 1 }, 0);
    expect(stepClips(none.timeline)).toHaveLength(0);
    expect(none.message).toMatch(/No one walks/);
  });

  it("never touches the other effects", () => {
    const tl = base();
    const comp = tl.compositions[0];
    const { cues, sounds } = readCues([{ kind: "hit", frame: 5 }], comp);
    const fx = placeCues(tl, comp.id, cues, { elapsedMs: 1, sounds: sounds.map((s) => ({ ...s, hitSecs: 0, durationSecs: 1, lufs: -19, asset: { id: "h", kind: "audio", src: "media/sfx-hit.wav", name: "SFX hit", durationInFrames: 30, fps: 30 } })) }, false, 0);
    const steps = placeSteps(fx.timeline, comp.id, { walks: [walkOf("Ada", 0)], scenes: 1, elapsedMs: 1 }, 0);
    const again = placeSteps(steps.timeline, comp.id, { walks: [], scenes: 1, elapsedMs: 1 }, 0);
    expect(again.timeline.compositions[0].tracks.find((t) => t.name === "SFX")?.clips).toHaveLength(1);
  });
});

describe("the steps of a directed scene", () => {
  // At one pace, as direct() joins the legs of a walk: 1.2 m/s.
  const path: PathKey[] = [
    { at: 10, pos: [0, 0, 0], ease: "linear" },
    { at: 100, pos: [3.6, 0, 0], ease: "linear" },
  ];
  const scene = {
    length: 120,
    // The same path on every frame it walks, as direct() gives it.
    actor: (_name: string, f: number) => (f >= 10 && f <= 100 ? { name: "Ada", seed: 1, path, face: 0 as const, pose: [], expression: [], gaze: [0, 0] as const } : null),
    lens: () => ({ pos: [2, 1.6, 6] as Vec3, look: [2, 1, 0] as Vec3, focus: [2, 1, 0] as Vec3, fov: 40, roll: 0, blur: 0 }),
    where: (_name: string, f: number): Vec3 | null => (f >= 10 && f <= 100 ? [(3.6 * (f - 10)) / 90, 0, 0] : null),
  };

  it("lands each foot in turn while it walks, across the picture", () => {
    const steps = sceneSteps(scene, "Ada", { fps: 30, height: 1.7, aspect: 9 / 16 });
    expect(steps.length).toBeGreaterThanOrEqual(4);
    expect(steps.every((s) => s.frame >= 10 && s.frame <= 100)).toBe(true);
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i].frame).toBeGreaterThan(steps[i - 1].frame);
      expect(steps[i].foot).not.toBe(steps[i - 1].foot);
    }
    // From the left of the picture to its right, at about the camera's distance.
    expect(steps[0].side).toBeLessThan(0);
    expect(steps.at(-1)!.side).toBeGreaterThan(0);
    expect(steps[0].d).toBeGreaterThan(5);
    expect(steps[0].d).toBeLessThan(8);
  });

  it("steps round where it turns standing, and only then", () => {
    // Facing the camera, then turned to its right from frame 30: it steps round, standing.
    const turning = {
      length: 90,
      actor: (_name: string, f: number) => ({ name: "Ada", seed: 1, position: [0, 0, 0] as Vec3, face: 0 as const, yaw: f < 30 ? 0 : 120, pose: [], expression: [], gaze: [0, 0] as const }),
      lens: () => ({ pos: [0, 1.6, 5] as Vec3, look: [0, 1, 0] as Vec3, focus: [0, 1, 0] as Vec3, fov: 40, roll: 0, blur: 0 }),
      where: (): Vec3 => [0, 0, 0],
    };
    const steps = sceneSteps(turning, "Ada", { fps: 30, height: 1.7, aspect: 9 / 16 });
    expect(steps.length).toBeGreaterThanOrEqual(2);
    expect(steps.every((s) => s.frame >= 30 && s.frame < 90)).toBe(true);
    const still = sceneSteps({ ...turning, actor: (n: string, f: number) => ({ ...turning.actor(n, f), yaw: 0 }) }, "Ada", { fps: 30, height: 1.7, aspect: 9 / 16 });
    expect(still).toEqual([]);
  });

  it("a taller figure takes fewer steps over the same way", () => {
    const short = sceneSteps(scene, "Ada", { fps: 30, height: 1.2, aspect: 9 / 16 });
    const tall = sceneSteps(scene, "Ada", { fps: 30, height: 2.2, aspect: 9 / 16 });
    expect(tall.length).toBeLessThan(short.length);
  });

  it("are kept once per scene, only while one of its clips plays", () => {
    const comp = {
      tracks: [
        { kind: "video", clips: [{ id: "a", type: "scene", from: 0, durationInFrames: 60 }, { id: "b", type: "scene", from: 60, durationInFrames: 40 }] },
        { kind: "audio", clips: [{ id: "m", type: "audio", from: 0, durationInFrames: 300 }] },
      ],
    };
    const clips = sceneClips(comp);
    expect(clips.map((c: { id: string }) => c.id)).toEqual(["a", "b"]);
    // A clip playing two directed scenes is drawn once in each, and a second on where none plays.
    const long = { from: 0, durationInFrames: 200 };
    expect(nextFrame(long, 0, [{ start: 0, length: 90 }], 30)).toBe(90);
    expect(nextFrame(long, 90, [], 30)).toBe(120);
    expect(nextFrame(long, 120, [{ start: 100, length: 100 }], 30)).toBeNull();
    const line = (start: number, f: number[]) => readStepsLine(`log ${STEPS_MARK}${JSON.stringify({ name: "Ada", start, steps: f.map((frame) => ({ frame, foot: "L" })) })}`);
    expect(readStepsLine(`${STEPS_MARK}{"name":`)).toBeNull();
    const walkers = walkersOf([line(0, [5, 50, 150]), line(0, [5]), line(60, [70, 99, 120])], clips, 300);
    expect(walkers.map((w: { start: number; steps: { frame: number }[] }) => [w.start, w.steps.map((s) => s.frame)])).toEqual([
      [0, [5, 50]],
      [60, [70, 99]],
    ]);
    // A figure's steps stay inside its <Sequence>, and a directed cast member's own line wins over its Figure's.
    const figure = { name: "Bo", start: 0, from: 0, length: 60, steps: [{ frame: 10, foot: "L", d: 9 }, { frame: 70, foot: "R", d: 9 }] };
    const actor = { ...figure, directed: true, steps: [{ frame: 10, foot: "L", d: 2 }] };
    const both = walkersOf([figure, actor], clips, 300);
    expect(both).toEqual([{ name: "Bo", start: 0, steps: [{ frame: 10, foot: "L", d: 2 }] }]);
    expect(walkersOf([figure], clips, 300)[0].steps.map((s: { frame: number }) => s.frame)).toEqual([10]);
  });
});
