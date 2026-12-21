import { describe, expect, it } from "vitest";
import { editKeyframe, updateClip, updateComposition, VideoToolError } from "../agentEdits";
import { animateClips, clearSide, setKeyEasing, setMotion, setMotionBlur, setTextMotion, setTextSide } from "../motionEdits";
import { atPace, countParts, textAnimationOf, textMotion, TEXT_ANIMATION_LIST, TEXT_MOTION_IDS, TEXT_MOTIONS, textPace } from "../textMotions";
import * as ops from "../timelineOps";
import { emptyTimeline, resolveAnimatable, validateTimeline, type Clip, type TextClip, type Timeline } from "../timelineSchema";
import { getTranslations } from "@/lib/i18n";

const STYLE = { fontFamily: "Inter", fontSize: 64, fontWeight: 700, color: "#fff", align: "center" as const };
function doc(): Timeline {
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });
  const comp = tl.compositions[0];
  tl.assets.push({ id: "photo", kind: "image", src: "media/p.jpg", name: "p.jpg" }, { id: "song", kind: "audio", src: "media/s.mp3", name: "s.mp3", durationInFrames: 900, fps: 30 });
  comp.tracks[0].clips.push({ id: "pic", type: "image", assetId: "photo", from: 0, durationInFrames: 90 });
  comp.tracks[1].clips.push({ id: "title", type: "text", text: "Built for speed", style: STYLE, from: 0, durationInFrames: 90 });
  comp.tracks[2].clips.push({ id: "music-1", type: "audio", assetId: "song", from: 0, durationInFrames: 90, trimStart: 0 });
  return tl;
}
const clipOf = (tl: Timeline, id: string) => ops.locateClip(tl.compositions[0], id)!.clip;
const valid = (tl: Timeline) => {
  const r = validateTimeline(tl);
  return r.ok ? [] : r.errors;
};

describe("a clip's movement", () => {
  it("a kind is enough: the rest is filled in, and another kind keeps the strength", () => {
    let tl = setMotion(doc(), "Main", ["pic", "title"], { in: { kind: "pop" }, loop: { kind: "float" } });
    expect(clipOf(tl, "pic").motion).toEqual({ in: { kind: "pop", strength: 0.5, durationInFrames: 15 }, loop: { kind: "float", strength: 0.5 } });
    tl = setMotion(tl, "Main", ["pic"], { in: { strength: 0.8, durationInFrames: 40 } });
    tl = setMotion(tl, "Main", ["pic"], { in: { kind: "drop" } });
    expect(clipOf(tl, "pic").motion?.in).toEqual({ kind: "drop", strength: 0.8, durationInFrames: 27 });
    expect(valid(tl)).toEqual([]);
  });

  it("taking the last side off leaves the clip as it was", () => {
    const start = doc();
    const tl = setMotion(start, "Main", ["pic"], { out: { kind: "fade" } });
    expect(clipOf(setMotion(tl, "Main", ["pic"], { out: null }), "pic")).toEqual(clipOf(start, "pic"));
    expect(clipOf(updateClip(tl, "Main", { clip_id: "pic", patch: { motion: { out: null } } }).timeline, "pic")).toEqual(clipOf(start, "pic"));
  });

  it("audio doesn't move, and nothing changes when nothing is new", () => {
    const start = doc();
    expect(setMotion(start, "Main", ["music-1"], { in: { kind: "fade" } })).toBe(start);
    const tl = setMotion(start, "Main", ["pic"], { in: { kind: "fade" } });
    expect(setMotion(tl, "Main", ["pic"], { in: { kind: "fade" } })).toBe(tl);
  });

  it("the blur is the clip's or the composition's", () => {
    const tl = setMotionBlur(setMotionBlur(doc(), "Main", null, 0.5), "Main", ["pic"], 0);
    expect(tl.compositions[0].motionBlur).toBe(0.5);
    expect(clipOf(tl, "pic").motionBlur).toBe(0);
    expect(valid(tl)).toEqual([]);
    expect(setMotionBlur(tl, "Main", null, null).compositions[0]).not.toHaveProperty("motionBlur");
    expect(updateComposition(doc(), "Main", { motionBlur: 0.5 }).timeline.compositions[0].motionBlur).toBe(0.5);
  });
});

