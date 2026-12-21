// Every edit of a clip's movement: how it comes in, repeats and leaves, the blur of its speed, a text's animation
// by parts and the curve of a keyframe. The inspector, the library's cards and the agent's `effect`, `keyframe`
// and `update_clip` all go through here, so the same choice gives the same clip.

import { easingInput, requireClip, requireComp, VideoToolError, type EditResult } from "./agentEdits";
import { MOTION_STRENGTH } from "./motionLook";
import { countParts, isTextAnimation, textAnimation, TEXT_ANIMATION_LIST, type TextAnimationId } from "./textMotions";
import * as ops from "./timelineOps";
import {
  MOTION_LOOP_KINDS,
  MOTION_MOVE_KINDS,
  TEXT_PART_KINDS,
  type Clip,
  type ClipMotion,
  type Composition,
  type Easing,
  type MotionLoop,
  type MotionMove,
  type MotionMoveKind,
  type TextAnimation,
  type TextClip,
  type Timeline,
} from "./timelineSchema";

export type MotionSide = "in" | "out";

/** What there is to change of a clip's movement: null takes a side off, left out it stays. */
export interface MotionPatch {
  in?: Partial<MotionMove> | null;
  loop?: Partial<MotionLoop> | null;
  out?: Partial<MotionMove> | null;
}

/** Everything that is seen can move. */
export const canMove = (clip: Clip): boolean => clip.type !== "audio";

/** Seconds a new entrance and a new exit take: what arrives is looked at, what leaves isn't. */
const IN_SECS: Partial<Record<MotionMoveKind, number>> = { drop: 0.9, pop: 0.5, flicker: 0.6 };
const secsOf = (kind: MotionMoveKind, side: MotionSide) => (IN_SECS[kind] ?? 0.6) * (side === "in" ? 1 : 0.6);

/** A side as a card or a menu first puts it. */
export function newMove(kind: MotionMoveKind, side: MotionSide, clip: Pick<Clip, "durationInFrames">, fps: number): MotionMove {
  return { kind, strength: MOTION_STRENGTH, durationInFrames: Math.max(1, Math.min(Math.round(clip.durationInFrames * 0.4), Math.round(secsOf(kind, side) * fps))) };
}

const clean = <T extends object>(o: T): T => {
  const out = { ...o } as Record<string, unknown>;
  for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === null) delete out[k];
  return out as T;
};

/** The movement of a clip with a patch on it. A new kind brings its own length and easing, and keeps the strength. */
export function withMotion(clip: Clip, patch: MotionPatch, fps: number): ClipMotion | undefined {
  const next: ClipMotion = { ...clip.motion };
  for (const side of ["in", "out"] as const) {
    const change = patch[side];
    if (change === undefined) continue;
    if (change === null) {
      delete next[side];
      continue;
    }
    const was = next[side];
    const kind = change.kind ?? was?.kind;
    if (!kind) continue;
    const base = !was || kind !== was.kind ? { ...newMove(kind, side, clip, fps), strength: was?.strength ?? MOTION_STRENGTH } : was;
    next[side] = clean({ ...base, ...change, kind });
  }
  if (patch.loop === null) delete next.loop;
  else if (patch.loop) {
    const kind = patch.loop.kind ?? next.loop?.kind;
    if (kind) next.loop = clean({ strength: MOTION_STRENGTH, ...next.loop, ...patch.loop, kind });
    // By the clock there is no sound to follow.
    if (next.loop && next.loop.sync !== "music") {
      delete next.loop.sync;
      delete next.loop.sound;
    }
  }
  return next.in || next.loop || next.out ? next : undefined;
}

/** A clip without one of the sides of `motion` or, a text, of its own animation. */
function withoutSide(clip: Clip, of: "motion" | "animation", side: MotionSide): Partial<Clip> {
  const own = (clip as unknown as Record<string, Record<string, unknown> | undefined>)[of];
  if (!own?.[side]) return {};
  const { [side]: _gone, ...rest } = own;
  return { [of]: Object.keys(rest).length ? rest : undefined } as Partial<Clip>;
}

/** Changes the movement of some clips. Those that aren't seen are left as they are. A text comes in or leaves one
 *  way: this one takes the place of its own animation. */
