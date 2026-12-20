import { describe, expect, it } from "vitest";
import { playedSeconds, shotFrames, splitIntoShots } from "@/lib/video/shots";
import { emptyTimeline, type Clip, type Timeline, type VideoClip } from "@/lib/video/timelineSchema";

const clip = (over: Partial<VideoClip> = {}): VideoClip => ({ id: "v", type: "video", assetId: "a", from: 100, durationInFrames: 300, trimStart: 60, ...over });
const shots = { cuts: [1, 4, 8, 20], fades: [6] };

describe("the shots of a clip", () => {
  it("are the ones inside what it plays, on the first frame of each", () => {
    // It plays from 2 s to 12 s of the file.
    expect(playedSeconds(clip(), 30)).toEqual({ from: 2, to: 12 });
    expect(shotFrames(clip(), 30, shots, false)).toEqual([160, 280]);
    expect(shotFrames(clip(), 30, shots, true)).toEqual([160, 220, 280]);
    // A cut that falls between two frames starts on the next one, which already shows the new shot.
    expect(shotFrames(clip(), 30, { cuts: [4.01], fades: [] }, false)).toEqual([161]);
    expect(shotFrames(clip(), 30, { cuts: [95 / 24], fades: [] }, false)).toEqual([159]);
  });

  it("follow the clip's speed", () => {
    const fast = clip({ playbackRate: 2, durationInFrames: 150 });
    expect(playedSeconds(fast, 30)).toEqual({ from: 2, to: 12 });
    expect(shotFrames(fast, 30, shots, false)).toEqual([130, 190]);
  });

  it("aren't the clip's own ends", () => {
    expect(shotFrames(clip(), 30, { cuts: [2, 12], fades: [] }, false)).toEqual([]);
  });
});

describe("splitIntoShots", () => {
  const others: Clip[] = [
    { id: "sound", type: "audio", assetId: "a", from: 100, durationInFrames: 300, trimStart: 60 },
    { id: "title", type: "text", from: 120, durationInFrames: 200, text: "Hola", style: {} } as unknown as Clip,
  ];
  const timeline = (): Timeline => {
    const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 600 });
    tl.assets = [{ id: "a", kind: "video", src: "media/a.mp4", name: "a", fps: 30, durationInFrames: 900 }];
    tl.compositions[0].tracks = [
      { id: "1", name: "1", kind: "video", clips: [clip({ transitionIn: { kind: "fade", durationInFrames: 10 } }), clip({ id: "next", from: 400 })] },
      { id: "2", name: "2", kind: "audio", clips: [others[0]] },
      { id: "3", name: "3", kind: "text", clips: [others[1]] },
    ] as Timeline["compositions"][0]["tracks"];
    return tl;
  };

  it("cuts the clip and moves nothing else", () => {
    const tl = timeline();
    const r = splitIntoShots(tl, "Main", "v", [160, 280]);
    const [video, sound, text] = r.timeline.compositions[0].tracks;
    expect(r.clipIds).toHaveLength(3);
    expect(video.clips.map((c) => [c.from, c.durationInFrames, (c as VideoClip).trimStart])).toEqual([[100, 60, 60], [160, 120, 120], [280, 120, 240], [400, 300, 60]]);
    expect(video.clips.map((c) => !!c.transitionIn)).toEqual([true, false, false, false]);
    expect(sound.clips).toEqual([others[0]]);
    expect(text.clips).toEqual([others[1]]);
  });

  it("leaves it as it is without cuts", () => {
    const tl = timeline();
    expect(splitIntoShots(tl, "Main", "v", [])).toEqual({ timeline: tl, clipIds: ["v"] });
  });
});
