import { describe, expect, it } from "vitest";
import { VideoToolError } from "../agentEdits";
import { replaceMedia } from "../replaceMedia";
import { validateTimeline, type Asset, type Clip, type Timeline } from "../timelineSchema";

const video = (id: string, frames: number, extra: Partial<Asset> = {}): Asset => ({ id, kind: "video", src: `media/${id}.mp4`, name: id, durationInFrames: frames, fps: 30, width: 1920, height: 1080, ...extra });
const clip = (id: string, from: number, extra: object = {}): Clip => ({ id, type: "video", assetId: "old", from, durationInFrames: 300, trimStart: 0, ...extra }) as Clip;
const doc = (locked = false): Timeline => ({
  version: 1,
  assets: [video("old", 900), video("long", 600), video("short", 200), { id: "song", kind: "audio", src: "media/s.mp3", name: "song", durationInFrames: 900, fps: 30 }],
  compositions: [
    {
      id: "Main",
      name: "Main",
      width: 1920,
      height: 1080,
      fps: 30,
      durationInFrames: 900,
      background: "#000",
      markers: [],
      tracks: [
        { id: "t", name: "Video", kind: "video", locked, clips: [clip("a", 0), clip("b", 300)] },
        { id: "x", name: "Text", kind: "text", clips: [{ id: "title", type: "text", from: 0, durationInFrames: 60, text: "Hi", style: { fontFamily: "Inter", fontSize: 40, fontWeight: 700, color: "#fff", align: "center" } }] },
      ],
    },
  ],
});
const at = (tl: Timeline, id: string) => tl.compositions[0].tracks[0].clips.find((c) => c.id === id);
const run = (input: Parameters<typeof replaceMedia>[2], imported?: Asset) => {
  const r = replaceMedia(doc(), "Main", input, imported);
  expect(validateTimeline(r.timeline)).toMatchObject({ ok: true });
  return r;
};

describe("replace_media", () => {
  it("changes the file, selects the clip and says what stayed", () => {
    const r = run({ clip_ids: ["a"], asset_id: "long", start_seconds: 2 });
    expect(at(r.timeline, "a")).toMatchObject({ assetId: "long", trimStart: 60, durationInFrames: 300 });
    expect(r).toMatchObject({ clipIds: ["a"], select: ["a"] });
    expect(r.message).toContain("same place");
  });

  it("leaves a gap, fills it slower or closes it, as asked", () => {
    expect(at(run({ clip_ids: ["a"], asset_id: "short" }).timeline, "a")).toMatchObject({ durationInFrames: 200 });
    const slow = run({ clip_ids: ["a"], asset_id: "short", if_short: "slow" });
    expect(at(slow.timeline, "a")).toMatchObject({ durationInFrames: 300, playbackRate: 0.66 });
    expect(slow.message).toContain("0.66x");
    const close = run({ clip_ids: ["a"], asset_id: "short", if_short: "close" });
    expect(at(close.timeline, "b")).toMatchObject({ from: 200 });
    // Both end up shorter: each closes its own gap.
    const both = run({ clip_ids: ["a", "b"], asset_id: "short", if_short: "close" });
    expect([at(both.timeline, "a"), at(both.timeline, "b")]).toMatchObject([{ from: 0, durationInFrames: 200 }, { from: 200, durationInFrames: 200 }]);
  });

  it("brings a new file in, in the same step", () => {
    const r = run({ clip_ids: ["a"], fit: "contain" }, video("fresh", 400, { width: 1080, height: 1920 }));
    expect(r.timeline.assets.map((a) => a.id)).toContain("fresh");
    expect(at(r.timeline, "a")).toMatchObject({ assetId: "fresh", fit: "contain" });
  });

  it("refuses with words the model can act on", () => {
    const refuse = (input: Parameters<typeof replaceMedia>[2], tl = doc()) => {
      try {
        replaceMedia(tl, "Main", input);
      } catch (e) {
        expect(e).toBeInstanceOf(VideoToolError);
        return (e as Error).message;
      }
      throw new Error("it went through");
    };
    expect(refuse({ asset_id: "long" })).toContain("clip_ids");
    expect(refuse({ clip_ids: ["a"], asset_id: "nope" })).toContain("long (video");
    expect(refuse({ clip_ids: ["a"], asset_id: "song" })).toContain("takes a video or an image");
    expect(refuse({ clip_ids: ["title"], asset_id: "long" })).toContain("plays no file");
    expect(refuse({ clip_ids: ["a"], asset_id: "long", if_short: "loop" })).toContain("gap, slow, close");
    expect(refuse({ clip_ids: ["a"], asset_id: "long", start_seconds: -1 })).toContain("start_seconds");
    expect(refuse({ clip_ids: ["a"], asset_id: "long" }, doc(true))).toContain("locked");
  });

  it("changes nothing when the clip already plays that file", () => {
    const tl = doc();
    expect(replaceMedia(tl, "Main", { clip_ids: ["a"], asset_id: "old" }).timeline).toBe(tl);
  });
});
