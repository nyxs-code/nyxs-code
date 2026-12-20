import { describe, expect, it } from "vitest";
import { addTextBehind, canGoBehind, editCutout, putBehind } from "../cutoutEdits";
import { replaceClips } from "../replaceClip";
import * as ops from "../timelineOps";
import { clipEnd, cutoutNeeds, peopleUnder, sourceSecs, validateTimeline, type Asset, type Clip, type Composition, type TextClip, type Timeline, type Track, type VideoClip } from "../timelineSchema";

const FILM: Asset = { id: "film", kind: "video", src: "media/f.mp4", name: "f.mp4", durationInFrames: 900, fps: 30, width: 1920, height: 1080 };
const BEACH: Asset = { id: "beach", kind: "video", src: "media/b.mp4", name: "b.mp4", durationInFrames: 60, fps: 30, width: 1920, height: 1080 };
const PHOTO: Asset = { id: "photo", kind: "image", src: "media/p.png", name: "p.png", width: 800, height: 800 };
const SONG: Asset = { id: "song", kind: "audio", src: "media/s.mp3", name: "s.mp3", durationInFrames: 900, fps: 30 };
const video = (id: string, from: number, d = 100, over: object = {}) => ({ id, type: "video", assetId: "film", from, durationInFrames: d, trimStart: 0, ...over }) as VideoClip;
const text = (id: string, from: number, d = 50, over: object = {}) => ({ id, type: "text", from, durationInFrames: d, text: "Hi", style: { fontFamily: "Inter", fontSize: 80, color: "#fff" }, ...over }) as TextClip;
const track = (id: string, kind: Track["kind"], clips: Clip[], over: Partial<Track> = {}): Track => ({ id, name: id, kind, clips, ...over });
const doc = (...tracks: Track[]): Timeline => ({
  version: 1,
  assets: [FILM, BEACH, PHOTO, SONG],
  compositions: [{ id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 300, background: "#000000", tracks, markers: [] }],
});
const main = (tl: Timeline) => ops.getComposition(tl, "Main") as Composition;
const clipOf = (tl: Timeline, id: string) => ops.locateClip(main(tl), id)!.clip;
const valid = (tl: Timeline) => {
  const r = validateTimeline(tl);
  expect(r.ok ? [] : r.errors).toEqual([]);
  expect(ops.timelineProblems(tl)).toEqual([]);
};
const spans = (tl: Timeline) => cutoutNeeds(main(tl)).map((n) => [n.clip.id, n.from, n.to]);

describe("taking out the background", () => {
  it("changes what goes behind and gives the background back as it was", () => {
    const tl = doc(track("v", "video", [video("a", 0)]));
    const blur = editCutout(tl, "Main", { action: "remove", clip_id: "a", blur: 0.8 });
    valid(blur.timeline);
    expect(clipOf(blur.timeline, "a")).toMatchObject({ cutout: { behind: "blur", blur: 0.8 } });
    const color = editCutout(blur.timeline, "Main", { action: "remove", clip_id: "a", color: "#ff0000" });
    expect(clipOf(color.timeline, "a")).toMatchObject({ cutout: { behind: "color", color: "#ff0000", blur: 0.8 } });
    const back = editCutout(color.timeline, "Main", { action: "restore", clip_id: "a" });
    expect(clipOf(back.timeline, "a")).toEqual(video("a", 0));
  });

  it("puts a picture or a video under the clip, for no longer than either lasts", () => {
    const tl = doc(track("v", "video", [video("a", 20)]));
    const photo = putBehind(tl, "Main", "a", PHOTO);
    valid(photo.timeline);
    expect(main(photo.timeline).tracks.map((t) => t.clips.map((c) => c.id))).toEqual([[photo.behindId], ["a"]]);
    expect(clipOf(photo.timeline, photo.behindId)).toMatchObject({ type: "image", from: 20, durationInFrames: 100, fit: "cover" });
    const beach = editCutout(tl, "Main", { action: "remove", clip_id: "a", asset_id: "beach" });
    valid(beach.timeline);
    expect(clipOf(beach.timeline, beach.clipIds![1])).toMatchObject({ type: "video", durationInFrames: 60, volume: 0 });
    expect(clipOf(beach.timeline, "a")).toMatchObject({ cutout: { behind: "none" } });
    expect(() => editCutout(tl, "Main", { action: "remove", clip_id: "a", asset_id: "song" })).toThrow(/only a video or a picture/);
  });

  it("says no to what has no people to cut out, and to a locked track", () => {
    const tl = doc(track("v", "video", [video("a", 0)], { locked: true }), track("t", "text", [text("x", 0)]));
    expect(() => editCutout(tl, "Main", { action: "remove", clip_id: "x" })).toThrow(/only a video or a photo/);
    expect(() => editCutout(tl, "Main", { action: "remove", clip_id: "a" })).toThrow(/locked/);
    expect(() => editCutout(tl, "Main", { action: "erase", clip_id: "a" })).toThrow(/action must be/);
    expect(validateTimeline(doc(track("t", "text", [{ ...text("x", 0), cutout: { behind: "none" } } as Clip]))).ok).toBe(false);
    expect(validateTimeline(doc(track("v", "video", [video("a", 0, 100, { cutout: { behind: "blur", blur: 2 } })]))).ok).toBe(false);
    expect(validateTimeline(doc(track("v", "video", [video("a", 0, 100, { behindPeople: true })]))).ok).toBe(false);
  });

  it("stays when the clip is cut, gets another file or its blur moves", () => {
    const cutout = { behind: "blur", blur: 0.5 };
    const tl = doc(track("v", "video", [video("a", 0, 100, { cutout })]));
    const cut = ops.splitClip(tl, "Main", "a", 40).timeline;
    expect(main(cut).tracks[0].clips.map((c) => (c as VideoClip).cutout)).toEqual([cutout, cutout]);
    const other = replaceClips(tl, "Main", ["a"], "photo").timeline;
    valid(other);
    expect(clipOf(other, "a")).toMatchObject({ type: "image", cutout });
  });
});

