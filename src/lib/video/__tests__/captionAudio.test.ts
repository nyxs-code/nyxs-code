import { beforeEach, describe, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => [] as [string, number, number][]);
vi.mock("@/lib/video/captions", () => ({
  SAMPLE_RATE: 16000,
  // A second of voice and half a second of silence, over and over.
  loadAudio: async (_w: string, _s: string, id: string, _src: string, _kind: string, from: number, to: number) => {
    asked.push([id, Math.round(from), Math.round(to)]);
    if (id === "mute") throw new Error("no audio");
    const out = new Float32Array(Math.round(((to - from) / 1000) * 16000));
    for (let i = 0; i < out.length; i++) out[i] = (from / 1000 + i / 16000) % 1.5 < 1 ? 0.3 * Math.sin(i * 0.09) : 0.0003;
    return out;
  },
}));

import { compositionPauses } from "@/lib/video/captionAudio";
import { emptyTimeline, type Clip, type Timeline } from "@/lib/video/timelineSchema";

function project(clips: Partial<Clip>[], kind: "video" | "audio" = "video"): Timeline {
  const t = emptyTimeline({ width: 100, height: 100, fps: 30, durationInFrames: 9000 });
  t.assets = ["a", "mute"].map((id) => ({ id, kind, src: `media/${id}`, name: id, durationInFrames: 200_000, fps: 30 }));
  t.compositions[0].tracks = [{ id: "t", name: "t", kind, clips: clips.map((c, i) => ({ id: `c${i}`, type: kind, assetId: "a", from: 0, durationInFrames: 90, trimStart: 0, ...c }) as Clip) }];
  return t;
}
const pauses = (t: Timeline) => compositionPauses("/w", "p", t, t.compositions[0]).then((list) => list.map((r) => r.map((ms) => Math.round(ms / 20) * 20)));

beforeEach(() => void (asked.length = 0));

describe("the composition's pauses", () => {
  it("are at the composition's times, with the clip's place, trim and speed", async () => {
    expect(await pauses(project([{}]))).toEqual([[1000, 1500], [2500, 3000]]);
    expect(await pauses(project([{ from: 30, trimStart: 15 }]))).toEqual([[1500, 2000], [3000, 3500]]);
    const fast = await pauses(project([{ playbackRate: 2 }]));
    expect(fast).toHaveLength(4);
    expect(fast[0][0]).toBe(500);
    expect(fast[0][1]).toBeGreaterThanOrEqual(740);
  });

  it("read a long clip in pieces, and don't read one that is too long", async () => {
    await pauses(project([{ durationInFrames: 30 * 60 * 5 }]));
    expect(asked).toEqual([["a", 0, 120_000], ["a", 120_000, 240_000], ["a", 240_000, 300_000]]);
    asked.length = 0;
    expect(await pauses(project([{ durationInFrames: 30 * 60 * 21 }]))).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("go without a clip that has no sound, and take the voice of a video made of pictures", async () => {
    expect(await pauses(project([{ assetId: "mute" } as Partial<Clip>]))).toEqual([]);
    expect(await pauses(project([{}], "audio"))).toHaveLength(2);
  });
});
