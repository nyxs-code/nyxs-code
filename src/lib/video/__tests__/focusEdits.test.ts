import { describe, expect, it } from "vitest";
import { insideFrame, movedInside, sizedInside } from "../../../../src-tauri/resources/video-template/nyxs/frameOverlay";
import { dragFrame, editFrame, stillAt } from "../frameEdits";
import { pictureBox } from "../frameLook";
import { getComposition, locateClip } from "../timelineOps";
import { resolveAnimatable, resolveTransform, validateTimeline, type Asset, type ClipFocus, type Composition, type Timeline, type VideoClip } from "../timelineSchema";

const FILM: Asset = { id: "f", kind: "video", src: "media/f.mp4", name: "f", durationInFrames: 900, fps: 30, width: 1920, height: 1080 };
/** Still at 0.3, a cut to 0.6, still, a calm move to 0.4 and still there. */
const KEYS = [[0, 0.3], [49, 0.3], [50, 0.6], [100, 0.6], [110, 0.5], [120, 0.4], [199, 0.4]] as const;
const moving = (): ClipFocus => ({ x: { keyframes: KEYS.map(([frame, value]) => ({ frame, value })) }, y: 0.5, zoom: 1.1 });
const doc = (over: Partial<VideoClip> = {}): Timeline => ({
  version: 1,
  assets: [FILM],
  compositions: [{ id: "Main", name: "Main", width: 1080, height: 1920, fps: 30, durationInFrames: 200, background: "#000", markers: [], tracks: [{ id: "v", name: "v", kind: "video", clips: [{ id: "a", type: "video", assetId: "f", from: 0, durationInFrames: 200, trimStart: 0, fit: "cover", focus: moving(), ...over }] }] }],
});
const main = (tl: Timeline) => getComposition(tl, "Main") as Composition;
const clipOf = (tl: Timeline) => locateClip(main(tl), "a")!.clip as VideoClip;
const values = (v: unknown) => (v as { keyframes: { value: number }[] }).keyframes.map((k) => k.value);

describe("a number set where the picture holds still", () => {
  it("goes to all that shot, from cut to cut or to the move", () => {
    const { x } = moving();
    expect(values(stillAt(x, 20, 0.1))).toEqual([0.1, 0.1, 0.6, 0.6, 0.5, 0.4, 0.4]);
    expect(values(stillAt(x, 49, 0.1))).toEqual([0.1, 0.1, 0.6, 0.6, 0.5, 0.4, 0.4]);
    expect(values(stillAt(x, 50, 0.1))).toEqual([0.3, 0.3, 0.1, 0.1, 0.5, 0.4, 0.4]);
    expect(values(stillAt(x, 150, 0.1))).toEqual([0.3, 0.3, 0.6, 0.6, 0.5, 0.1, 0.1]);
  });

  it("keeps a cut between two shots that happen to point at the same place", () => {
    const same = { keyframes: [0, 49, 50, 99].map((frame) => ({ frame, value: 0.3 })) };
    expect(values(stillAt(same, 20, 0.1))).toEqual([0.1, 0.1, 0.3, 0.3]);
  });

  it("is a keyframe where the picture moves, and a plain number without any", () => {
    const { x } = moving();
    expect(values(stillAt(x, 105, 0.1))).toEqual([0.3, 0.3, 0.6, 0.6, 0.1, 0.5, 0.4, 0.4]);
    expect(stillAt(0.5, 20, 0.1)).toBe(0.1);
  });
});

describe("dragging the picture inside its frame", () => {
  const at = (tl: Timeline, frame: number) => insideFrame(clipOf(tl), FILM, main(tl), frame, resolveTransform(clipOf(tl).transform, frame, main(tl)));
  const drawn = (tl: Timeline, focus: { x: number; y: number; zoom: number }) => pictureBox(main(tl), FILM, "cover", focus);

  it("follows the pointer and stops at the picture's edge", () => {
    const tl = doc();
    const inside = at(tl, 20)!;
    const was = inside.picture;
    const moved = movedInside(inside, -200, 0);
    expect(drawn(tl, { x: moved.x, y: moved.y, zoom: 1.1 }).x).toBeCloseTo(was.x - 200, 0);
    for (const by of [-9000, 9000]) {
      const far = movedInside(inside, by, by);
      const p = drawn(tl, { x: far.x, y: far.y, zoom: 1.1 });
      expect(Math.max(p.x, p.y)).toBeLessThanOrEqual(0);
      expect(p.x + p.width).toBeGreaterThanOrEqual(1080);
      // Back from the edge it moves at once: the point kept isn't past what can be seen.
      const back = drawn(tl, { ...far, x: far.x + (by < 0 ? -0.01 : 0.01), zoom: 1.1 } as never);
      expect(Math.abs(back.x - p.x)).toBeGreaterThan(20);
    }
  });

  it("the handles bring it closer, and past filling the frame make the clip smaller", () => {
    const inside = at(doc(), 20)!;
    expect(sizedInside(inside, 2, false)).toEqual({ zoom: 2.2, scale: 1 });
    expect(sizedInside(inside, 0.95, false)).toMatchObject({ zoom: 1.045, scale: 1 });
    expect(sizedInside(inside, 0.5, false)).toEqual({ zoom: 1, scale: 0.55 });
  });

  it("isn't for a clip somebody placed, nor one without it", () => {
    expect(at(doc({ transform: { x: 300, y: 960, scale: 1, rotation: 0 } }), 20)).toBeNull();
    expect(at(doc({ transform: { x: 540, y: 960, scale: 0.5, rotation: 0 } }), 20)).toBeNull();
    expect(at(doc({ focus: undefined }), 20)).toBeNull();
  });

  it("writes the shot and not the clip's place, also past another shot's point", () => {
    const tl = doc();
    const held = clipOf(tl).focus;
    const on = dragFrame(tl, "Main", "a", "focus", { x: 0.6, y: 0.5 }, 20, held);
    const end = clipOf(dragFrame(on, "Main", "a", "focus", { x: 0.7, y: 0.5 }, 20, held));
    expect(values(end.focus!.x)).toEqual([0.7, 0.7, 0.6, 0.6, 0.5, 0.4, 0.4]);
    expect(end.transform).toBeUndefined();
    const small = dragFrame(tl, "Main", "a", "focus", { zoom: 1, scale: 0.55 }, 20, held);
    expect(clipOf(small)).toMatchObject({ focus: { zoom: 1 }, transform: { x: 540, y: 960, scale: 0.55 } });
    expect(validateTimeline(small).ok).toBe(true);
  });
});

it("the agent centers a shot the same way", () => {
  const r = editFrame(doc(), "Main", { action: "center", clip_id: "a", x: 0.1 }, undefined, 60);
  expect(values(clipOf(r.timeline).focus!.x)).toEqual([0.3, 0.3, 0.1, 0.1, 0.5, 0.4, 0.4]);
  const plain = editFrame(doc({ focus: undefined, fit: "contain" }), "Main", { action: "center", clip_id: "a", x: 0.2, zoom: 1.3 }, undefined, 60);
  expect(clipOf(plain.timeline)).toMatchObject({ fit: "cover", focus: { x: 0.2, y: 0.5, zoom: 1.3 } });
  expect(resolveAnimatable(clipOf(plain.timeline).focus!.x, 0)).toBe(0.2);
  expect(() => editFrame(doc(), "Main", { action: "center", clip_id: "a" }, undefined, 0)).toThrow(/Pass x and y/);
});
