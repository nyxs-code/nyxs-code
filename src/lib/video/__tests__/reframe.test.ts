import { describe, expect, it } from "vitest";
import * as ops from "@/lib/video/timelineOps";
import { applyLayout } from "@/lib/video/frameEdits";
import { pictureBox } from "@/lib/video/frameLook";
import { emptyTimeline, resolveFocus, validateTimeline, type Timeline, type VideoClip } from "@/lib/video/timelineSchema";
import {
  applyReframe,
  centerAt,
  changeFormat,
  cropAt,
  mainFace,
  planReframe,
  repairOldReframes,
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
    expect(centerAt(track, 0)!.cx).toBeLessThan(centerAt(track, 5750)!.cx);
  });

  it("falls back to the subject, then to the center, and says so", () => {
    expect(trackOf(analysis(false, true), "face", 500).followed).toBe("subject");
    const none = trackOf(analysis(false, false), "face", 500);
    expect(none.followed).toBe("center");
    expect(none.points).toEqual([]);
  });

  it("gives the same points for the same input", () => {
    expect(trackOf(analysis(), "face", 500)).toEqual(trackOf(analysis(), "face", 500));
  });
});

describe("the camera", () => {
  const face = (cx: number, size = 360) => box(cx - size / 2, 300, size, size * 1.3);
  const take = (n: number, faces: (i: number) => ReturnType<typeof box>[], cuts?: number[]): ReframeAnalysis => ({ width: 1920, height: 1080, sampleFps: 4, fromMs: 0, toMs: n * 250, frames: Array.from({ length: n }, (_, i) => ({ ms: i * 250, faces: faces(i) })), ...(cuts ? { cuts } : {}) });
  const xs = (a: ReframeAnalysis, every = 100) => {
    const track = trackOf(a, "face", 500);
    return Array.from({ length: Math.floor(a.frames.at(-1)!.ms / every) + 1 }, (_, i) => Math.round(centerAt(track, i * every)!.cx));
  };

  it("stays still while the face is comfortable, whatever gesture it makes", () => {
    // Sways, and once leans far to a side for a second.
    const seen = xs(take(80, (i) => [face(960 + 40 * Math.sin(i / 3) - (i >= 40 && i < 44 ? 150 : 0))]));
    expect(new Set(seen).size).toBe(1);
    expect(Math.abs(seen[0] - 960)).toBeLessThan(45);
  });

  it("goes to a new place in one calm move, and stops there", () => {
    const seen = xs(take(80, (i) => [face(i < 40 ? 700 : 1200)]));
    const moving = seen.filter((x, i) => i > 0 && x !== seen[i - 1]).length;
    expect([seen[0], seen.at(-1)]).toEqual([700, 1200]);
    expect(moving).toBeGreaterThanOrEqual(6);
    expect(moving).toBeLessThanOrEqual(15);
    // It starts and ends slower than it goes.
    const steps = seen.slice(1).map((x, i) => x - seen[i]).filter(Boolean);
    expect(steps[0]).toBeLessThan(Math.max(...steps) * 0.7);
    expect(steps.every((s) => s > 0)).toBe(true);
  });

  it("follows who walks without stopping at each step", () => {
    const track = take(40, (i) => [face(400 + i * 28)]);
    const seen = xs(track);
    seen.forEach((x, i) => expect(Math.abs(x - (400 + (i * 100 * 28) / 250))).toBeLessThan(200));
    const steps = seen.slice(8, -8).map((x, i) => x - seen[i + 7]);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
  });

  it("frames each shot on its own, from its first picture", () => {
    const a = take(48, (i) => (i < 20 ? [face(700)] : i < 32 ? [] : [face(1300)]), [4900, 8000]);
    const track = trackOf(a, "face", 500);
    const at = (ms: number) => centerAt(track, ms)!.cx;
    // In the second one nobody shows their face: the middle.
    expect([at(0), at(4899), at(4900), at(7999), at(8000), at(11_000)]).toEqual([700, 700, 960, 960, 1300, 1300]);
  });

  it("puts a crowd in the middle, not whoever looks a little bigger", () => {
    // An orchestra around who conducts it, seen from behind: nobody's face in the centre.
    const players = [120, 300, 520, 700, 1240, 1440, 1760].map((x, i) => face(x, i === 6 ? 90 : 62));
    const [first] = xs(take(40, () => players));
    expect(Math.abs(first - 940)).toBeLessThan(40);
    expect(new Set(xs(take(40, () => players))).size).toBe(1);
    // Two small faces that fit together are framed together; far apart, one of them.
    expect(xs(take(40, () => [face(860, 100), face(1100, 100)]))[0]).toBe(980);
    expect([300, 1600]).toContain(xs(take(40, () => [face(300, 100), face(1600, 100)]))[0]);
  });

  it("never points between two groups, where there is nobody", () => {
    const apart = [60, 160, 260, 1660, 1760, 1860].map((x) => face(x, 70));
    const [x] = xs(take(40, () => apart));
    expect(apart.some((f) => Math.abs(f.x + f.w / 2 - x) < 5)).toBe(true);
  });
});

