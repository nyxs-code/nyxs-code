import { describe, expect, it } from "vitest";
import { fillTemplate, holdEnd, templateContent, templateDraft } from "../templates";
import { validateTimeline, type Asset, type Clip, type Timeline, type Track, type VideoClip } from "../timelineSchema";

const FPS = 30;
const s = (secs: number) => Math.round(secs * FPS);
const file = (id: string, kind: Asset["kind"], secs = 0, extra: Partial<Asset> = {}): Asset => ({ id, kind, src: `media/${id}`, name: id, ...(secs ? { durationInFrames: s(secs), fps: FPS } : {}), ...extra });
const style = { fontFamily: "Inter", fontSize: 80, fontWeight: 700, color: "#fff", align: "center" as const };
const video = (id: string, assetId: string, from: number, to: number, extra: object = {}) => ({ id, type: "video", assetId, from: s(from), durationInFrames: s(to - from), trimStart: 0, ...extra }) as VideoClip;

const tracks: Track[] = [
  { id: "music", name: "Music", kind: "audio", clips: [{ id: "music-1", type: "audio", assetId: "song", from: 0, durationInFrames: s(20), trimStart: 0 }] },
  { id: "v", name: "Video", kind: "video", locked: true, clips: [video("c1", "lake", 0, 6), video("c2", "boat", 6, 10), video("c3", "lake", 10, 20, { trimStart: s(8), transitionIn: { kind: "fade", durationInFrames: 10 } })] },
  { id: "logo", name: "Logo", kind: "overlay", clips: [{ id: "c4", type: "image", assetId: "mark", from: 0, durationInFrames: s(20) }] },
  {
    id: "x",
    name: "Text",
    kind: "text",
    clips: [
      { id: "t1", type: "text", from: s(1), durationInFrames: s(3), text: "Alps", style },
      { id: "cap", type: "captions", from: s(6), durationInFrames: s(4), captions: [{ text: "hi", startMs: 0, endMs: 500 }], language: "es", style, mode: "line" },
    ],
  },
  { id: "sc", name: "Scenes", kind: "overlay", clips: [{ id: "card", type: "scene", file: "TitleCard.tsx", exportName: "TitleCard", props: { title: "Day 2", accent: "#f00", align: "left" }, from: s(12), durationInFrames: s(3) }] },
];
const doc = (): Timeline => ({
  version: 1,
  assets: [file("lake", "video", 31), file("boat", "video", 22), file("song", "audio", 40), file("mark", "image"), file("unused", "video", 9), file("Brand", "font")],
  compositions: [{ id: "Main", name: "Trip", width: 1920, height: 1080, fps: FPS, durationInFrames: s(20), background: "#000", markers: [], comments: [{ id: "n", number: 1, frame: 0, note: "slow", author: "user", createdAt: 1 }], tracks: structuredClone(tracks) }],
});
const clips = (tl: Timeline) => tl.compositions[0].tracks.flatMap((t) => t.clips);
const clip = (tl: Timeline, id: string) => clips(tl).find((c) => c.id === id) as Clip;
const valid = (tl: Timeline) => expect(validateTimeline(tl)).toMatchObject({ ok: true });
const template = (slots = ["lake", "boat"], texts = ["t1", "card.title"]) => templateContent(doc(), slots, texts);

describe("what changes in each video", () => {
  it("marks the footage and the texts, and leaves the music and the logo", () => {
    const d = templateDraft(doc());
    expect(d.files.map((f) => [f.id, f.changes, f.seconds, f.clips])).toEqual([
      ["lake", true, 10, 2],
      ["song", false, 20, 1],
      ["mark", false, 20, 1],
      ["boat", true, 4, 1],
    ]);
    expect(d.texts).toEqual([
      { key: "t1", text: "Alps", from: 1, to: 4, changes: true },
      { key: "card.title", text: "Day 2", from: 12, to: 15, changes: true },
    ]);
  });
});