describe("a text behind the people", () => {
  it("is a big title on its own track right over the clip, as long as it", () => {
    const tl = doc(track("v", "video", [video("a", 30)]), track("top", "video", [video("b", 0, 200)]));
    const made = addTextBehind(tl, "Main", "a", "VERANO");
    valid(made.timeline);
    expect(main(made.timeline).tracks.map((t) => t.kind)).toEqual(["video", "text", "video"]);
    const title = clipOf(made.timeline, made.textId) as TextClip;
    expect(title).toMatchObject({ from: 30, durationInFrames: 100, behindPeople: true });
    expect(peopleUnder(main(made.timeline), title).map((n) => n.clip.id)).toEqual(["a"]);
  });

  it("uses a track of texts with room, and never one over another video", () => {
    const free = doc(track("v", "video", [video("a", 0)]), track("t", "text", [text("x", 150)]));
    expect(main(addTextBehind(free, "Main", "a", "HI").timeline).tracks).toHaveLength(2);
    const taken = doc(track("v", "video", [video("a", 0)]), track("t", "text", [text("x", 50)]));
    expect(main(addTextBehind(taken, "Main", "a", "HI").timeline).tracks).toHaveLength(3);
    const over = doc(track("v", "video", [video("a", 0)]), track("w", "video", [video("b", 0)]), track("t", "text", []));
    expect(main(addTextBehind(over, "Main", "a", "HI").timeline).tracks.map((t) => t.clips.length)).toEqual([1, 1, 1, 0]);
  });

  it("goes behind and comes to the front with its own switch", () => {
    const tl = doc(track("v", "video", [video("a", 0)]), track("t", "text", [text("x", 10), text("alone", 200)]));
    expect(canGoBehind(main(tl), clipOf(tl, "x"))).toBe(true);
    expect(() => editCutout(tl, "Main", { action: "text_behind", clip_id: "alone" })).toThrow(/no video or photo/);
    const behind = editCutout(tl, "Main", { action: "text_behind", clip_id: "x" }).timeline;
    expect(spans(behind)).toEqual([["a", 10, 60]]);
    const front = editCutout(behind, "Main", { action: "text_behind", clip_id: "x", on: false }).timeline;
    expect(clipOf(front, "x")).toEqual(text("x", 10));
  });
});

describe("what needs the people apart", () => {
  const fade = { transitionIn: { kind: "fade", durationInFrames: 12 } };

  it("counts the frames a clip stays under the next one's transition", () => {
    const cutout = { behind: "none" };
    expect(spans(doc(track("v", "video", [video("a", 0, 100, { cutout }), video("b", 100, 100, fade)])))).toEqual([["a", 0, 112]]);
    expect(spans(doc(track("v", "video", [video("a", 0, 100, { cutout }), video("b", 110, 100, fade)])))).toEqual([["a", 0, 100]]);
    expect(spans(doc(track("v", "video", [video("a", 0, 100, { cutout })], { hidden: true })))).toEqual([]);
  });

  it("asks a text for only the stretch it covers, of the nearest track with a picture", () => {
    const tl = doc(track("low", "video", [video("z", 0, 300)]), track("v", "video", [video("a", 0), video("b", 100)]), track("off", "video", [video("h", 0)], { hidden: true }), track("t", "text", [text("x", 80, 50, { behindPeople: true })]));
    expect(spans(tl)).toEqual([["a", 80, 100], ["b", 0, 30]]);
  });

  it("knows the second of the file at a frame, also with another speed", () => {
    expect(sourceSecs(video("a", 0, 100, { trimStart: 30, playbackRate: 2 }), 60, 30)).toBeCloseTo(5);
    const curve = { points: [{ frame: 0, speed: 1 }, { frame: 100, speed: 3 }] };
    const ramp = video("a", 0, 100, { speedCurve: curve });
    expect(sourceSecs(ramp, 0, 30)).toBe(0);
    expect(sourceSecs(ramp, clipEnd(ramp), 30)).toBeGreaterThan(100 / 30);
  });
});
