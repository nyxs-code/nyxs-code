import { describe, expect, it } from "vitest";
import { canReplace, clipsWithSameFile, closeGapAfter, replaceClips, slowToFill } from "../replaceClip";
import { validateTimeline, type Asset, type Clip, type Composition, type Timeline, type Track, type VideoClip } from "../timelineSchema";

const FPS = 30;
const asset = (id: string, kind: Asset["kind"], seconds = 0, extra: Partial<Asset> = {}): Asset => ({
  id,
  kind,
  src: `media/${id}`,
  name: id,
  ...(seconds ? { durationInFrames: seconds * FPS, fps: FPS } : {}),
  ...(kind === "audio" ? {} : { width: 1920, height: 1080 }),
  ...extra,
});
const assets = [
  asset("lake", "video", 31),
  asset("beach", "video", 24),
  asset("street", "video", 8),
  asset("tiny", "video", 3),
  asset("phone", "video", 20, { width: 1080, height: 1920 }),
  asset("lake-graded", "video", 31),
  asset("photo", "image"),
  asset("voice", "audio", 40),
  asset("jingle", "audio", 2),
];

const lake = (extra: Partial<VideoClip> = {}): VideoClip => ({ id: "v", type: "video", assetId: "lake", name: "lake", from: 300, durationInFrames: 360, trimStart: 90, ...extra });

function doc(clips: Clip[], more: Track[] = [], track: Partial<Track> = {}): Timeline {
  const comp: Composition = {
    id: "Main",
    name: "Main",
    width: 1920,
    height: 1080,
    fps: FPS,
    durationInFrames: 2000,
    background: "#000",
    markers: [],
    tracks: [{ id: "t", name: "Video", kind: "video", clips, ...track }, ...more],
  };
  return { version: 1, assets, compositions: [comp] };
}
const clipOf = (tl: Timeline, id = "v") => tl.compositions[0].tracks.flatMap((t) => t.clips).find((c) => c.id === id) as Clip;

/** Replaces and checks that what comes out is a document the editor opens. */
function replace(tl: Timeline, to: string, ids: string[] = ["v"], opts?: { start?: number }) {
  const r = replaceClips(tl, "Main", ids, to, opts);
  expect(validateTimeline(r.timeline)).toMatchObject({ ok: true });
  return r;
}