export function setMotion(tl: Timeline, compId: string, clipIds: readonly string[], patch: MotionPatch): Timeline {
  let doc = tl;
  for (const id of clipIds) {
    const comp = ops.getComposition(doc, compId);
    const loc = comp && ops.locateClip(comp, id);
    if (!comp || !loc || loc.track.locked || !canMove(loc.clip)) continue;
    const motion = withMotion(loc.clip, patch, comp.fps);
    if (JSON.stringify(motion) === JSON.stringify(loc.clip.motion)) continue;
    let animation = {} as Partial<Clip>;
    for (const side of ["in", "out"] as const) if (loc.clip.type === "text" && patch[side]) animation = { ...animation, ...withoutSide({ ...loc.clip, ...animation } as Clip, "animation", side) } as Partial<Clip>;
    doc = ops.updateClip(doc, compId, id, { ...animation, motion } as Partial<Clip>);
  }
  return doc;
}

/** Takes off how some clips come in or leave, whichever of the two ways a text has. */
export function clearSide(tl: Timeline, compId: string, clipIds: readonly string[], side: MotionSide): Timeline {
  let doc = tl;
  for (const id of clipIds) {
    const comp = ops.getComposition(doc, compId);
    const loc = comp && ops.locateClip(comp, id);
    if (!loc || loc.track.locked) continue;
    const patch = { ...withoutSide(loc.clip, "motion", side), ...(loc.clip.type === "text" ? withoutSide(loc.clip, "animation", side) : {}) } as Partial<Clip>;
    if (Object.keys(patch).length) doc = ops.updateClip(doc, compId, id, patch);
  }
  return doc;
}

/** The blur of some clips, 0..1; null leaves them with the composition's. Without clips, the composition's own. */
export function setMotionBlur(tl: Timeline, compId: string, clipIds: readonly string[] | null, amount: number | null): Timeline {
  const value = amount === null ? undefined : Math.max(0, Math.min(1, amount));
  if (!clipIds) {
    const comp = ops.getComposition(tl, compId);
    if (!comp || (comp.motionBlur ?? 0) === (value ?? 0)) return tl;
    const { motionBlur: _was, ...rest } = comp;
    return { ...tl, compositions: tl.compositions.map((c) => (c.id === compId ? (value ? { ...rest, motionBlur: value } : rest) : c)) };
  }
  let doc = tl;
  for (const id of clipIds) {
    const comp = ops.getComposition(doc, compId);
    const loc = comp && ops.locateClip(comp, id);
    if (loc && !loc.track.locked && canMove(loc.clip) && loc.clip.motionBlur !== value) doc = ops.updateClip(doc, compId, id, { motionBlur: value } as Partial<Clip>);
  }
  return doc;
}

/** A text's animation with one side changed: null takes it off. What only goes by parts is dropped with a kind
 *  that has a look of its own, and the length stays within the clip. */
export function withTextSide(clip: TextClip, side: MotionSide, patch: Partial<TextAnimation> | null, fps: number): TextClip["animation"] {
  const next = { ...clip.animation };
  if (patch === null) delete next[side];
  else {
    const old = next[side];
    // Another kind starts from its own place, not from where the last one did.
    const was = old && patch.kind && patch.kind !== old.kind ? { ...old, from: undefined, easing: undefined, strength: undefined } : old;
    const merged = clean({ kind: "fade", durationInFrames: Math.round(fps / 2), ...was, ...patch } as TextAnimation);
    if (!TEXT_PART_KINDS.includes(merged.kind)) for (const k of ["unit", "order", "stagger", "easing", "strength", "from"] as const) delete merged[k];
    if (merged.unit === undefined) {
      delete merged.order;
      delete merged.stagger;
    }
    merged.durationInFrames = Math.max(1, Math.min(clip.durationInFrames, Math.round(merged.durationInFrames)));
    next[side] = merged;
  }
  return next.in || next.out ? next : undefined;
}

/** Changes one side of the animation of some texts, which takes the place of the clip's own movement there. */
export function setTextSide(tl: Timeline, compId: string, clipIds: readonly string[], side: MotionSide, patch: Partial<TextAnimation> | null): Timeline {
  return eachText(tl, compId, clipIds, patch ? [side] : [], (clip, comp) => withTextSide(clip, side, patch, comp.fps));
}

