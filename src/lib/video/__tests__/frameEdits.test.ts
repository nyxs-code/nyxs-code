import { describe, expect, it } from "vitest";
import { applyLayout, clipOnScreen, coversOf, dragFrame, dragTransform, editFrame, fillFrame, focusFrom, FRAME_LAYOUTS, layoutOf, layoutPatch } from "../frameEdits";
import { contentFields, withoutContentFields } from "../frameFields";
import { shapePx, type LookBox } from "../frameLook";
import * as ops from "../timelineOps";
import { resolveCover, resolveCrop, resolveMask, resolveTransform, validateTimeline, type Asset, type Clip, type Composition, type Timeline, type Track } from "../timelineSchema";

const WIDE: Asset = { id: "wide", kind: "video", src: "media/w.mp4", name: "w", durationInFrames: 900, fps: 30, width: 3840, height: 2160 };
const PHONE: Asset = { id: "phone", kind: "video", src: "media/p.mp4", name: "p", durationInFrames: 900, fps: 30, width: 1080, height: 1920 };
const PHOTO: Asset = { id: "photo", kind: "image", src: "media/i.png", name: "i", width: 800, height: 800 };
const video = (id: string, from: number, d = 100, assetId = "wide", over: object = {}) => ({ id, type: "video", assetId, from, durationInFrames: d, trimStart: 0, ...over }) as Clip;
const track = (id: string, clips: Clip[], over: Partial<Track> = {}): Track => ({ id, name: id, kind: "video", clips, ...over });
const doc = (tracks: Track[], size = { width: 1920, height: 1080 }): Timeline => ({
  version: 1,
  assets: [WIDE, PHONE, PHOTO],
  compositions: [{ id: "Main", name: "Main", ...size, fps: 30, durationInFrames: 300, background: "#000000", tracks, markers: [] }],
});
const main = (tl: Timeline) => ops.getComposition(tl, "Main") as Composition;
const clipOf = (tl: Timeline, id: string) => ops.locateClip(main(tl), id)!.clip;
const valid = (tl: Timeline) => {
  const r = validateTimeline(tl);
  expect(r.ok ? [] : r.errors).toEqual([]);
  expect(ops.timelineProblems(tl)).toEqual([]);
};
/** What the clip shows, in composition pixels. */
const onScreen = (tl: Timeline, id: string) => {
  const clip = clipOf(tl, id);
  return clipOnScreen(main(tl), clip, tl.assets.find((a) => "assetId" in clip && a.id === clip.assetId));
};
const near = (a: LookBox, b: LookBox, by = 0.2) => {
  for (const k of ["x", "y", "width", "height"] as const) expect(Math.abs(a[k] - b[k]), `${k}: ${a[k]} vs ${b[k]}`).toBeLessThan(by);
};