describe("replaceClips", () => {
  it("keeps the clip's place, length, look and movement", () => {
    const clip = lake({
      transform: { x: { keyframes: [{ frame: 0, value: 900 }, { frame: 300, value: 1000 }] }, y: 540, scale: 1.2, rotation: 0 },
      opacity: 0.8,
      effects: [{ kind: "sepia", amount: 0.2 }],
      transitionIn: { kind: "fade", durationInFrames: 15 },
      volume: 0.4,
      playbackRate: 1.5,
    });
    const r = replace(doc([clip]), "beach");
    expect(clipOf(r.timeline)).toEqual({ ...clip, assetId: "beach", name: "beach", trimStart: 0 });
    expect(r.notes[0]).toMatchObject({ missingFrames: 0, shape: null, lost: [], oldSound: [], oldCaptions: false });
  });

  it("keeps a name the user gave and changes one that was the file's", () => {
    expect(clipOf(replace(doc([lake({ name: "Opening" })]), "beach").timeline).name).toBe("Opening");
    expect(clipOf(replace(doc([lake({ name: undefined })]), "beach").timeline).name).toBeUndefined();
  });

  it("starts at the beginning, at the same point of a version as long, or where it's told", () => {
    expect(clipOf(replace(doc([lake()]), "beach").timeline)).toMatchObject({ trimStart: 0 });
    expect(clipOf(replace(doc([lake()]), "lake-graded").timeline)).toMatchObject({ trimStart: 90 });
    expect(clipOf(replace(doc([lake()]), "beach", ["v"], { start: 120 }).timeline)).toMatchObject({ trimStart: 120, durationInFrames: 360 });
  });

  it("gets shorter with a shorter file, moves nothing and says how to fill the place", () => {
    const next = lake({ id: "next", from: 660, trimStart: 0 });
    const r = replace(doc([lake(), next]), "street");
    expect(clipOf(r.timeline)).toMatchObject({ from: 300, durationInFrames: 240 });
    expect(clipOf(r.timeline, "next")).toBe(next);
    expect(r.notes[0]).toMatchObject({ wantedFrames: 360, missingFrames: 120, fillRate: 0.66, canClose: true });
  });

  it("doesn't offer a speed under half, nor to close a gap with nothing after it", () => {
    expect(replace(doc([lake()]), "tiny").notes[0]).toMatchObject({ missingFrames: 270, fillRate: null, canClose: false });
  });

  it("cuts the end off a speed curve and says so, without offering to change it", () => {
    const curve = { points: [{ frame: 0, speed: 0.5 }, { frame: 359, speed: 2 }] };
    const r = replace(doc([lake({ speedCurve: curve })]), "street");
    const after = clipOf(r.timeline) as VideoClip;
    expect(after.durationInFrames).toBeLessThan(360);
    expect(after.speedCurve!.points[0]).toEqual({ frame: 0, speed: 0.5 });
    // The same speed at the same frame as before.
    const last = after.speedCurve!.points.at(-1)!;
    expect(last.speed).toBeCloseTo(0.5 + (1.5 * last.frame) / 359, 5);
    expect(r.notes[0]).toMatchObject({ curveCut: true, fillRate: null });
  });

  it("keeps a transition and fades inside a clip that got shorter", () => {
    const video = replace(doc([lake({ transitionIn: { kind: "fade", durationInFrames: 120 } })]), "tiny");
    expect(clipOf(video.timeline).transitionIn?.durationInFrames).toBe(90);
    const sound: Clip = { id: "v", type: "audio", assetId: "voice", from: 0, durationInFrames: 300, trimStart: 0, fadeIn: 60, fadeOut: 90 };
    const r = replace(doc([], [{ id: "a", name: "A", kind: "audio", clips: [sound] }]), "jingle");
    expect(clipOf(r.timeline)).toMatchObject({ durationInFrames: 60, fadeIn: 24, fadeOut: 36 });
  });

  it("tells when the new file has another shape, as it shows, unless the old one already had", () => {
    expect(replace(doc([lake()]), "phone").notes[0].shape).toEqual({ fills: false, at: "sides" });
    expect(replace(doc([lake({ fit: "cover" })]), "phone").notes[0].shape).toEqual({ fills: true, at: "top-bottom" });
    expect(replace(doc([lake({ fit: "fill" })]), "phone").notes[0].shape).toBeNull();
    const vertical = (clip: Clip) => {
      const tl = doc([clip]);
      tl.compositions[0] = { ...tl.compositions[0], width: 1080, height: 1920 };
      return tl;
    };
    expect(replace(vertical(lake()), "beach").notes[0].shape).toBeNull();
    const phone = lake({ assetId: "phone", trimStart: 0 });
    expect(replace(vertical(phone), "beach").notes[0].shape).toEqual({ fills: false, at: "top-bottom" });
    expect(replace(vertical({ ...phone, fit: "cover" }), "beach").notes[0].shape).toEqual({ fills: true, at: "sides" });
  });

  it("turns a video into a picture and back, and says what is lost", () => {
    // Whole, as the video was: an image on its own would fill the frame.
    const still = replace(doc([lake({ playbackRate: 2, pan: 0.5 })]), "photo");
    expect(clipOf(still.timeline)).toEqual({ id: "v", type: "image", assetId: "photo", name: "photo", from: 300, durationInFrames: 360, fit: "contain" });
    expect(still.notes[0].lost).toEqual(["sound", "speed"]);
    const kenBurns = { fromScale: 1, toScale: 1.2, fromX: 0, toX: 0, fromY: 0, toY: 0 };
    const back = replace(doc([{ id: "v", type: "image", assetId: "photo", from: 0, durationInFrames: 90, kenBurns }]), "beach");
    expect(clipOf(back.timeline)).toEqual({ id: "v", type: "video", assetId: "beach", from: 0, durationInFrames: 90, trimStart: 0, fit: "cover" });
    expect(back.notes[0].lost).toEqual(["zoom"]);
  });

  it("puts a video's sound on an audio clip, and refuses what doesn't fit or is locked", () => {
    const sound: Clip = { id: "v", type: "audio", assetId: "voice", from: 0, durationInFrames: 300, trimStart: 0, volume: 0.5 };
    const audio: Track = { id: "a", name: "A", kind: "audio", clips: [sound] };
    expect(clipOf(replace(doc([], [audio]), "beach").timeline)).toMatchObject({ type: "audio", assetId: "beach", volume: 0.5 });
    const same = doc([], [audio]);
    expect(replaceClips(same, "Main", ["v"], "photo").timeline).toBe(same);
    const locked = doc([lake()], [], { locked: true });
    expect(replaceClips(locked, "Main", ["v"], "beach")).toEqual({ timeline: locked, notes: [] });
    const title: Clip = { id: "x", type: "text", from: 0, durationInFrames: 30, text: "Hi", style: { fontFamily: "Inter", fontSize: 40, fontWeight: 700, color: "#fff", align: "left" } };
    expect(canReplace({ kind: "text" }, title, "video")).toBe(false);
    expect(canReplace({ kind: "video" }, lake(), "font")).toBe(false);
  });

  it("changes every clip cut from one file, each at its own place in the new one", () => {
    const tl = doc([lake({ id: "a", from: 0, durationInFrames: 60, trimStart: 30 }), lake({ id: "b", from: 60, durationInFrames: 60, trimStart: 800 }), lake({ id: "c", from: 120, assetId: "street", trimStart: 0, durationInFrames: 60 })]);
    expect(clipsWithSameFile(tl.compositions[0], "a")).toEqual(["b"]);
    const r = replace(tl, "beach", ["a", "b"]);
    expect(clipOf(r.timeline, "a")).toMatchObject({ assetId: "beach", trimStart: 30 });
    // The new file ends before: the last moment of it that is long enough.
    expect(clipOf(r.timeline, "b")).toMatchObject({ assetId: "beach", trimStart: 660 });
    expect(clipOf(r.timeline, "c")).toMatchObject({ assetId: "street" });
  });

  it("tells when the detached sound and the captions are still the old file's", () => {
    const sound: Clip = { id: "s", type: "audio", assetId: "lake", from: 300, durationInFrames: 360, trimStart: 90 };
    const captions: Clip = { id: "cap", type: "captions", from: 300, durationInFrames: 360, captions: [], mode: "line", style: { fontFamily: "Inter", fontSize: 40, fontWeight: 700, color: "#fff", align: "center" } };
    const tl = doc([lake({ volume: 0 })], [{ id: "a", name: "A", kind: "audio", clips: [sound] }, { id: "x", name: "X", kind: "text", clips: [captions] }]);
    expect(replace(tl, "beach").notes[0]).toMatchObject({ oldSound: ["s"], oldCaptions: true });
    expect(replace(tl, "beach", ["v", "s"]).notes.map((n) => n.oldSound)).toEqual([[], []]);
  });

  it("keeps a clean voice clean, and asks to measure the volume that was the old file's", () => {
    const r = replace(doc([lake({ sound: { clean: 0.85, gainDb: 6 } })]), "beach");
    expect(clipOf(r.timeline)).toMatchObject({ sound: { clean: 0.85 } });
    expect(r.notes[0].leveled).toBe(true);
    expect(clipOf(replace(doc([lake({ sound: { gainDb: 6 } })]), "beach").timeline)).not.toHaveProperty("sound");
    expect(replace(doc([lake({ sound: { clean: 0.85 } })]), "beach").notes[0].leveled).toBe(false);
    expect(clipOf(replace(doc([lake({ sound: { clean: 0.85, gainDb: 6 } })]), "photo").timeline)).not.toHaveProperty("sound");
  });

  it("keeps the covered areas, and says there are", () => {
    const cover = { kind: "cover", shape: "rect", mode: "blur", amount: 1, x: 0.5, y: 0.5, width: 0.2, height: 0.1 } as const;
    const r = replace(doc([lake({ effects: [cover] })]), "beach");
    expect(clipOf(r.timeline).effects).toEqual([cover]);
    expect(r.notes[0].covers).toBe(1);
  });

  it("keeps what it doesn't know about a clip", () => {
    const clip = { ...lake(), somethingNew: { a: 1 } } as VideoClip;
    expect(clipOf(replaceClips(doc([clip]), "Main", ["v"], "beach").timeline)).toMatchObject({ somethingNew: { a: 1 } });
  });
});