/** Puts an animation of the library on some texts: how they come in and leave, or one of the two. */
export function setTextMotion(tl: Timeline, compId: string, clipIds: readonly string[], id: TextAnimationId, sides: "both" | MotionSide = "both"): Timeline {
  const own = sides === "both" ? (["in", "out"] as const) : ([sides] as const);
  return eachText(tl, compId, clipIds, own, (clip, comp) => ({ ...clip.animation, ...textAnimation(id, clip, comp.fps, sides) }));
}

function eachText(tl: Timeline, compId: string, clipIds: readonly string[], sides: readonly MotionSide[], fn: (clip: TextClip, comp: Composition) => TextClip["animation"]): Timeline {
  let doc = tl;
  for (const id of clipIds) {
    const comp = ops.getComposition(doc, compId);
    const loc = comp && ops.locateClip(comp, id);
    if (!comp || loc?.clip.type !== "text" || loc.track.locked) continue;
    const animation = fn(loc.clip, comp);
    let next: Partial<Clip> = { animation } as Partial<Clip>;
    for (const side of sides) if (animation?.[side]) next = { ...next, ...withoutSide({ ...loc.clip, ...next } as Clip, "motion", side) } as Partial<Clip>;
    doc = ops.updateClip(doc, compId, id, next);
  }
  return doc;
}

/** Changes the curve that leaves a clip's keyframes at `frame` (of the clip), of one value or of all keyed there. */
export const setKeyEasing = ops.setKeyframeEasing;

// ---- What the agent's tools add: they check what the functions above would leave as it was, and say it.

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

function sideInput(v: unknown, name: string, kinds: readonly string[]): Json | null | undefined {
  if (v === undefined || v === null) return v;
  const o: Json = typeof v === "string" ? { kind: v } : isObj(v) ? { ...v } : {};
  if (o.kind !== undefined && !kinds.includes(String(o.kind))) throw new VideoToolError(`${name}.kind must be one of ${kinds.join(", ")}, got ${JSON.stringify(o.kind)}.`);
  if (Object.keys(o).length === 0) throw new VideoToolError(`${name} is a kind (${kinds.join(", ")}) or {kind, …}, or null to take it off, got ${JSON.stringify(v)}.`);
  if (o.easing !== undefined && o.easing !== null) o.easing = easingInput(o.easing);
  return o;
}

/** `text_style` as the model writes it: one for both sides, or {in, out} to put it on one. */
function styleInput(v: unknown): Partial<Record<"both" | MotionSide, TextAnimationId>> | undefined {
  if (v === undefined) return undefined;
  const sides = isObj(v) ? v : { both: v };
  const keys = Object.keys(sides);
  const wrong = keys.find((k) => !isTextAnimation(sides[k]) || (isObj(v) && k !== "in" && k !== "out"));
  if (!keys.length || wrong !== undefined) {
    throw new VideoToolError(`text_style must be one of ${TEXT_ANIMATION_LIST.map((a) => a.id).join(", ")}, or {in, out} with one of them for the side to change (in: null or out: null, beside it, takes a side off), got ${JSON.stringify(v)}.`);
  }
  return sides as Partial<Record<"both" | MotionSide, TextAnimationId>>;
}