describe("placing a clip", () => {
  for (const asset of ["wide", "phone"]) {
    for (const size of [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 1080, height: 1080 }]) {
      it(`${asset} footage takes exactly its half of ${size.width}x${size.height}`, () => {
        const tl = doc([track("t", [video("a", 0, 100, asset)])], size);
        const { width: w, height: h } = size;
        const cells = { left: [0, 0, w / 2, h], right: [w / 2, 0, w / 2, h], top: [0, 0, w, h / 2], bottom: [0, h / 2, w, h / 2] } as const;
        for (const layout of ["left", "right", "top", "bottom"] as const) {
          const r = applyLayout(tl, "Main", { clip_ids: ["a"], layout });
          valid(r.timeline);
          const [x, y, cw, ch] = cells[layout];
          near(onScreen(r.timeline, "a"), { x: x - 1, y: y - 1, width: cw + 2, height: ch + 2 });
          expect(layoutOf(main(r.timeline), clipOf(r.timeline, "a"), r.timeline.assets.find((a) => a.id === asset))).toBe(layout);
        }
      });
    }
  }

  it("puts the face in the circle and the circle in the corner", () => {
    const tl = doc([track("t", [video("a", 0)])]);
    const r = applyLayout(tl, "Main", { clip_ids: ["a"], layout: "circle", corner: "top-left", focus: new Map([["a", { x: 0.3, y: 0.4, size: 0.2 }]]) });
    valid(r.timeline);
    const clip = clipOf(r.timeline, "a");
    expect(clip.mask).toMatchObject({ shape: "circle", x: 0.3, y: 0.4 });
    near(onScreen(r.timeline, "a"), { x: 54, y: 54, width: 388.8, height: 388.8 });
  });

  it("takes the main face over the frames looked at", () => {
    const face = (x: number, w = 100) => ({ x, y: 200, w, h: w, score: 0.9 });
    const at = focusFrom({ width: 1000, height: 1000, frames: [{ ms: 0, faces: [face(100), face(600, 40)] }, { ms: 1, faces: [] }, { ms: 2, faces: [face(200)] }] });
    expect(at).toEqual({ x: 0.2, y: 0.25, size: 0.1 });
    expect(focusFrom({ width: 1000, height: 1000, frames: [{ ms: 0, faces: [] }] })).toBeUndefined();
  });

  it("a face at the edge keeps the circle inside the picture", () => {
    const clip = video("a", 0);
    const mask = layoutPatch({ width: 1920, height: 1080 }, clip, WIDE, "circle", { focus: { x: 0.01, y: 0.99, size: 0.3 } }).mask!;
    const s = shapePx({ x: 0, y: 0, width: 1920, height: 1080 }, { ...resolveMask(mask, 0)! });
    expect(s.cx - s.width / 2).toBeGreaterThanOrEqual(-0.1);
    expect(s.cy + s.height / 2).toBeLessThanOrEqual(1080.1);
  });

  it("without a face it takes the middle", () => {
    const r = applyLayout(doc([track("t", [video("a", 0, 100, "phone")])]), "Main", { clip_ids: ["a"], layout: "circle" });
    expect(clipOf(r.timeline, "a").mask).toMatchObject({ x: 0.5, y: 0.5 });
  });

  it("goes back to the whole frame and leaves nothing behind", () => {
    const tl = doc([track("t", [video("a", 0)])]);
    for (const layout of FRAME_LAYOUTS) {
      const placed = applyLayout(tl, "Main", { clip_ids: ["a"], layout }).timeline;
      expect(clipOf(applyLayout(placed, "Main", { clip_ids: ["a"], layout: "full" }).timeline, "a")).toEqual(clipOf(tl, "a"));
    }
  });

  it("two clips in a row play together, one half each", () => {
    const tl = doc([track("t", [video("a", 0), video("b", 100, 80, "phone", { transitionIn: { kind: "fade", durationInFrames: 10 } }), video("c", 180)])]);
    const r = applyLayout(tl, "Main", { clip_ids: ["b", "a"], layout: "left" });
    valid(r.timeline);
    expect(main(r.timeline).tracks).toHaveLength(2);
    expect(main(r.timeline).tracks[1].clips.map((c) => c.id)).toEqual(["b"]);
    expect(clipOf(r.timeline, "b")).toMatchObject({ from: 0 });
    expect(clipOf(r.timeline, "b").transitionIn).toBeUndefined();
    expect(clipOf(r.timeline, "c").from).toBe(180);
    expect(onScreen(r.timeline, "a").x).toBeCloseTo(-1, 0);
    expect(onScreen(r.timeline, "b").x).toBeCloseTo(959, 0);
  });

  it("uses a track above that has room before making one", () => {
    const tl = doc([track("t", [video("a", 0), video("b", 100)]), track("busy", [video("x", 20)]), track("free", [video("y", 250)])]);
    const r = applyLayout(tl, "Main", { clip_ids: ["a", "b"], layout: "top" });
    expect(main(r.timeline).tracks.map((t) => t.clips.map((c) => c.id))).toEqual([["a"], ["x"], ["b", "y"]]);
    valid(r.timeline);
  });

  it("the one with a face goes in the circle, over the other, also when it plays first", () => {
    const tl = doc([track("t", [video("face", 0, 60), video("screen", 60, 120)])]);
    const r = applyLayout(tl, "Main", { clip_ids: ["face", "screen"], layout: "circle", focus: new Map([["face", { x: 0.5, y: 0.4, size: 0.3 }]]) });
    valid(r.timeline);
    const at = (id: string) => ops.locateClip(main(r.timeline), id)!;
    expect(at("face").trackIndex).toBeGreaterThan(at("screen").trackIndex);
    expect([at("face").clip.from, at("screen").clip.from]).toEqual([0, 0]);
    expect(at("screen").clip.mask).toBeUndefined();
    expect(at("face").clip.mask?.shape).toBe("circle");
  });

  it("clips that already play together keep their times", () => {
    const tl = doc([track("t", [video("a", 0)]), track("u", [video("b", 30)])]);
    const r = applyLayout(tl, "Main", { clip_ids: ["a", "b"], layout: "right" });
    expect(clipOf(r.timeline, "b").from).toBe(30);
    expect(main(r.timeline).tracks).toHaveLength(2);
  });

  it("refuses what can't be placed, and says why", () => {
    const text = { id: "t1", type: "text", from: 0, durationInFrames: 10, text: "x", style: { fontFamily: "Inter", fontSize: 10, fontWeight: 400, color: "#fff", align: "center" } } as Clip;
    const tl = doc([track("t", [video("a", 0)], { locked: true }), track("x", [text], { kind: "text" })]);
    expect(() => applyLayout(tl, "Main", { clip_ids: ["a"], layout: "left" })).toThrow(/locked/);
    expect(() => applyLayout(tl, "Main", { clip_ids: ["t1"], layout: "left" })).toThrow(/text clip/);
    expect(() => applyLayout(tl, "Main", { clip_ids: ["a"], layout: "middle" as never })).toThrow(/layout must be/);
  });
});

