import { describe, expect, it } from "vitest";
import { moveClips } from "../agentEdits";
import { insertClips, nearestSlot, type Reordered } from "../reorder";
import { validateTimeline, type Clip, type Composition, type Timeline, type Track } from "../timelineSchema";

const base = { fps: 30, durationInFrames: 9000 };
const style = { fontFamily: "Inter", fontSize: 40, fontWeight: 600, color: "#ffffff", align: "center" as const };
const video = (id: string, from: number, len: number, extra: object = {}): Clip => ({ id, type: "video", assetId: `as-${id}`, from, durationInFrames: len, trimStart: 0, ...extra }) as Clip;
const audio = (id: string, from: number, len: number, extra: object = {}): Clip => ({ id, type: "audio", assetId: "voice", from, durationInFrames: len, trimStart: 0, ...extra }) as Clip;
const text = (id: string, from: number, len: number): Clip => ({ id, type: "text", text: id, from, durationInFrames: len, style }) as Clip;
/** A word every 10 frames, named after its frame in the composition. */
const captions = (id: string, from: number, len: number): Clip =>
  ({ id, type: "captions", from, durationInFrames: len, mode: "line", style, captions: Array.from({ length: Math.floor(len / 10) }, (_, i) => ({ text: `w${from + i * 10}`, startMs: (i * 10000) / 30, endMs: (i * 10000 + 9000) / 30 })) }) as unknown as Clip;
const track = (id: string, kind: Track["kind"], clips: Clip[], extra: Partial<Track> = {}): Track => ({ id, name: id, kind, clips, ...extra });

function doc(tracks: Track[]): Timeline {
  const ids = new Set(tracks.flatMap((t) => t.clips.flatMap((c) => ("assetId" in c ? [c.assetId] : []))));
  return {
    version: 1,
    assets: [...ids].map((id) => ({ id, kind: id === "voice" || id.startsWith("snd") ? "audio" : "video", src: `media/${id}`, name: `${id}.mp4`, ...base })),
    compositions: [{ id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 900, background: "#000000", markers: [], tracks }],
  };
}
const main = (tl: Timeline): Composition => tl.compositions[0];
/** `id@from+length` of a track's clips. */
const lay = (tl: Timeline, id: string) => main(tl).tracks.find((t) => t.id === id)!.clips.map((c) => `${c.id.startsWith("clip-") ? "·" : c.id}@${c.from}+${c.durationInFrames}`).join(" ");
function put(tl: Timeline, clipIds: string[], before: string | null, trackId = "v"): Reordered {
  const r = insertClips(tl, "Main", { clipIds, trackId, before });
  if (typeof r === "string") throw new Error(r);
  const ok = validateTimeline(r.timeline);
  if (!ok.ok) throw new Error(ok.errors.join("\n"));
  return r;
}
/** The words of the captions, each at the frame where it's read now. */
const read = (tl: Timeline, id = "c") =>
  main(tl)
    .tracks.find((t) => t.id === id)!
    .clips.flatMap((c) => (c.type === "captions" ? c.captions.map((w) => [w.text, Math.round(c.from + (w.startMs * 30) / 1000)] as const) : []));

const three = () => track("v", "video", [video("a", 0, 100), video("b", 100, 200), video("d", 300, 50)]);

describe("putting clips between others", () => {
  it("makes room, closes where it was and leaves the rest alone", () => {
    const tl = doc([three()]);
    expect(lay(put(tl, ["a"], "d").timeline, "v")).toBe("b@0+200 a@200+100 d@300+50");
    expect(lay(put(tl, ["a"], null).timeline, "v")).toBe("b@0+200 d@200+50 a@250+100");
    expect(lay(put(tl, ["d"], "a").timeline, "v")).toBe("d@0+50 a@50+100 b@150+200");
    expect(main(put(tl, ["a"], null).timeline).durationInFrames).toBe(900);
  });

  it("changes nothing where it already was", () => {
    const tl = doc([three()]);
    expect(put(tl, ["a"], "b").timeline).toBe(tl);
    expect(put(tl, ["d"], null).timeline).toBe(tl);
  });

  it("takes several together, in their order, wherever they were", () => {
    const tl = doc([track("v", "video", [video("a", 0, 100), video("b", 100, 200), video("d", 300, 50), video("e", 350, 60)])]);
    expect(lay(put(tl, ["d", "a"], null).timeline, "v")).toBe("b@0+200 e@200+60 a@260+100 d@360+50");
  });

  it("keeps the gaps that were there for something", () => {
    const tl = doc([track("v", "video", [video("a", 0, 100), video("b", 160, 100), video("d", 300, 50)])]);
    expect(lay(put(tl, ["d"], "b").timeline, "v")).toBe("a@0+100 d@160+50 b@210+100");
  });

  it("goes into another track and leaves its own as a move does", () => {
    const tl = doc([three(), track("v2", "video", [video("x", 0, 80), video("y", 80, 80)])]);
    const r = put(tl, ["b"], "y", "v2");
    expect(lay(r.timeline, "v2")).toBe("x@0+80 b@80+200 y@280+80");
    expect(lay(r.timeline, "v")).toBe("a@0+100 d@300+50");
  });

  it("says why it can't", () => {
    const tl = doc([track("v", "video", three().clips, { locked: true }), track("t", "text", [text("hi", 0, 30)])]);
    const run = (clipIds: string[], trackId: string, before: string | null) => insertClips(tl, "Main", { clipIds, trackId, before });
    expect(run(["a"], "v", null)).toBe("locked");
    expect(run(["hi"], "v", "a")).toBe("locked");
    expect(run(["nope"], "v", null)).toBe("no-clips");
    expect(run(["hi"], "t", "nope")).toBe("no-clips");
    const open = doc([three(), track("s", "audio", [audio("n", 0, 30)])]);
    expect(insertClips(open, "Main", { clipIds: ["a"], trackId: "s", before: "n" })).toBe("wrong-track");
  });
});