describe("the template's document", () => {
  it("keeps what stays, without the notes, the unused files or words that were the footage's", () => {
    const t = template();
    valid(t.timeline);
    expect(t.fixed.map((f) => f.src)).toEqual(["media/song", "media/mark", "media/Brand"]);
    expect(t.timeline.assets.map((a) => a.id)).not.toContain("unused");
    expect(t.timeline.compositions[0].comments).toEqual([]);
    expect(clip(t.timeline, "cap")).toMatchObject({ captions: [], style });
    expect(clip(t.timeline, "cap")).not.toHaveProperty("language");
    expect(t.scenes).toEqual(["TitleCard.tsx"]);
    expect(t.examples).toEqual([{ slot: "lake", assetId: "lake", secs: 2 }, { slot: "boat", assetId: "boat", secs: 1.3 }]);
    expect(t.slots[0]).toEqual({ id: "lake", kind: "video", name: "lake", seconds: 10, clips: 2 });
  });

  it("keeps the words of a voice that stays", () => {
    expect(clip(template(["lake"]).timeline, "cap")).toMatchObject({ captions: [{ text: "hi" }] });
  });
});

describe("filling it", () => {
  const fill = (fills: Record<string, Asset | null>, texts = {}, lost: string[] = []) => {
    const r = fillTemplate(template().timeline, fills, texts, lost);
    valid(r.timeline);
    return r;
  };

  it("puts each file in every place it had, and the words", () => {
    const r = fill({ lake: file("beach", "video", 60), boat: file("photo", "image") }, { t1: "Asturias", "card.title": "Lakes" });
    expect(clip(r.timeline, "c1")).toMatchObject({ assetId: "beach", trimStart: 0, durationInFrames: s(6) });
    expect(clip(r.timeline, "c3")).toMatchObject({ assetId: "beach", trimStart: s(8), transitionIn: { kind: "fade" } });
    expect(clip(r.timeline, "c2")).toMatchObject({ type: "image", assetId: "photo" });
    expect(clip(r.timeline, "t1")).toMatchObject({ text: "Asturias" });
    expect(clip(r.timeline, "card")).toMatchObject({ props: { title: "Lakes", accent: "#f00" } });
    expect(r.timeline.assets.map((a) => a.id).sort()).toEqual(["Brand", "beach", "mark", "photo", "song"]);
    expect(r.timeline.compositions[0].tracks[1].locked).toBe(true);
    expect(r.states).toEqual({ lake: "ok", boat: "ok" });
  });

  it("slows a short one, and holds the last picture of one too short", () => {
    const slow = fill({ lake: file("beach", "video", 60), boat: file("b", "video", 3) });
    expect(slow.states.boat).toBe("slow");
    expect(clip(slow.timeline, "c2")).toMatchObject({ durationInFrames: s(4), playbackRate: 0.75 });

    const r = fill({ lake: file("beach", "video", 60), boat: file("b", "video", 1) });
    expect(r.states.boat).toBe("hold");
    expect(clip(r.timeline, "c2")).toMatchObject({ durationInFrames: s(2), playbackRate: 0.5 });
    expect(r.holds).toEqual([{ compositionId: "Main", clipId: "c2", assetId: "b", secs: 28 / 30, frames: s(4) }]);
    const held = holdEnd(r.timeline, r.holds[0], file("still", "image"));
    valid(held);
    const still = clips(held).find((c) => c.type === "image" && c.assetId === "still")!;
    expect(still).toMatchObject({ from: s(8), durationInFrames: s(2) });
    expect(clip(held, "c3").from).toBe(s(10));
  });

  it("goes on with the movement where the clip left it", () => {
    const t = template();
    const c2 = clip(t.timeline, "c2") as VideoClip;
    c2.transform = { x: { keyframes: [{ frame: 0, value: 0 }, { frame: s(4), value: 400 }] }, y: 540, scale: { keyframes: [{ frame: 0, value: 1 }, { frame: s(1), value: 2 }] }, rotation: 0 };
    const r = fillTemplate(t.timeline, { lake: null, boat: file("b", "video", 1) });
    const held = holdEnd(r.timeline, r.holds[0], file("still", "image"));
    valid(held);
    const still = clips(held).find((c) => c.type === "image" && c.assetId === "still")!;
    expect(still.transform!.x).toEqual({ keyframes: [{ frame: 0, value: 200 }, { frame: s(2), value: 400 }] });
    expect(still.transform!.scale).toMatchObject({ keyframes: [{ frame: 0, value: 2 }] });
  });

  it("takes out the places with nothing and the files the template lost", () => {
    const r = fill({ lake: null, boat: file("b", "video", 10) }, {}, ["media/song"]);
    expect(clips(r.timeline).map((c) => c.id)).toEqual(["c2", "c4", "t1", "cap", "card"]);
    expect(r.timeline.assets.map((a) => a.id)).toEqual(["mark", "Brand", "b"]);
  });
});
