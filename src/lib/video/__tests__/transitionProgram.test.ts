import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bezierAt, programProblem, sequenceFrame, valueAt, type TransitionProgram } from "@/lib/video/transitionProgram";
import { emptyTimeline, validateTimeline, type Clip, type Timeline } from "@/lib/video/timelineSchema";
import { placeOf } from "../../../../src-tauri/resources/video-template/nyxs/engine/shaderTransition/painter";

const SHADER = "precision highp float;\nvarying vec2 uv;\nuniform sampler2D a;\nvoid main(){gl_FragColor=texture2D(a,uv);}";

const program = (over: Partial<TransitionProgram> = {}): TransitionProgram => ({
  format: 1,
  id: "radial-zoom",
  passes: [{ shader: SHADER, inputs: { a: "from" } }],
  ...over,
});

describe("transition programs", () => {
  it("are the same file in the app and in the runtime the player and render use", () => {
    const app = readFileSync("src/lib/video/transitionProgram.ts");
    const runtime = readFileSync("src-tauri/resources/video-template/nyxs/engine/shaderTransition/program.ts");
    expect(app.equals(runtime)).toBe(true);
  });

  it("take plain data only, and nothing that reaches outside the program", () => {
    expect(programProblem(program())).toBeNull();
    expect(programProblem(program({ id: "../x" }))).toBe("bad id");
    expect(programProblem(program({ images: { mask: "../../secret.png" } }))).toBe("bad image mask");
    expect(programProblem(program({ passes: [] }))).toBe("needs 1 to 16 passes");
    // A pass may bring its own vertex shader, as long as it is one.
    expect(programProblem(program({ passes: [{ shader: SHADER, vertex: "attribute vec2 position;\nvoid main(){gl_Position=vec4(position,0.,1.);}" }] }))).toBeNull();
    expect(programProblem(program({ passes: [{ shader: SHADER, vertex: "  " }] }))).toBe("pass 0: bad vertex shader");
    // A pass reads only passes before it, and pictures the program brings.
    expect(programProblem(program({ passes: [{ shader: SHADER, inputs: { a: { pass: 0 } } }] }))).toBe("pass 0: bad input a");
    expect(programProblem(program({ passes: [{ shader: SHADER, inputs: { a: { image: "noise" } } }] }))).toBe("pass 0: bad input a");
    expect(programProblem(program({ images: { noise: "noise.png" }, passes: [{ shader: SHADER, inputs: { a: { image: "noise" } } }, { shader: SHADER, inputs: { a: { pass: 0 } } }] }))).toBeNull();
    // Sequences are files of the program; wraps name an input the pass has; midway is a side like the others.
    const seq = { sequences: { blocks: { files: ["blocks-000.png", "blocks-001.png"] } } };
    expect(programProblem(program({ ...seq, passes: [{ shader: SHADER, inputs: { a: { sequence: "blocks" } }, wrap: { a: "mirror" } }] }))).toBeNull();
    expect(programProblem(program({ sequences: { blocks: { files: ["../x.png"] } } }))).toBe("bad sequence blocks");
    expect(programProblem(program({ passes: [{ shader: SHADER, inputs: { a: { sequence: "nope" } } }] }))).toBe("pass 0: bad input a");
    expect(programProblem(program({ passes: [{ shader: SHADER, inputs: { a: "from" }, wrap: { b: "mirror" } }] }))).toBe("pass 0: bad wrap b");
    expect(programProblem(program({ passes: [{ shader: SHADER, inputs: { a: "midway" } }] }))).toBeNull();
    // Curves go forward in time and keep one size.
    expect(programProblem(program({ passes: [{ shader: SHADER, values: { k: { curve: [{ at: 0.5, value: 1 }, { at: 0.2, value: 0 }] } } }] }))).toBe("pass 0: bad value k");
    expect(programProblem(program({ passes: [{ shader: SHADER, values: { k: { curve: [{ at: 0, value: [1, 2] }, { at: 1, value: 3 }] } } }] }))).toBe("pass 0: bad value k");
  });

  it("show a sequence's pictures evenly along the transition, or where its curve says", () => {
    const files = ["a.png", "b.png", "c.png", "d.png"];
    expect([0, 0.24, 0.25, 0.99, 1].map((p) => sequenceFrame({ files }, p))).toEqual([0, 0, 1, 3, 3]);
    expect(sequenceFrame({ files, frame: { curve: [{ at: 0, value: 3 }, { at: 1, value: 0 }] } }, 0.5)).toBe(1);
  });

  it("move their values along CSS's bezier curves", () => {
    expect(bezierAt(0.5, [0, 0, 1, 1])).toBeCloseTo(0.5, 5);
    // ease-in-out is symmetric, slow at the ends.
    expect(bezierAt(0.5, [0.42, 0, 0.58, 1])).toBeCloseTo(0.5, 4);
    expect(bezierAt(0.1, [0.42, 0, 0.58, 1])).toBeLessThan(0.05);
    const v = { curve: [{ at: 0, value: 0, ease: [0.42, 0, 0.58, 1] as [number, number, number, number] }, { at: 0.5, value: 10 }, { at: 1, value: [20] as unknown as number }] };
    expect(valueAt(v, 0)).toBe(0);
    expect(valueAt(v, 0.25)).toBeCloseTo(5, 3);
    expect(valueAt({ curve: [{ at: 0, value: [0, 2] }, { at: 1, value: [1, 4] }] }, 0.5)).toEqual([0.5, 3]);
    expect(valueAt({ curve: [{ at: 0, value: 1, hold: true }, { at: 1, value: 9 }] }, 0.9)).toBe(1);
    expect(valueAt({ curve: [{ at: 0.2, value: 3 }, { at: 0.8, value: 6 }] }, 1)).toBe(6);
  });

  it("put each clip in the frame as the clip shows it", () => {
    expect(placeOf(1920, 1080, 1920, 1080, "contain")).toEqual([0, 0, 1, 1]);
    // A vertical picture in a wide frame: contained in the middle third, or covering it.
    const [x, , w, h] = placeOf(1080, 1920, 1920, 1080, "contain");
    expect(h).toBeCloseTo(1);
    expect(w).toBeCloseTo(0.3164, 3);
    expect(x).toBeCloseTo((1 - w) / 2);
    expect(placeOf(1080, 1920, 1920, 1080, "cover")[2]).toBeCloseTo(1);
    expect(placeOf(10, 10, 1920, 1080, "fill")).toEqual([0, 0, 1, 1]);
  });
});

describe("a shader transition in the timeline", () => {
  const timeline = (transitionIn: unknown): Timeline => {
    const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 120 });
    const clip = (id: string, from: number, extra = {}) => ({ id, type: "image", assetId: "p", from, durationInFrames: 60, ...extra }) as Clip;
    return {
      ...tl,
      assets: [{ id: "p", kind: "image", src: "media/p.jpg", name: "p" }],
      compositions: [{ ...tl.compositions[0], tracks: [{ id: "t1", name: "V1", kind: "video", clips: [clip("a", 0), clip("b", 60, { transitionIn })] }] }],
    };
  };

  it("names its program by an id that can't reach other files", () => {
    expect(validateTimeline(timeline({ kind: "shader", durationInFrames: 15, program: "radial-zoom" })).ok).toBe(true);
    expect(validateTimeline(timeline({ kind: "shader", durationInFrames: 15 })).ok).toBe(false);
    expect(validateTimeline(timeline({ kind: "shader", durationInFrames: 15, program: "../../etc" })).ok).toBe(false);
  });
});