describe("cropping, masking and covering", () => {
  const tl = doc([track("t", [video("a", 0)])]);
  const run = (from: Timeline, input: object) => {
    const r = editFrame(from, "Main", { clip_id: "a", ...input });
    valid(r.timeline);
    return r.timeline;
  };

  it("crops a side at a time, fills the frame and goes back", () => {
    const left = run(tl, { action: "crop", left: 0.2 });
    const both = run(left, { action: "crop", bottom: 0.1, fill: true });
    expect(clipOf(both, "a").crop).toEqual({ left: 0.2, bottom: 0.1 });
    const b = onScreen(both, "a");
    expect(b.x).toBeLessThanOrEqual(0.1);
    expect(b.y).toBeLessThanOrEqual(0.1);
    expect(b.x + b.width).toBeGreaterThanOrEqual(1919.9);
    expect(b.y + b.height).toBeGreaterThanOrEqual(1079.9);
    expect(clipOf(run(both, { action: "crop", reset: true }), "a").crop).toBeUndefined();
  });

  it("fills the frame also turned", () => {
    const turned = ops.updateClip(run(tl, { action: "crop", left: 0.4, top: 0.2 }), "Main", "a", { transform: { x: 960, y: 540, scale: 1, rotation: 90 } });
    const t = resolveTransform(clipOf(fillFrame(turned, "Main", "a"), "a").transform, 0, main(tl));
    // The middle of what is left lands in the middle of the frame.
    const dx = (0.7 - 0.5) * 1920 * t.scale;
    const dy = (0.6 - 0.5) * 1080 * t.scale;
    expect(t.x - dy).toBeCloseTo(960, 0);
    expect(t.y + dx).toBeCloseTo(540, 0);
  });

  it("changes the shape and keeps the place, the softness and the edge", () => {
    let d = run(tl, { action: "mask", shape: "circle", x: 0.3, feather: 0.2, border: { width: 0.05 } });
    expect(clipOf(d, "a").mask).toEqual({ shape: "circle", x: 0.3, y: 0.5, width: 0.8, feather: 0.2, border: { width: 0.05, color: "#ffffff" } });
    d = run(d, { action: "mask", shape: "line", rotation: 10 });
    expect(clipOf(d, "a").mask).toEqual({ shape: "line", x: 0.3, y: 0.5, feather: 0.2, rotation: 10, border: { width: 0.05, color: "#ffffff" } });
    d = run(d, { action: "mask", invert: true, border: null });
    expect(clipOf(d, "a").mask).toEqual({ shape: "line", x: 0.3, y: 0.5, feather: 0.2, rotation: 10, invert: true });
    expect(clipOf(run(d, { action: "mask", shape: "none" }), "a").mask).toBeUndefined();
  });

  it("covers several areas and uncovers one, whatever other effects there are", () => {
    let d = ops.updateClip(tl, "Main", "a", { effects: [{ kind: "blur", amount: 2 }] });
    d = run(d, { action: "cover", x: 0.2 });
    d = run(d, { action: "cover", shape: "circle", color: "#112233" });
    d = run(d, { action: "cover", index: 0, width: 0.5 });
    expect(coversOf(clipOf(d, "a")).map((c) => [c.index, c.cover.mode, c.cover.width])).toEqual([[1, "blur", 0.5], [2, "color", 0.35]]);
    d = run(d, { action: "uncover", index: 0 });
    expect(clipOf(d, "a").effects?.map((e) => e.kind)).toEqual(["blur", "cover"]);
    expect(clipOf(run(d, { action: "uncover" }), "a").effects).toEqual([{ kind: "blur", amount: 2 }]);
    expect(() => run(d, { action: "uncover", index: 4 })).toThrow(/covered areas/);
    expect(() => run(d, { action: "cover", x: "left" })).toThrow(/must be a number/);
  });
});