describe("cutting a clip that moves", () => {
  const moving = () => setMotion(doc(), "Main", ["pic"], { in: { kind: "fade" }, loop: { kind: "shake" }, out: { kind: "blur" } });

  it("comes in on the first part, leaves on the last, and the loop goes on", () => {
    const { timeline, newClipId } = ops.splitClip(moving(), "Main", "pic", 40);
    const [left, right] = [clipOf(timeline, "pic").motion!, clipOf(timeline, newClipId!).motion!];
    expect([Object.keys(left).sort(), Object.keys(right).sort()]).toEqual([["in", "loop"], ["loop", "out"]]);
    expect(right.loop?.offset).toBe(40);
    // The same shake as before the cut, though the clip has another id.
    expect(right.loop?.seed).toBeGreaterThan(0);
    expect(valid(timeline)).toEqual([]);
  });

  it("trimming its start doesn't move the loop under it", () => {
    const tl = ops.trimClip(moving(), "Main", "pic", "start", 20);
    expect(clipOf(tl, "pic").motion?.loop?.offset).toBe(20);
    expect(clipOf(ops.trimClip(tl, "Main", "pic", "start", 5), "pic").motion?.loop?.offset).toBe(5);
  });

  it("a clip shorter than its movement is still valid", () => {
    expect(valid(ops.trimClip(moving(), "Main", "pic", "end", 4))).toEqual([]);
  });
});

describe("the named text styles", () => {
  it.each(TEXT_MOTION_IDS)("%s fits its clip, is valid and is known again", (id) => {
    for (const text of ["Go", "Built for speed", "One\nTwo\nThree", "A longer sentence with quite a few words in it, to see how it goes"]) {
      const start = doc();
      const title = clipOf(start, "title") as TextClip;
      title.text = text;
      const tl = setTextMotion(start, "Main", ["title"], id);
      const { animation, durationInFrames } = clipOf(tl, "title") as TextClip;
      expect(valid(tl)).toEqual([]);
      expect(animation!.in!.durationInFrames + animation!.out!.durationInFrames).toBeLessThanOrEqual(durationInFrames * 0.75);
      expect(textAnimationOf({ animation })).toBe(id);
      // Changing its parts, its order or its strength, it goes on being that one.
      if (animation!.in!.unit) expect(textAnimationOf({ animation: { in: { ...animation!.in!, unit: "word", order: "end", strength: 0.9 } } })).toBe(id);
    }
  });

  it("there are 24 to 30, each looks different, and each has its name in every language", () => {
    expect(TEXT_MOTIONS.length).toBeGreaterThanOrEqual(24);
    expect(TEXT_MOTIONS.length).toBeLessThanOrEqual(30);
    expect(new Set(TEXT_MOTIONS.map((s) => JSON.stringify(s.in))).size).toBe(TEXT_MOTIONS.length);
    const names = getTranslations("en-US").videoLibrary;
    expect(Object.keys(names.textMotions).sort()).toEqual([...TEXT_MOTION_IDS].sort());
    for (const s of TEXT_MOTIONS) expect(names.textMotionCategories[s.category]).toBeTruthy();
  });

  it("more letters take longer, up to a limit", () => {
    const secs = (text: string) => textMotion("ripple", { text, durationInFrames: 300 }, 30).in!.durationInFrames;
    expect(secs("Go")).toBeLessThan(secs("Built for speed"));
    expect(secs("x".repeat(110))).toBeLessThanOrEqual(48);
  });
});

