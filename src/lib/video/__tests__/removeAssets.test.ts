import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Asset, Clip, Timeline } from "../timelineSchema";
import { validateTimeline } from "../timelineSchema";
import { assetUses, removeAssets } from "../removeAssets";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, serializeTimeline, setTimelineIo, timelineActions } from "../timelineStore";

const style = { fontFamily: "Inter", fontSize: 40, fontWeight: 600, color: "#ffffff", align: "center" as const };
const assets: Asset[] = [
  { id: "film", kind: "video", src: "media/film.mp4", name: "film", durationInFrames: 900, fps: 30 },
  { id: "voz", kind: "audio", src: "media/voz.wav", name: "Voz", durationInFrames: 300, fps: 30 },
  { id: "logo", kind: "image", src: "media/logo.png", name: "logo" },
  { id: "font", kind: "font", src: "media/Brand.ttf", name: "Brand Sans" },
];
const video = (id: string, from: number): Clip => ({ id, type: "video", assetId: "film", from, durationInFrames: 60, trimStart: 0 });

function doc(): Timeline {
  const comp = (id: string, tracks: Timeline["compositions"][number]["tracks"]) => ({ id, name: id, width: 1920, height: 1080, fps: 30, durationInFrames: 300, background: "#000000", markers: [], tracks });
  return {
    version: 1,
    assets,
    compositions: [
      comp("Main", [
        { id: "v", name: "Video", kind: "video", clips: [video("a", 0), video("b", 90)] },
        { id: "locked", name: "Locked", kind: "video", locked: true, clips: [video("c", 0)] },
        { id: "m", name: "Voice", kind: "audio", clips: [{ id: "voice", type: "audio", assetId: "voz", from: 0, durationInFrames: 120, trimStart: 0 }] },
        { id: "t", name: "Text", kind: "text", clips: [{ id: "title", type: "text", from: 0, durationInFrames: 30, text: "Hi", style: { ...style, fontFamily: "'Brand Sans', sans-serif" } }] },
      ]),
      comp("Short", [{ id: "v2", name: "Video", kind: "video", clips: [video("d", 0), { id: "pic", type: "image", assetId: "logo", from: 60, durationInFrames: 30 }] }]),
    ],
  };
}

const ids = (tl: Timeline) => tl.compositions.flatMap((c) => c.tracks.flatMap((t) => t.clips.map((x) => x.id)));

describe("removeAssets", () => {
  it("takes the asset and every clip that plays it, in all compositions and on locked tracks", () => {
    const r = removeAssets(doc(), ["film"]);
    expect(r.removed.map((a) => a.id)).toEqual(["film"]);
    expect(r.clipIds).toEqual(["a", "b", "c", "d"]);
    expect(r.timeline.assets.map((a) => a.id)).toEqual(["voz", "logo", "font"]);
    expect(ids(r.timeline)).toEqual(["voice", "title", "pic"]);
    expect(validateTimeline(r.timeline).ok).toBe(true);
  });

  it("removes media nobody uses without touching a clip", () => {
    const base = doc();
    base.compositions[1].tracks[0].clips = base.compositions[1].tracks[0].clips.filter((c) => c.id !== "pic");
    const r = removeAssets(base, ["logo"]);
    expect(r.clipIds).toEqual([]);
    expect(r.timeline.compositions).toBe(base.compositions);
    expect(r.timeline.assets).toHaveLength(3);
  });

  it("leaves the texts of a removed font, and counts them", () => {
    expect(assetUses(doc(), ["font"])).toEqual({ clipIds: [], fontTexts: 1 });
    const r = removeAssets(doc(), ["font"]);
    expect(ids(r.timeline)).toContain("title");
    expect(r.fontTexts).toBe(1);
  });

  it("changes nothing for an id that isn't there", () => {
    const base = doc();
    expect(removeAssets(base, ["nope"]).timeline).toBe(base);
  });
});

describe("removing from the open project", () => {
  let disk = "";
  beforeEach(() => {
    vi.useFakeTimers();
    disk = serializeTimeline(doc());
    setTimelineIo({ read: async () => disk, write: async (_w, _s, json) => void (disk = json), watch: () => () => undefined });
  });
  afterEach(() => {
    resetTimelineStoreForTests();
    setTimelineIo();
    vi.useRealTimers();
  });

  it("is one undo step that brings the media back with its clips where they were", async () => {
    await openTimeline("ws", "p");
    const before = getTimelineState().timeline!;
    timelineActions.apply((tl) => removeAssets(tl, ["film", "voz"]).timeline);
    const after = getTimelineState().timeline!;
    expect(after.assets.map((a) => a.id)).toEqual(["logo", "font"]);
    expect(ids(after)).toEqual(["title", "pic"]);
    timelineActions.undo();
    expect(getTimelineState().timeline).toEqual(before);
    timelineActions.redo();
    expect(ids(getTimelineState().timeline!)).toEqual(["title", "pic"]);
  });
});
