// What the movement costs at each frame, for the limits it was built with: 1 ms on the user's computer and 4 ms on
// one four times slower. It only measures when asked, since a busy computer says nothing:
//   NYXS_MOTION_COST=1 npx vitest run src/lib/video/__tests__/motionCost.test.ts
import { describe, expect, it } from "vitest";
import { motionAt, musicTable, poseAt, prepareMotion, smearOf, stillFrame, stillPose } from "../motionLook";
import { cutText, partProgress, partStyle, prepareText } from "../textParts";
import { MOTION_LOOP_KINDS, MOTION_MOVE_KINDS, type Clip, type Composition } from "../timelineSchema";

const COMP = { width: 1920, height: 1080, fps: 60 };
const FRAMES = 1200;
const mean = (run: (frame: number) => void) => {
  // The first pass is the engine getting to know the code.
  for (let f = 0; f < FRAMES; f++) run(f);
  const start = performance.now();
  for (let f = 0; f < FRAMES; f++) run(f);
  return (performance.now() - start) / FRAMES;
};

describe.runIf(process.env.NYXS_MOTION_COST)("the cost of the movement", () => {
  it("ten clips that move, with the music and motion blur, and a title of a hundred letters", () => {
    const clips = Array.from({ length: 10 }, (_, i): Clip => ({
      id: `c${i}`,
      type: "shape",
      shape: "rect",
      fill: "#fff",
      width: 300,
      height: 300,
      from: 0,
      durationInFrames: FRAMES,
      motion: { in: { kind: MOTION_MOVE_KINDS[i], durationInFrames: FRAMES / 2 }, loop: { kind: MOTION_LOOP_KINDS[i % 9], sync: "music" }, out: { kind: MOTION_MOVE_KINDS[i], durationInFrames: FRAMES / 2 } },
      transform: { x: { keyframes: [{ frame: 0, value: 0, easing: "spring" }, { frame: FRAMES, value: 900 }] }, y: 500, scale: 1, rotation: 0 },
    }));
    const comp: Composition = { id: "Main", name: "", ...COMP, durationInFrames: FRAMES, background: "", markers: [], tracks: [{ id: "a", name: "", kind: "audio", clips: [{ id: "music-1", type: "audio", assetId: "song", from: 0, durationInFrames: FRAMES, trimStart: 0 }] }] };
    const table = musicTable(comp, { song: { rate: 50, data: btoa("abcdefghij".repeat(100)) } });
    const moving = clips.map((c) => ({ c, p: prepareMotion(c, COMP)!, poses: [stillPose(), stillPose(), stillPose()], smear: { dx: 0, dy: 0, sigma: 0 } }));
    const count = cutText("quick brown fox ".repeat(7), "letter").reduce((n, p) => n + p.letters.length, 0);
    const text = prepareText({ kind: "slide-up", unit: "letter", durationInFrames: FRAMES, easing: "elastic", from: { rotation: 40, scale: 0.4 } }, count, false, 1);

    const ms = mean((frame) => {
      for (const { c, p, poses, smear } of moving) {
        for (let i = 0; i < 3; i++) poseAt(c.transform, COMP, p, table, frame + (i - 1) / 2, poses[i]);
        smearOf(poses[0], poses[1], poses[2], 0.5, { width: 300, height: 300 }, 1080, smear);
      }
      for (let i = 0; i < count; i++) partStyle(text, partProgress(text, i, frame), 0);
    });
    console.log(`${count} letters and 10 clips: ${ms.toFixed(3)} ms a frame`);
    expect(ms).toBeLessThan(1);
  });

  it("the table of an hour of music", () => {
    const frames = 60 * 60 * 30;
    const clip = { id: "music-1", type: "audio" as const, assetId: "song", from: 0, durationInFrames: frames, trimStart: 0, volume: { keyframes: Array.from({ length: 40 }, (_, i) => ({ frame: i * 1000, value: (i % 2) + 0.2 })) } };
    const comp: Composition = { id: "Main", name: "", width: 1, height: 1, fps: 30, durationInFrames: frames, background: "", markers: [], tracks: [{ id: "a", name: "", kind: "audio", clips: [clip] }] };
    const levels = { song: { rate: 50, data: btoa("x".repeat(180000)) } };
    const start = performance.now();
    musicTable(comp, levels);
    const ms = performance.now() - start;
    console.log(`an hour of music: ${ms.toFixed(1)} ms, once`);
    expect(ms).toBeLessThan(100);
  });

  it("doesn't leave anything behind while it plays", () => {
    const p = prepareMotion({ id: "c", type: "shape", shape: "rect", fill: "", width: 1, height: 1, from: 0, durationInFrames: 100, motion: { loop: { kind: "shake" } } }, COMP)!;
    const out = stillFrame();
    expect(motionAt(p, 1, null, out)).toBe(out);
    expect(motionAt(p, 2, null, out)).toBe(out);
  });
});