describe("the pace of a text's parts", () => {
  const a = { kind: "slide-up", unit: "letter", durationInFrames: 45, stagger: 0.6 } as const;

  it("is read in seconds and set in seconds, one without moving the other", () => {
    const pace = textPace(a, "Abcdefghijk", 30);
    expect(pace.part).toBeCloseTo(0.6, 5);
    expect(pace.wait).toBeCloseTo(0.09, 5);
    const slower = atPace(a, "Abcdefghijk", 30, { wait: 0.2 });
    expect(slower.durationInFrames).toBe(78);
    expect(textPace(slower, "Abcdefghijk", 30).part).toBeCloseTo(0.6, 2);
    expect(atPace(a, "Abcdefghijk", 30, { part: 1 })).toMatchObject({ durationInFrames: 57 });
  });

  it("goes one by one at most, and a single part doesn't wait", () => {
    expect(atPace(a, "Abcdefghijk", 30, { part: 0.01, wait: 0.1 }).stagger).toBeLessThanOrEqual(0.95);
    expect(textPace(a, "A", 30)).toEqual({ part: 1.5, wait: 0 });
    expect(countParts("One\nTwo", "line")).toBe(2);
  });
});

describe("a text comes in one way", () => {
  const title = (tl: Timeline) => clipOf(tl, "title") as TextClip;

  it("its own animation and the clip's movement take each other's place, side by side", () => {
    let tl = setTextMotion(doc(), "Main", ["title"], "ripple");
    tl = setMotion(tl, "Main", ["title"], { out: { kind: "shrink" }, loop: { kind: "float" } });
    expect(Object.keys(title(tl).animation!)).toEqual(["in"]);
    tl = setTextMotion(tl, "Main", ["title"], "typewriter");
    expect(title(tl).animation?.in?.kind).toBe("typewriter");
    // Only how it comes in: the way out it had stays.
    expect(title(tl).motion).toMatchObject({ out: { kind: "shrink" }, loop: { kind: "float" } });
    tl = setTextSide(tl, "Main", ["title"], "out", { kind: "fade" });
    expect(title(tl).motion).toEqual({ loop: { kind: "float", strength: 0.5 } });
    expect(valid(tl)).toEqual([]);
    tl = clearSide(clearSide(tl, "Main", ["title"], "in"), "Main", ["title"], "out");
    expect(title(tl)).not.toHaveProperty("animation");
    expect(title(tl).motion?.loop).toBeDefined();
  });

  it("the agent's in and out go over the style it gives with them", () => {
    const r = animateClips(doc(), "Main", { clip_id: "title", text_style: "ripple", out: "shrink" });
    expect(Object.keys(title(r.timeline).animation!)).toEqual(["in"]);
    expect(title(r.timeline).motion?.out?.kind).toBe("shrink");
  });

  it("the agent changes one side, or takes it off, as the inspector does", () => {
    const run = (tl: Timeline, input: Record<string, unknown>) => animateClips(tl, "Main", { clip_id: "title", ...input }).timeline;
    const both = setTextMotion(doc(), "Main", ["title"], "mist");
    expect(run(both, { text_style: { in: "ripple" } })).toEqual(setTextMotion(both, "Main", ["title"], "ripple", "in"));
    expect(run(both, { text_style: { in: "ripple", out: "fade" } })).toEqual(setTextMotion(setTextMotion(both, "Main", ["title"], "ripple", "in"), "Main", ["title"], "fade", "out"));
    expect(run(both, { in: null })).toEqual(clearSide(both, "Main", ["title"], "in"));
    expect(title(run(both, { in: null, out: null }))).not.toHaveProperty("animation");
    for (const bad of [{}, { in: "wobble" }, { loop: "ripple" }, { in: null }, null]) expect(() => run(both, { text_style: bad }), JSON.stringify(bad)).toThrow(/text_style must be/);
  });

  it("every one of the library can be put on, and is known again", () => {
    for (const { id } of TEXT_ANIMATION_LIST) {
      const tl = setTextMotion(doc(), "Main", ["title"], id);
      expect(valid(tl), id).toEqual([]);
      expect(textAnimationOf(title(tl)), id).toBe(id);
    }
  });
});

