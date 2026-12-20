import { describe, expect, it } from "vitest";
import { emptyTimeline, type Timeline } from "@/lib/video/timelineSchema";
import {
  applyReframe,
  centerAt,
  changeFormat,
  cropAt,
  mainFace,
  planReframe,
  trackOf,
  REFRAME_DEFAULTS,
  type ReframeAnalysis,
  type ReframeSample,
} from "@/lib/video/reframe";

const box = (x: number, y: number, w = 200, h = 200, score = 0.9) => ({ x, y, w, h, score });

function footage(): Timeline {
  const t = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });
  t.assets.push({ id: "a", kind: "video", src: "media/a.mp4", name: "a.mp4", durationInFrames: 300, fps: 30, width: 1920, height: 1080 });
  t.compositions[0].tracks = [
    { id: "v", name: "Video", kind: "video", clips: [{ id: "vc", type: "video", assetId: "a", from: 0, durationInFrames: 300, trimStart: 0 }] },
  ];
  return t;
}

/** A sample every 250 ms, with a face moving from x 300 to 1300. */
function analysis(faces = true, motion = false): ReframeAnalysis {
  const frames: ReframeSample[] = [];
  for (let i = 0; i < 24; i++) {
    const x = 300 + i * (1000 / 23);
    frames.push({ ms: i * 250, faces: faces ? [box(x, 300)] : [], motion: motion ? box(x, 300) : null });
  }
  return { width: 1920, height: 1080, sampleFps: 4, fromMs: 0, toMs: 6000, frames };
}

describe("mainFace", () => {
  it("takes the largest face that passes the score", () => {
    expect(mainFace({ ms: 0, faces: [box(0, 0, 100, 100), box(500, 0, 300, 300), box(900, 0, 100, 100, 0.5)] })).toMatchObject({ x: 500, w: 300 });
  });

  it("is null without faces", () => {
    expect(mainFace({ ms: 0, faces: [] })).toBeNull();
  });
});

describe("trackOf", () => {
  it("follows the face when there is one", () => {
    const track = trackOf(analysis(), "face", 500);
    expect(track.followed).toBe("face");
    expect(track.points.length).toBe(24);
  });

  it("falls back to the subject, then to the center, and says so", () => {
    expect(trackOf(analysis(false, true), "face", 500).followed).toBe("subject");
    const none = trackOf(analysis(false, false), "face", 500);
    expect(none.followed).toBe("center");
    expect(none.points).toEqual([]);
  });

  it("smooths with a fixed window: the same input gives the same points", () => {
    const a = trackOf(analysis(), "face", 500);
    const b = trackOf(analysis(), "face", 500);
    expect(a.points).toEqual(b.points);
    // A wider window moves less between neighbours than a narrow one.
    const wide = trackOf(analysis(), "face", 2000);
    const maxStep = (p: typeof a.points) => Math.max(...p.slice(1).map((x, i) => Math.abs(x.cx - p[i].cx)));
    expect(maxStep(wide.points)).toBeLessThan(maxStep(a.points));
  });
});

describe("centerAt", () => {
  it("interpolates between samples and holds the ends", () => {
    const track = trackOf(analysis(), "face", 0);
    expect(centerAt(track, -50)!.cx).toBeCloseTo(track.points[0].cx, 5);
    const mid = centerAt(track, 125)!;
    expect(mid.cx).toBeCloseTo((track.points[0].cx + track.points[1].cx) / 2, 5);
    expect(centerAt(track, 99999)!.cx).toBeCloseTo(track.points[track.points.length - 1].cx, 5);
  });

  it("is null without points", () => {
    expect(centerAt({ followed: "center", points: [] }, 0)).toBeNull();
  });
});

describe("cropAt", () => {
  it("centers the composition on the tracked point", () => {
    expect(cropAt(1080, 1920, 1920, 1080, 960, 540, 100)).toEqual({ x: 540, y: 960, scale: 1 });
    const left = cropAt(1080, 1920, 1920, 1080, 200, 540, 100);
    expect(left.x).toBeGreaterThan(540);
  });

  it("never shows past the picture's edge", () => {
    const corner = cropAt(1080, 1920, 1920, 1080, 0, 0, 140);
    const s = Math.max(1080 / 1920, 1920 / 1080) * 1.4;
    expect(corner.x).toBe(540 + Math.round((1920 * s - 1080) / 2));
    expect(corner.y).toBe(960 + Math.round((1080 * s - 1920) / 2));
  });
});