describe("what goes with them", () => {
  it("takes a title, its captions and its sound along, and leaves the music", () => {
    const tl = doc([
      three(),
      track("t", "text", [text("on-a", 20, 40), text("on-b", 150, 60)]),
      track("c", "text", [captions("ca", 0, 100), captions("cb", 100, 200)]),
      track("s", "audio", [audio("music-1", 0, 350), ], { name: "Music" }),
      track("fx", "audio", [audio("whoosh", 10, 20, { assetId: "snd-1" })]),
    ]);
    const r = put(tl, ["a"], "d");
    expect(lay(r.timeline, "t")).toBe("on-b@50+60 on-a@220+40");
    expect(lay(r.timeline, "c")).toBe("cb@0+200 ca@200+100");
    expect(lay(r.timeline, "s")).toBe("music-1@0+350");
    expect(lay(r.timeline, "fx")).toBe("whoosh@210+20");
    expect(r.stays).toEqual([]);
    expect([...r.followed].sort()).toEqual(["ca", "cb", "on-a", "on-b", "whoosh"]);
  });

  it("cuts captions that go over several, so each word stays with who says it", () => {
    const tl = doc([three(), track("c", "text", [captions("all", 0, 350)])]);
    const r = put(tl, ["a"], null);
    // a: 0–100 → 250; b: 100–300 → 0; d: 300–350 → 200.
    const now = (was: number) => (was < 100 ? was + 250 : was < 300 ? was - 100 : was - 100);
    for (const [word, frame] of read(r.timeline)) expect(frame, word).toBe(now(Number(word.slice(1))));
    expect(read(r.timeline)).toHaveLength(35);
    expect(r.stays).toEqual([]);
    // What goes on together isn't cut: "b" and "d" are still one.
    expect(main(r.timeline).tracks.find((t) => t.id === "c")!.clips).toHaveLength(2);
  });

  it("cuts a sound that was detached before the picture was split", () => {
    const take = { assetId: "take" };
    const tl = doc([
      track("v", "video", [video("a", 0, 100, { ...take, volume: 0 }), video("b", 100, 100, { ...take, trimStart: 100, volume: 0 }), video("d", 200, 100, { ...take, trimStart: 200, volume: 0 })]),
      track("s", "audio", [audio("sound", 0, 300, take)]),
      track("c", "text", [captions("c1", 0, 300)]),
    ]);
    const r = put(tl, ["d"], "a");
    const at = (id: string) => main(r.timeline).tracks.find((t) => t.id === id)!.clips as Extract<Clip, { type: "audio" | "video" }>[];
    // Every moment of the picture has its own sound under it.
    for (const v of at("v")) expect(at("s").some((s) => s.from <= v.from && s.from + s.durationInFrames >= v.from + v.durationInFrames && s.trimStart - s.from === v.trimStart - v.from)).toBe(true);
    // And the captions go with the sound, cut where it was.
    for (const [word, frame] of read(r.timeline)) {
      const was = Number(word.slice(1));
      expect(frame, word).toBe(was >= 200 ? was - 200 : was + 100);
    }
    expect(r.stays).toEqual([]);
  });

  it("leaves a voice over the pictures and its captions where they are", () => {
    const tl = doc([three(), track("s", "audio", [audio("narration", 0, 340)]), track("c", "text", [captions("said", 0, 340)])]);
    const r = put(tl, ["a"], null);
    expect(lay(r.timeline, "s")).toBe("narration@0+340");
    expect(lay(r.timeline, "c")).toBe("said@0+340");
    // It covers the whole track: there is nothing to tell.
    expect(r.stays).toEqual([]);
  });

  it("tells what went over a cut and can't follow both sides, or has its track locked", () => {
    const tl = doc([three(), track("t", "text", [text("across", 80, 60)]), track("t2", "text", [text("fixed", 10, 30)], { locked: true }), track("t3", "text", [text("logo", 0, 350)])]);
    const r = put(tl, ["a"], null);
    expect(lay(r.timeline, "t")).toBe("across@80+60");
    expect(r.stays.map((s) => s.name)).toEqual(["across", "fixed"]);
    expect(lay(r.timeline, "t3")).toBe("logo@0+350");
  });

  it("tells captions of the whole video that can't follow, to the agent too", () => {
    const tl = doc([three(), track("c", "text", [captions("all", 0, 350)], { locked: true }), track("t", "text", [text("logo", 0, 350)])]);
    const r = put(tl, ["a"], null);
    expect(lay(r.timeline, "c")).toBe("all@0+350");
    expect(r.stays.map((s) => s.id)).toEqual(["all"]);
    expect(moveClips(tl, "Main", { clip_ids: ["a"], after: "d" }).message).toMatch(/Couldn't follow.*all \(/);
  });

  it("tells a sound detached in one piece that can't follow, to the agent too", () => {
    const take = { assetId: "take" };
    const cut = (id: string, from: number) => video(id, from, 100, { ...take, trimStart: from, volume: 0 });
    const tl = doc([track("v", "video", [cut("a", 0), cut("b", 100), cut("d", 200)]), track("s", "audio", [audio("sound", 0, 300, take)], { locked: true })]);
    const r = put(tl, ["d"], "a");
    expect(lay(r.timeline, "s")).toBe("sound@0+300");
    expect(r.stays.map((s) => s.id)).toEqual(["sound"]);
    expect(moveClips(tl, "Main", { clip_ids: ["d"], before: "a" }).message).toMatch(/Couldn't follow.*sound \(/);
  });

  it("tells captions of the whole video that have no room where they'd go", () => {
    const tl = doc([three(), track("c", "text", [captions("all", 0, 320), text("note", 320, 80)])]);
    const r = put(tl, ["a"], null);
    expect(lay(r.timeline, "c")).toBe("all@0+320 note@320+80");
    expect(r.stays.map((s) => s.id)).toEqual(["all", "note"]);
  });

  it("doesn't drag what belongs to the track below when the ones above change", () => {
    const tl = doc([
      track("talk", "video", [video("host", 0, 400)]),
      track("v", "video", [video("a", 0, 100), video("b", 100, 100)]),
      track("c", "text", [captions("said", 0, 100)]),
      track("label", "text", [text("on-a", 20, 40)]),
      track("fx", "audio", [audio("cough", 30, 20, { assetId: "snd-2" })]),
    ]);
    // The pictures above are silent: what is said is the host's.
    for (const c of main(tl).tracks[1].clips) (c as { volume?: number }).volume = 0;
    const r = put(tl, ["a"], null);
    expect(lay(r.timeline, "c")).toBe("said@0+100");
    expect(lay(r.timeline, "fx")).toBe("cough@30+20");
    expect(lay(r.timeline, "label")).toBe("on-a@120+40");
    expect(r.stays).toEqual([]);
  });

  it("keeps a transition while something comes before, no longer than it, and says when it goes", () => {
    const fade = (frames: number) => ({ transitionIn: { kind: "fade", durationInFrames: frames } });
    const tl = doc([track("v", "video", [video("a", 0, 100), video("b", 100, 200, fade(40)), video("d", 300, 20), video("e", 320, 60, fade(15))])]);
    const at = (r: Reordered, id: string) => main(r.timeline).tracks[0].clips.find((c) => c.id === id)!.transitionIn;
    const first = put(tl, ["b"], "a");
    expect(at(first, "b")).toBeUndefined();
    expect(first.lostTransitions).toEqual(["b"]);
    // "e" still follows "d".
    expect(at(first, "e")).toEqual({ kind: "fade", durationInFrames: 15 });
    const short = put(tl, ["b"], "e");
    expect(at(short, "b")).toEqual({ kind: "fade", durationInFrames: 20 });
    expect(short.lostTransitions).toEqual([]);
  });
});

describe("the closest place", () => {
  const t = three();
  it("is the one whose start is nearest to where the clips are held", () => {
    const at = (from: number, ...ids: string[]) => nearestSlot(t, new Set(ids), from);
    // Holding "a" (100 long): its places are 0, 200 and 250.
    expect([at(-20, "a"), at(90, "a"), at(110, "a"), at(230, "a"), at(900, "a")]).toEqual(["b", "b", "d", null, null]);
    expect([at(280, "d"), at(40, "d"), at(120, "d")]).toEqual([null, "a", "b"]);
  });
});