/** `effect` {action: "animate"}: the movement, the text's style and the blur of one clip or several. */
export function animateClips(tl: Timeline, compId: string, input: Json): EditResult {
  const comp = requireComp(tl, compId);
  const ids = Array.isArray(input.clip_ids) ? input.clip_ids.map(String) : typeof input.clip_id === "string" ? [input.clip_id] : [];
  const blur = input.motion_blur;
  if (blur !== undefined && blur !== null && !(typeof blur === "number" && blur >= 0 && blur <= 1)) throw new VideoToolError(`motion_blur goes from 0 to 1 (0.5 looks as film does), or null for the composition's, got ${JSON.stringify(blur)}.`);
  const patch: MotionPatch = {
    in: sideInput(input.in, "in", MOTION_MOVE_KINDS) as MotionPatch["in"],
    loop: sideInput(input.loop, "loop", MOTION_LOOP_KINDS) as MotionPatch["loop"],
    out: sideInput(input.out, "out", MOTION_MOVE_KINDS) as MotionPatch["out"],
  };
  const moves = (["in", "loop", "out"] as const).filter((k) => patch[k] !== undefined);
  const style = styleInput(input.text_style);
  if (!ids.length) {
    if (blur === undefined || moves.length || style !== undefined) throw new VideoToolError("Pass the clips in clip_ids. Only motion_blur goes without them, for the whole composition.");
    const timeline = setMotionBlur(tl, compId, null, blur as number | null);
    return { timeline, message: blur ? `Motion blur ${blur} on everything that moves in "${comp.id}", but the clips with their own.` : `"${comp.id}" has no motion blur of its own.` };
  }
  if (!moves.length && blur === undefined && style === undefined) throw new VideoToolError("Pass in, loop, out (a kind, {kind, …} or null), text_style or motion_blur.");
  for (const id of ids) {
    const { clip, track } = requireClip(comp, id);
    if (track.locked) throw new VideoToolError(`Track "${track.name}" (${track.id}) is locked. Unlock it first, if the user wants it edited.`);
    if (!canMove(clip)) throw new VideoToolError(`"${id}" is audio: only what is seen moves.`);
    if (style !== undefined && clip.type !== "text") throw new VideoToolError(`"${id}" is ${clip.type}: text_style goes on text clips. Use in, loop and out on the others.`);
    for (const k of moves) {
      const side = patch[k];
      if (side && !side.kind && !clip.motion?.[k]) throw new VideoToolError(`"${id}" has no ${k} yet: give its kind.`);
    }
  }
  const loopSound = patch.loop?.sound;
  if (loopSound) requireClip(comp, loopSound);
  // The style first: an in or an out given with it takes that side.
  let timeline = tl;
  for (const side of ["both", "in", "out"] as const) if (style?.[side]) timeline = setTextMotion(timeline, compId, ids, style[side], side);
  // Off means off: a text also loses its own animation there, as with the inspector's "None".
  for (const side of ["in", "out"] as const) if (patch[side] === null) timeline = clearSide(timeline, compId, ids, side);
  if (moves.length) timeline = setMotion(timeline, compId, ids, patch);
  if (blur !== undefined) timeline = setMotionBlur(timeline, compId, ids, blur as number | null);
  const after = ops.getComposition(timeline, compId)!;
  const lines = ids.slice(0, 20).map((id) => `"${id}": ${motionText(ops.locateClip(after, id)!.clip) || "no movement"}`);
  const quiet = patch.loop && patch.loop.sync === "music" && !after.tracks.some((t) => !t.muted && !t.hidden && t.clips.some((c) => (c.type === "audio" || c.type === "video") && c.volume !== 0));
  return { timeline, clipIds: ids, message: `${lines.join("\n")}${quiet ? "\nThere is no sound in the composition yet, so what goes with the music stands still." : ""}` };
}

const easingText = (e: Easing) => (typeof e === "string" ? e : `bezier ${e.bezier.join(" ")}`);

/** A clip's movement in a line, for the agent. */
export function motionText(clip: Clip): string {
  const parts: string[] = [];
  const move = (name: string, m: MotionMove | undefined) => m && parts.push(`${name} ${m.kind} ${m.durationInFrames}f strength ${m.strength ?? MOTION_STRENGTH}${m.easing ? ` ${easingText(m.easing)}` : ""}`);
  move("in", clip.motion?.in);
  const loop = clip.motion?.loop;
  if (loop) parts.push(`loop ${loop.kind} strength ${loop.strength ?? MOTION_STRENGTH}${loop.speed ? ` ×${loop.speed}` : ""}${loop.sync === "music" ? ` with the ${loop.sound ? `sound of ${loop.sound}` : "music"}` : ""}`);
  move("out", clip.motion?.out);
  if (clip.type === "text") {
    for (const side of ["in", "out"] as const) {
      const a = clip.animation?.[side];
      if (a) parts.push(`text ${side} ${a.kind}${a.unit ? ` by ${a.unit} (${countParts(clip.text, a.unit)})` : ""} ${a.durationInFrames}f`);
    }
  }
  if (clip.motionBlur !== undefined) parts.push(`motion blur ${clip.motionBlur}`);
  return parts.join(", ");
}