describe("one side of a text", () => {
  it("changes a field, and starts again with another kind", () => {
    let tl = setTextMotion(doc(), "Main", ["title"], "hammer");
    tl = setTextSide(tl, "Main", ["title"], "in", { unit: "letter", order: "end" });
    expect((clipOf(tl, "title") as TextClip).animation?.in).toMatchObject({ kind: "scale", unit: "letter", order: "end", from: { scale: 2.6 } });
    tl = setTextSide(tl, "Main", ["title"], "in", { kind: "slide-up" });
    expect((clipOf(tl, "title") as TextClip).animation?.in).not.toHaveProperty("from");
    tl = setTextSide(tl, "Main", ["title"], "in", { kind: "typewriter" });
    expect(Object.keys((clipOf(tl, "title") as TextClip).animation!.in!).sort()).toEqual(["durationInFrames", "kind"]);
    expect(valid(tl)).toEqual([]);
    tl = setTextSide(setTextSide(tl, "Main", ["title"], "in", null), "Main", ["title"], "out", null);
    expect(clipOf(tl, "title")).not.toHaveProperty("animation");
  });
});

describe("the curve of a keyframe", () => {
  const keyed = () => {
    const tl = ops.addKeyframe(ops.addKeyframe(doc(), "Main", "pic", "opacity", 0, 0), "Main", "pic", "opacity", 30, 1);
    return ops.addKeyframe(tl, "Main", "pic", "transform.scale", 0, 1);
  };

  it("changes for one value or for all keyed there, the same by hand and by the agent", () => {
    const bezier = { bezier: [0.2, 1.4, 0.4, 1] as const };
    const one = setKeyEasing(keyed(), "Main", "pic", 0, "hold", ["opacity"]);
    expect([29, 30].map((f) => resolveAnimatable(clipOf(one, "pic").opacity!, f))).toEqual([0, 1]);
    expect(ops.getAnimatable(clipOf(one, "pic"), "transform.scale")).toEqual({ keyframes: [{ frame: 0, value: 1 }] });
    const start = keyed();
    const all = setKeyEasing(start, "Main", "pic", 0, bezier);
    const agent = editKeyframe(start, "Main", { action: "ease", clip_id: "pic", frame: 0, easing: [0.2, 1.4, 0.4, 1] }, 0).timeline;
    expect(agent).toEqual(all);
    expect(valid(all)).toEqual([]);
  });

  it("says what an easing can be", () => {
    expect(() => editKeyframe(keyed(), "Main", { action: "ease", clip_id: "pic", frame: 0, easing: "wobble" }, 0)).toThrow(/bounce.*bezier/);
    expect(() => editKeyframe(keyed(), "Main", { action: "ease", clip_id: "pic", frame: 0 }, 0)).toThrow(VideoToolError);
  });
});

describe("effect {action: animate}", () => {
  it("does what the interface does, and says how each clip moves", () => {
    const start = doc();
    const r = animateClips(start, "Main", { clip_ids: ["pic", "title"], in: "pop", loop: { kind: "pulse", sync: "music" } });
    expect(r.timeline).toEqual(setMotion(start, "Main", ["pic", "title"], { in: { kind: "pop" }, loop: { kind: "pulse", sync: "music" } }));
    expect(r.message).toMatch(/"pic": in pop 15f.*loop pulse.*with the music/);
    const styled = animateClips(doc(), "Main", { clip_id: "title", text_style: "ripple", motion_blur: 0.5 });
    expect(styled.message).toMatch(/text in slide-up by letter \(13\)/);
    expect((clipOf(styled.timeline, "title") as Clip).motionBlur).toBe(0.5);
  });

  it("refuses what would do nothing, saying why", () => {
    const run = (input: Record<string, unknown>) => () => animateClips(doc(), "Main", input);
    expect(run({ in: "pop" })).toThrow(/clip_ids/);
    expect(run({ clip_id: "pic" })).toThrow(/Pass in, loop, out/);
    expect(run({ clip_id: "pic", in: "explode" })).toThrow(/slide-up/);
    expect(run({ clip_id: "pic", text_style: "ripple" })).toThrow(/text clips/);
    expect(run({ clip_id: "music-1", in: "pop" })).toThrow(/audio/);
    expect(run({ clip_id: "pic", loop: { strength: 1 } })).toThrow(/no loop yet/);
    expect(run({ clip_id: "pic", motion_blur: 3 })).toThrow(/0 to 1/);
  });

  it("without clips it's the whole composition's blur", () => {
    expect(animateClips(doc(), "Main", { motion_blur: 0.5 }).timeline.compositions[0].motionBlur).toBe(0.5);
  });
});