describe("dragging over the video", () => {
  const keys = (a: number, b: number) => ({ keyframes: [{ frame: 0, value: a }, { frame: 50, value: b }] });
  it("moves the keyframe under the playhead and keeps the animation", () => {
    const tl = doc([track("t", [video("a", 0, 100, "wide", { transform: { x: keys(100, 900), y: 540, scale: 1, rotation: 0 }, mask: { shape: "circle", x: keys(0.1, 0.9), y: 0.5 } })])]);
    const a = clipOf(dragFrame(tl, "Main", "a", "transform", { x: 500, y: 300 }, 50), "a");
    expect(a.transform?.x).toEqual({ keyframes: [{ frame: 0, value: 100 }, { frame: 50, value: 500 }] });
    expect(a.transform?.y).toBe(300);
    const m = clipOf(dragFrame(tl, "Main", "a", "mask", { x: 0.4 }, 25), "a").mask;
    expect(m?.x).toEqual({ keyframes: [{ frame: 0, value: 0.1 }, { frame: 25, value: 0.4, easing: "ease-in-out" }, { frame: 50, value: 0.9 }] });
    valid(dragFrame(tl, "Main", "a", "mask", { x: 0.4 }, 25));
  });

  it("moving a clip that zooms leaves its zoom alone", () => {
    const tl = doc([track("t", [video("a", 20, 100, "wide", { transform: { x: keys(100, 900), y: 540, scale: keys(1, 2), rotation: 0 } })])]);
    const a = clipOf(dragTransform(tl, "Main", "a", { x: 700, y: 540, scale: 1.5, rotation: 0 }, 45), "a");
    expect(a.transform?.scale).toEqual(keys(1, 2));
    expect(a.transform?.y).toBe(540);
    expect(a.transform?.x).toEqual({ keyframes: [{ frame: 0, value: 100 }, { frame: 25, value: 700, easing: "ease-in-out" }, { frame: 50, value: 900 }] });
  });

  it("a crop dragged back to the edges is no crop", () => {
    const tl = doc([track("t", [video("a", 0, 100, "wide", { crop: { left: 0.2 } })])]);
    expect(clipOf(dragFrame(tl, "Main", "a", "crop", { left: 0 }, 0), "a").crop).toBeUndefined();
  });

  it("only moves a covered area that is there", () => {
    const tl = editFrame(doc([track("t", [video("a", 0)])]), "Main", { action: "cover", clip_id: "a" }).timeline;
    expect(coversOf(clipOf(dragFrame(tl, "Main", "a", { cover: 0 }, { x: 0.1, y: 0.2 }, 0), "a"))[0].cover).toMatchObject({ x: 0.1, y: 0.2 });
    expect(dragFrame(tl, "Main", "a", { cover: 3 }, { x: 0.1 }, 0)).toBe(tl);
  });
});

