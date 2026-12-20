import { describe, expect, it } from "vitest";
import { dueFrame, mediaBehind, micStart, videoStart, voicePlace, type SeenFrame } from "../recordClock";
import { placeVoice, recordName } from "../recordPlace";
import { emptyTimeline, validateTimeline, type Asset, type Timeline } from "../timelineSchema";

const RATE = 48_000;

describe("where a voice goes", () => {
  it("knows when the microphone started from the block that came least late", () => {
    const blocks = [0, 1, 2, 3].map((i) => ({ at: i * 4800, now: 10_000 + i * 100 + [30, 4, 0, 12][i] }));
    // Its own latency, and the block on each side of it.
    expect(micStart(blocks, RATE, 0.01)).toBe(10_000 - 20);
    expect(micStart(blocks, RATE, 0.2)).toBe(10_000 - 210);
    expect(micStart([], RATE, 0.01)).toBeNull();
  });

  it("knows when the video started even if its first frames stutter", () => {
    const seen: SeenFrame[] = Array.from({ length: 30 }, (_, i) => ({ frame: 100 + i, at: 5_000 + (i / 30) * 1000, behind: i < 4 ? 300 : 60 + (i % 3) }));
    seen[1].at += 180;
    seen[2].at += 140;
    expect(videoStart(seen, 100, 30)).toBeCloseTo(5_000, 0);
    // The frame it was paused on says nothing about when it started.
    expect(videoStart(Array(20).fill({ frame: 100, at: 1, behind: 0 }), 100, 30)).toBeNull();
    expect(mediaBehind(seen)).toBe(61);
    expect(mediaBehind([])).toBe(0);
    expect(dueFrame(5_000, 100, 30, 7_000)).toBe(160);
  });

  it("drops what was heard before the video started, to the sample", () => {
    expect(voicePlace(1_000, 4_250, 60, RATE, 30)).toEqual({ frame: 60, skip: 156_000 });
  });

  it("starts the voice on a later frame when the microphone came after the picture", () => {
    const { frame, skip } = voicePlace(1_050, 1_000, 60, RATE, 30);
    expect(frame).toBe(62);
    // What was said at 1,050 ms is heard 50 ms after frame 60: 16.7 ms before frame 62.
    expect(skip / RATE).toBeCloseTo(2 / 30 - 0.05, 4);
  });
});

describe("placing what was recorded", () => {
  const asset = (id: string, frames: number): Asset => ({ id, kind: "audio", src: `media/${id}.m4a`, name: id, durationInFrames: frames, fps: 30 });
  const start = (): Timeline => {
    const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });
    tl.assets.push(asset("song", 300));
    tl.compositions[0].tracks = [{ id: "m", name: "Music", kind: "audio", clips: [{ id: "s", type: "audio", assetId: "song", from: 0, durationInFrames: 300, trimStart: 0 }] }];
    return tl;
  };
  const ok = (tl: Timeline) => expect(validateTimeline(tl).ok).toBe(true);

  it("puts a voice on a track of its own, and the next ones there while they fit", () => {
    const tl = start();
    const one = placeVoice(tl, "Main", asset("a", 90), 30, "Voice");
    const two = placeVoice(one.timeline, "Main", asset("b", 60), 200, "Voice");
    const over = placeVoice(two.timeline, "Main", asset("c", 60), 100, "Voice");
    ok(over.timeline);
    const tracks = over.timeline.compositions[0].tracks;
    expect(tracks.map((t) => [t.name, t.clips.map((c) => c.from)])).toEqual([["Voice 2", [100]], ["Voice", [30, 200]], ["Music", [0]]]);
    expect(tracks[2]).toEqual(tl.compositions[0].tracks[0]);
  });

  it("makes the video longer for a voice that goes on past its end", () => {
    const { timeline } = placeVoice(start(), "Main", asset("a", 120), 250, "Voice");
    ok(timeline);
    expect(timeline.compositions[0].durationInFrames).toBe(370);
  });

  it("never repeats a name", () => {
    const tl = start();
    expect(recordName(tl, "Voice")).toBe("Voice");
    tl.assets.push({ ...asset("x", 3), name: "Voice" }, { ...asset("y", 3), name: "Voice 2" });
    expect(recordName(tl, "Voice")).toBe("Voice 3");
  });
});