describe("filling the place", () => {
  const next = lake({ id: "next", from: 660, trimStart: 0 });
  const music: Clip = { id: "m", type: "audio", assetId: "voice", from: 0, durationInFrames: 900, trimStart: 0 };
  const short = () => replace(doc([lake(), next], [{ id: "a", name: "A", kind: "audio", clips: [music] }]), "street").timeline;

  it("slows the clip down to its old length", () => {
    const tl = slowToFill(short(), "Main", "v", 360);
    expect(clipOf(tl)).toMatchObject({ from: 300, durationInFrames: 360, playbackRate: 0.66 });
    expect(validateTimeline(tl)).toMatchObject({ ok: true });
  });

  it("doesn't slow it down over a clip that took the place", () => {
    const tl = short();
    const track = tl.compositions[0].tracks[0];
    track.clips = [track.clips[0], lake({ id: "in", from: 560, durationInFrames: 30, trimStart: 0 }), track.clips[1]];
    expect(slowToFill(tl, "Main", "v", 360)).toBe(tl);
  });

  it("closes the gap on its track only", () => {
    const tl = closeGapAfter(short(), "Main", "v", 120);
    expect(clipOf(tl, "next").from).toBe(540);
    expect(clipOf(tl, "m").from).toBe(0);
    expect(closeGapAfter(tl, "Main", "v", 120)).toBe(tl);
  });
});