describe("keyframes through the timeline's own edits", () => {
  const animated = video("a", 0, 100, "wide", {
    crop: { left: { keyframes: [{ frame: 0, value: 0 }, { frame: 80, value: 0.4 }] } },
    mask: { shape: "circle", x: { keyframes: [{ frame: 10, value: 0.2 }, { frame: 90, value: 0.8 }] }, y: 0.5 },
    effects: [{ kind: "cover", shape: "rect", mode: "blur", amount: 0.4, x: { keyframes: [{ frame: 20, value: 0 }, { frame: 60, value: 1 }] }, y: 0.5, width: 0.2, height: 0.2 }],
  });
  const tl = doc([track("t", [animated])]);
  /** The crop, the mask and the covered area as they are at a frame. */
  const numbers = (clip: Clip, frame: number) => [resolveCrop(clip.crop, frame), resolveMask(clip.mask, frame), coversOf(clip).map((c) => resolveCover(c.cover, frame))];

  it("lists them, adds them and takes them away by path", () => {
    expect(ops.keyframedPaths(animated)).toEqual(["crop.left", "mask.x", "effects.0.x"]);
    const added = ops.addKeyframe(ops.addKeyframe(tl, "Main", "a", "mask.width", 30, 0.5), "Main", "a", "effects.0.width", 30, 0.5);
    valid(added);
    expect(ops.keyframeFrames(clipOf(added, "a")).find((k) => k.frame === 30)?.paths.sort()).toEqual(["effects.0.width", "mask.width"]);
    expect(ops.keyframedPaths(clipOf(ops.removeKeyframes(added, "Main", "a", 30), "a"))).toEqual(["crop.left", "mask.x", "effects.0.x"]);
  });

  it("a split leaves what hides something where it was, on both sides", () => {
    const split = ops.splitClip(tl, "Main", "a", 40);
    valid(split.timeline);
    const right = clipOf(split.timeline, split.newClipId!);
    for (const frame of [0, 10, 25, 59]) expect(numbers(right, frame)).toEqual(numbers(animated, 40 + frame));
    for (const frame of [0, 20, 39]) expect(numbers(clipOf(split.timeline, "a"), frame)).toEqual(numbers(animated, frame));
  });

  it("a frozen frame stays covered, masked and fitted as it was", () => {
    const still: Asset = { id: "still", kind: "image", src: "media/s.png", name: "s", width: 3840, height: 2160 };
    const r = ops.freezeFrame(tl, "Main", "a", 40, still, 30);
    valid(r.timeline);
    const hold = clipOf(r.timeline, r.holdClipId!);
    expect(hold).toMatchObject({ fit: "contain", crop: { left: resolveCrop(animated.crop, 40)!.left }, mask: { x: resolveMask(animated.mask, 40)!.x }, effects: [{ kind: "cover", x: 0.5 }] });
  });

  it("another speed moves them with the picture", () => {
    const fast = ops.setClipSpeed(tl, "Main", "a", 2);
    expect(ops.getAnimatable(clipOf(fast, "a"), "effects.0.x")).toMatchObject({ keyframes: [{ frame: 10 }, { frame: 30 }] });
  });
});

describe("the document", () => {
  const errors = (over: object) => {
    const r = validateTimeline(doc([track("t", [video("a", 0, 100, "wide", over)])]));
    return r.ok ? "" : r.errors.join("\n");
  };
  it("refuses what would show nothing or can't be drawn", () => {
    expect(errors({ crop: { left: 0.6, right: 0.5 } })).toMatch(/under 1/);
    expect(errors({ crop: { left: -0.1 } })).toMatch(/crop\.left/);
    expect(errors({ mask: { shape: "star", x: 0, y: 0 } })).toMatch(/mask\.shape/);
    expect(errors({ mask: { shape: "circle", x: 0.5 } })).toMatch(/mask\.y/);
    expect(errors({ effects: [{ kind: "cover", shape: "rect", mode: "blur", amount: 0.4, x: 0, y: 0, width: 1 }] })).toMatch(/height/);
    const title = { id: "x", type: "text", from: 0, durationInFrames: 10, text: "x", style: { fontFamily: "Inter", fontSize: 10, fontWeight: 400, color: "#fff", align: "center" }, mask: { shape: "circle", x: 0.5, y: 0.5 } } as Clip;
    const r = validateTimeline(doc([track("x", [title], { kind: "text" })]));
    expect(r.ok ? "" : r.errors.join()).toMatch(/only video, image and scene clips have a mask/);
  });

  it("says what depends on what the file shows, for whoever replaces the file", () => {
    const tl = editFrame(editFrame(doc([track("t", [video("a", 0, 100, "wide", { effects: [{ kind: "blur", amount: 1 }] })])]), "Main", { action: "cover", clip_id: "a" }).timeline, "Main", { action: "mask", shape: "circle", clip_id: "a" }).timeline;
    expect(contentFields(clipOf(tl, "a"))).toEqual({ crop: false, mask: true, covers: 1 });
    const bare = withoutContentFields(clipOf(tl, "a"));
    expect(contentFields(bare)).toEqual({ crop: false, mask: false, covers: 0 });
    expect(bare.effects).toEqual([{ kind: "blur", amount: 1 }]);
    expect(contentFields(withoutContentFields(clipOf(tl, "a"), { mask: true })).covers).toBe(1);
  });
});