describe("planReframe and applyReframe", () => {
  const options = { clipIds: ["vc"], mode: "face" as const, smoothingMs: 500, zoom: 110 };

  it("makes one keyframe every 0.4 s, the last one included, in clip frames", () => {
    const plan = planReframe(footage(), "Main", options, new Map([["a", analysis()]]))!;
    const kf = plan.clips[0].keyframes;
    expect(kf.map((k) => k.frame)).toEqual([0, 12, 24, 36, 48, 60, 72, 84, 96, 108, 120, 132, 144, 156, 168, 180, 192, 204, 216, 228, 240, 252, 264, 276, 288, 299]);
    expect(plan.followed).toBe("face");
  });

  it("turns the composition vertical, covers the clip and writes the keyframes", () => {
    const plan = planReframe(footage(), "Main", options, new Map([["a", analysis()]]))!;
    const next = applyReframe(footage(), "Main", plan);
    const comp = next.compositions[0];
    expect([comp.width, comp.height]).toEqual([1080, 1920]);
    const clip = comp.tracks[0].clips[0];
    expect(clip.type === "video" && clip.fit).toBe("cover");
    expect(clip.transform && typeof clip.transform.x === "object" && clip.transform.x.keyframes.length).toBe(26);
    // The first keyframe centers the first face (x 300 + 100): the crop moves right of center.
    const x0 = clip.transform && typeof clip.transform.x === "object" ? clip.transform.x.keyframes[0].value : 0;
    expect(x0).toBeGreaterThan(540);
  });

  it("keeps a plain center when there is nothing to follow", () => {
    const plan = planReframe(footage(), "Main", options, new Map([["a", analysis(false, false)]]))!;
    expect(plan.followed).toBe("center");
    expect(plan.clips[0].keyframes).toEqual([]);
    const clip = applyReframe(footage(), "Main", plan).compositions[0].tracks[0].clips[0];
    expect(clip.transform).toMatchObject({ x: 540, y: 960, scale: 1.1 });
  });

  it("keeps captions and titles in the same place of the new frame", () => {
    const t = footage();
    t.compositions[0].tracks.push({
      id: "t",
      name: "Text",
      kind: "text",
      clips: [
        {
          id: "cap",
          type: "text",
          from: 0,
          durationInFrames: 300,
          text: "Hola",
          transform: { x: 960, y: { keyframes: [{ frame: 0, value: 842 }, { frame: 30, value: 540 }] }, scale: 1, rotation: 0 },
        },
      ],
    } as never);
    const plan = planReframe(t, "Main", options, new Map([["a", analysis(false, false)]]))!;
    const cap = applyReframe(t, "Main", plan).compositions[0].tracks[1].clips[0];
    expect(cap.transform?.x).toBe(540);
    expect(cap.transform?.y).toEqual({ keyframes: [{ frame: 0, value: 1497 }, { frame: 30, value: 960 }] });
  });

  it("is the same plan for the same frames, and null without an analysis", () => {
    const a = planReframe(footage(), "Main", options, new Map([["a", analysis()]]));
    const b = planReframe(footage(), "Main", options, new Map([["a", analysis()]]));
    expect(a).toEqual(b);
    expect(planReframe(footage(), "Main", options, new Map())).toBeNull();
  });

  it("defaults match the dialog", () => {
    expect(REFRAME_DEFAULTS).toEqual({ mode: "face", smoothingMs: 500, zoom: 110 });
  });
});

describe("changeFormat", () => {
  const withTitle = () => {
    const t = footage();
    t.compositions[0].tracks.push({
      id: "tt",
      name: "Titles",
      kind: "text",
      clips: [
        {
          id: "title",
          type: "text",
          from: 0,
          durationInFrames: 60,
          text: "Hi",
          style: { fontFamily: "Inter", fontSize: 120, fontWeight: 800, color: "#fff", align: "center" },
          transform: { x: 480, y: 270, scale: 1, rotation: 0 },
        },
      ],
    });
    return t;
  };
  const title = (t: Timeline) => t.compositions[0].tracks[1].clips[0].transform;

  it("keeps a title's place in the frame and shrinks it to the narrower one", () => {
    const next = changeFormat(withTitle(), "Main", 1080, 1920);
    expect([next.compositions[0].width, next.compositions[0].height]).toEqual([1080, 1920]);
    expect(title(next)).toMatchObject({ x: 270, y: 480, scale: 0.75 });
    // Footage covers the frame by itself: nothing is written on it.
    expect(next.compositions[0].tracks[0].clips[0].transform).toBeUndefined();
  });

  it("going back gives the title as it was", () => {
    expect(title(changeFormat(changeFormat(withTitle(), "Main", 1080, 1920), "Main", 1920, 1080))).toMatchObject({ x: 480, y: 270, scale: 1 });
  });
});

describe("two people in the picture", () => {
  const left = (w = 200) => box(300, 300, w, w);
  const right = (w = 200) => box(1400, 300, w, w);
  const samples = (faces: (i: number) => ReturnType<typeof box>[], n = 24): ReframeAnalysis => ({ ...analysis(false), frames: Array.from({ length: n }, (_, i) => ({ ms: i * 250, faces: faces(i) })) });
  const xs = (a: ReframeAnalysis) => trackOf(a, "face", 500).points.map((p) => Math.round(p.cx));

  it("stays with one of them while their faces are of a like size", () => {
    // The largest changes at every sample: it used to land halfway, between both.
    expect(xs(samples((i) => [left(200 + (i % 2) * 20), right(210)])).every((x) => x > 1400)).toBe(true);
  });

  it("doesn't leave someone who looks away for a moment", () => {
    expect(xs(samples((i) => (i === 10 || i === 11 ? [right()] : [left(260), right()]))).every((x) => x < 600)).toBe(true);
  });

  it("cuts to the other one, from where it happened and without sliding", () => {
    const cut = samples((i) => (i < 12 ? [left()] : [right()]));
    const track = trackOf(cut, "face", 500);
    expect(centerAt(track, 2900)?.cx).toBe(400);
    expect(centerAt(track, 3000)?.cx).toBe(1500);
    const tl = footage();
    const plan = planReframe(tl, "Main", { clipIds: ["vc"], mode: "face", smoothingMs: 500, zoom: 110 }, new Map([["a", cut]]))!;
    const at = (frame: number) => plan.clips[0].keyframes.find((k) => k.frame === frame)?.x;
    // 3 s is frame 90: the frame before still shows the first one.
    expect(at(89)).not.toBe(at(90));
    expect(at(84)).toBe(at(89));
  });

  it("goes to who fills the picture for a while, not to who passes by", () => {
    const big = (from: number, to: number) => samples((i) => (i >= from && i < to ? [left(), right(420)] : [left(), right(120)]));
    expect(xs(big(8, 11)).every((x) => x < 600)).toBe(true);
    const track = trackOf(big(8, 24), "face", 500);
    expect(centerAt(track, 1700)?.cx).toBe(400);
    expect(centerAt(track, 2000)?.cx).toBeGreaterThan(1400);
  });
});