describe("centerAt", () => {
  it("interpolates between samples and holds the ends", () => {
    const track = { followed: "face" as const, points: [{ ms: 0, cx: 100, cy: 50, shot: 0 }, { ms: 250, cx: 300, cy: 50, shot: 0 }] };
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

  it("makes keyframes only where the camera stops, starts or bends, in clip frames", () => {
    const plan = planReframe(footage(), "Main", options, new Map([["a", analysis()]]))!;
    const frames = plan.clips[0].keyframes.map((k) => k.frame);
    expect([frames[0], frames.at(-1)]).toEqual([0, 299]);
    expect(frames).toEqual([...new Set(frames)].sort((a, b) => a - b));
    const still = { ...analysis(), frames: analysis().frames.map((f) => ({ ...f, faces: [box(700, 300, 360, 460)] })) };
    const kept = planReframe(footage(), "Main", options, new Map([["a", still]]))!.clips[0].keyframes;
    expect(new Set(kept.map((k) => k.x)).size).toBe(1);
    expect(kept.length).toBeLessThanOrEqual(3);
    expect(plan.followed).toBe("face");
  });

  it("cuts on the frame where the shot starts, also at a rate that isn't round", () => {
    const cut = (90 * 1001 * 1000) / 30000 / 1000;
    const a = { ...analysis(), cuts: [cut * 1000], frames: analysis().frames.map((f) => ({ ...f, faces: [box(f.ms < cut * 1000 ? 300 : 1300, 300, 360, 460)] })) };
    const kf = planReframe(footage(), "Main", options, new Map([["a", a]]))!.clips[0].keyframes;
    const at = (frame: number) => kf.find((k) => k.frame === frame)?.x;
    // 3.003 s is frame 90.09 at 30: frame 91 is the first that shows the new shot.
    expect(at(90)).toBe(kf[0].x);
    expect(at(91)).toBe(kf.at(-1)!.x);
    expect(at(90)).not.toBe(at(91));
  });

  it("turns the composition vertical, covers the clip and writes the keyframes", () => {
    const plan = planReframe(footage(), "Main", options, new Map([["a", analysis()]]))!;
    const next = applyReframe(footage(), "Main", plan);
    const comp = next.compositions[0];
    expect([comp.width, comp.height]).toEqual([1080, 1920]);
    const clip = comp.tracks[0].clips[0];
    expect(clip.type === "video" && clip.fit).toBe("cover");
    const focus = clip.type === "video" ? clip.focus : undefined;
    const x = focus && typeof focus.x === "object" ? focus.x.keyframes : [];
    expect(x).toHaveLength(plan.clips[0].keyframes.length);
    // The first keyframe centers the first face (x 300 + 100), and the clip's own box doesn't move.
    expect(x[0].value).toBeLessThan(0.5);
    expect(focus?.zoom).toBe(1.1);
    expect(clip.transform).toBeUndefined();
  });

  it("keeps a plain center when there is nothing to follow", () => {
    const plan = planReframe(footage(), "Main", options, new Map([["a", analysis(false, false)]]))!;
    expect(plan.followed).toBe("center");
    expect(plan.clips[0].keyframes).toEqual([]);
    const clip = applyReframe(footage(), "Main", plan).compositions[0].tracks[0].clips[0];
    expect(clip).toMatchObject({ focus: { x: 0.5, y: 0.5, zoom: 1.1 } });
    expect(clip.transform).toBeUndefined();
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
    expect(plan.clips[0].keyframes[0].x).toBe(at(89));
  });

  it("goes to who fills the picture for a while, not to who passes by", () => {
    const big = (from: number, to: number) => samples((i) => (i >= from && i < to ? [left(), right(420)] : [left(), right(120)]));
    expect(xs(big(8, 11)).every((x) => x < 600)).toBe(true);
    const track = trackOf(big(8, 24), "face", 500);
    expect(centerAt(track, 1700)?.cx).toBe(400);
    expect(centerAt(track, 2000)?.cx).toBeGreaterThan(1400);
  });
});

describe("the point of the picture a reframe follows", () => {
  const options = { clipIds: ["vc"], mode: "face" as const, smoothingMs: 500, zoom: 110 };
  const reframed = () => applyReframe(footage(), "Main", planReframe(footage(), "Main", options, new Map([["a", analysis()]]))!);
  const clips = (tl: Timeline) => tl.compositions[0].tracks[0].clips as VideoClip[];
  const picture = (tl: Timeline, clip: VideoClip, frame: number) => pictureBox(tl.compositions[0], tl.assets[0], "cover", resolveFocus(clip, frame));

  it("puts the picture where the crop said, always over the whole frame", () => {
    const tl = reframed();
    expect(validateTimeline(tl).ok).toBe(true);
    const plan = planReframe(footage(), "Main", options, new Map([["a", analysis()]]))!;
    for (const k of plan.clips[0].keyframes) {
      const p = picture(tl, clips(tl)[0], k.frame);
      expect(Math.abs(p.x + p.width / 2 - k.x)).toBeLessThan(1.1);
      expect(Math.abs(p.y + p.height / 2 - k.y)).toBeLessThan(1.1);
      expect(Math.max(p.x, p.y)).toBeLessThanOrEqual(0);
      expect(p.x + p.width).toBeGreaterThanOrEqual(1080);
      expect(p.y + p.height).toBeGreaterThanOrEqual(1920);
    }
  });

  it("goes with the clip through a split, and covers another format too", () => {
    const tl = reframed();
    const at = (clip: VideoClip, frame: number) => resolveFocus(clip, frame)!.x;
    const cut = ops.splitClip(tl, "Main", "vc", 100).timeline;
    const [a, b] = clips(cut);
    expect(at(a, 99)).toBeCloseTo(at(clips(tl)[0], 99), 4);
    expect(at(b, 0)).toBeCloseTo(at(clips(tl)[0], 100), 4);
    const square = changeFormat(tl, "Main", 1080, 1080);
    const p = picture(square, clips(square)[0], 299);
    expect(p.x).toBeLessThanOrEqual(0);
    expect(p.x + p.width).toBeGreaterThanOrEqual(1080);
  });

  it("goes away when the clip is placed again", () => {
    expect(clips(applyLayout(reframed(), "Main", { clip_ids: ["vc"], layout: "full" }).timeline)[0].focus).toBeUndefined();
  });
});

describe("a document reframed before the picture moved inside its frame", () => {
  /** What v0.9.19 wrote for a face that goes from x 400 to 1400: its crop every 0.4 s and at the end, in `transform`. */
  const frames = [...Array.from({ length: 25 }, (_, i) => i * 12), 299];
  const crops = frames.map((frame) => ({ frame, ...cropAt(1080, 1920, 1920, 1080, 400 + (frame / 299) * 1000, 540, 110) }));
  const old = (): Timeline => {
    const tl = footage();
    Object.assign(tl.compositions[0], { width: 1080, height: 1920 });
    const along = (of: "x" | "y") => ({ keyframes: crops.map((k) => ({ frame: k.frame, value: k[of] })) });
    Object.assign(tl.compositions[0].tracks[0].clips[0], { fit: "cover", transform: { x: along("x"), y: along("y"), scale: 1.1, rotation: 0, anchor: "center" } });
    return tl;
  };
  const clipOf = (tl: Timeline) => tl.compositions[0].tracks[0].clips[0] as VideoClip;
  const changed = (edit: (clip: VideoClip, tl: Timeline) => void) => {
    const tl = old();
    edit(clipOf(tl), tl);
    return tl;
  };

  it("becomes what the reframe writes now, once", () => {
    const right = repairOldReframes(old());
    const now = applyReframe(footage(), "Main", { width: 1080, height: 1920, zoom: 110, mode: "face", followed: "face", clips: [{ clipId: "vc", keyframes: crops }] });
    expect(clipOf(right)).toEqual({ ...clipOf(now), transform: undefined });
    expect(repairOldReframes(right)).toBe(right);
  });

  it("is also known after a split", () => {
    const cut = ops.splitClip(old(), "Main", "vc", 100).timeline;
    expect((repairOldReframes(cut).compositions[0].tracks[0].clips as VideoClip[]).every((c) => c.focus && !c.transform)).toBe(true);
  });

  it("isn't taken for one that somebody placed by hand", () => {
    const keys = (c: VideoClip) => (c.transform!.x as { keyframes: { frame: number; value: number; easing?: "linear" }[] }).keyframes;
    const byHand = [
      changed((c) => void (c.fit = "contain")),
      changed((c) => void (c.transform = { x: 300, y: 960, scale: 0.5, rotation: 0 })),
      changed((c) => void (c.transform!.scale = 0.8)),
      changed((c) => void (c.transform!.rotation = 4)),
      changed((c) => void (keys(c)[3].easing = "linear")),
      changed((c) => void (keys(c)[3].frame += 2)),
      changed((c) => void (keys(c)[3].value = 9000)),
      changed((c) => void (c.transform!.y = 960)),
      changed((_c, tl) => void (tl.compositions[0].width = 1920)),
      changed((_c, tl) => void Object.assign(tl.assets[0], { width: 1080, height: 1920 })),
      footage(),
    ];
    for (const tl of byHand) expect(repairOldReframes(tl)).toBe(tl);
  });
});
