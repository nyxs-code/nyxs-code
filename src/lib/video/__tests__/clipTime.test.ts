import { describe, expect, it } from "vitest";
import { clipTime } from "@/lib/video/clipTime";
import { setClipSpeed, updateClip } from "@/lib/video/timelineOps";
import { emptyTimeline, speedCurveFrames, type CaptionsClip, type Timeline, type VideoClip } from "@/lib/video/timelineSchema";

const FPS = 30;
const video = (patch: Partial<VideoClip> = {}): VideoClip => ({ id: "v", type: "video", assetId: "a", from: 30, durationInFrames: 120, trimStart: 0, ...patch });
const curve = { points: [{ frame: 0, speed: 1 }, { frame: 60, speed: 3 }, { frame: 119, speed: 0.5 }] };

describe("clipTime", () => {
  it("goes there and back, at a fixed speed and along a curve", () => {
    for (const clip of [video(), video({ playbackRate: 2 }), video({ speedCurve: curve })]) {
      const time = clipTime(clip, FPS);
      for (const ms of [0, 10, 1234, 3999, 4000, 5200]) expect(time.toClipMs(time.toSourceMs(ms))).toBeCloseTo(ms, 3);
    }
    expect(clipTime(video({ playbackRate: 2 }), FPS).sourceMs).toBeCloseTo(8000, 6);
  });

  it("plays along a curve what the player does", () => {
    expect(clipTime(video({ speedCurve: curve }), FPS).sourceMs).toBeCloseTo((speedCurveFrames(curve, 120) * 1000) / FPS, 6);
  });
});

describe("captions when their clip's speed changes", () => {
  const words = [{ text: "uno", startMs: 0, endMs: 1000 }, { text: " dos", startMs: 1000, endMs: 4000 }];
  function project(): Timeline {
    const t = emptyTimeline({ width: 1920, height: 1080, fps: FPS, durationInFrames: 300 });
    t.assets.push({ id: "a", kind: "video", src: "media/a.mp4", name: "a", durationInFrames: 3000, fps: FPS });
    const style = { fontFamily: "Inter", fontSize: 60, fontWeight: 800, color: "#fff", align: "center" as const };
    const captions = (id: string, from: number, durationInFrames: number): CaptionsClip => ({ id, type: "captions", from, durationInFrames, style, mode: "line", captions: words, second: { language: "en", captions: [{ text: "one two", startMs: 0, endMs: 4000 }] } });
    t.compositions[0].tracks = [
      { id: "tv", name: "V", kind: "video", clips: [video(), video({ id: "w", from: 150, durationInFrames: 60 })] },
      { id: "tc", name: "C", kind: "text", clips: [captions("c", 30, 120), captions("d", 150, 60)] },
      { id: "tx", name: "X", kind: "text", clips: [captions("e", 0, 300)] },
    ];
    return t;
  }
  const clipOf = (t: Timeline, id: string) => t.compositions[0].tracks.flatMap((x) => x.clips).find((c) => c.id === id) as CaptionsClip;

  it("follow it in both languages, with what comes after", () => {
    const t = setClipSpeed(project(), "Main", "v", 2);
    expect(clipOf(t, "c")).toMatchObject({ from: 30, durationInFrames: 60 });
    expect(clipOf(t, "c").captions.map((c) => [c.startMs, c.endMs])).toEqual([[0, 500], [500, 2000]]);
    expect(clipOf(t, "c").second?.captions[0]).toMatchObject({ startMs: 0, endMs: 2000 });
    expect([clipOf(t, "w").from, clipOf(t, "d").from]).toEqual([90, 90]);
    // Captions that aren't that clip's stay as they were.
    expect(clipOf(t, "e")).toEqual(clipOf(project(), "e"));
  });

  it("come back as they were", () => {
    const t = setClipSpeed(setClipSpeed(project(), "Main", "v", 0.5), "Main", "v", 1);
    expect(clipOf(t, "c")).toEqual(clipOf(project(), "c"));
  });

  it("follow a speed that changes inside the clip, and lose no word when it's taken off", () => {
    const before = project();
    const curved = updateClip(before, "Main", "v", { speedCurve: curve });
    expect(clipOf(curved, "c").durationInFrames).toBe(120);
    expect(clipOf(curved, "c").captions[1].startMs).toBeLessThan(1000);
    const back = updateClip(curved, "Main", "v", { speedCurve: undefined });
    clipOf(back, "c").captions.forEach((c, i) => expect(c.startMs).toBeCloseTo(words[i].startMs, 3));
  });

  it("stay where they are on a locked track", () => {
    const t = project();
    t.compositions[0].tracks[1].locked = true;
    expect(clipOf(setClipSpeed(t, "Main", "v", 2), "c")).toEqual(clipOf(project(), "c"));
  });
});
