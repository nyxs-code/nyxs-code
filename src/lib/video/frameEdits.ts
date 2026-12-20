/**
 * Cropping, masking, covering and placing a clip's picture. The inspector, the handles over the video
 * and the agent's `frame` tool all make their edits here, so the same numbers give the same document.
 */
import { requireClip, requireComp, VideoToolError, type EditResult } from "./agentEdits";
import { COVER_NUMBERS, CROP_SIDES, FOCUS_NUMBERS, focusOf, framesPicture, isCover, isEmptyCrop, MASK_NUMBERS, type CoverEffect } from "./frameFields";
import { cropWindow, pictureBox, shownBox, type LookBox, type LookFit } from "./frameLook";
import type { FrameEdit } from "./frameTarget";
import { mainFace, type ReframeAnalysis } from "./reframe";
import * as ops from "./timelineOps";
import {
  clipEnd,
  clipFit,
  defaultTransform,
  isKeyframed,
  MASK_SHAPES,
  resolveCrop,
  resolveFocus,
  resolveMask,
  resolveTransform,
  type Animatable,
  type Asset,
  type Clip,
  type ClipCrop,
  type ClipFocus,
  type ClipMask,
  type Composition,
  type Effect,
  type Timeline,
  type Transform,
  type VideoClip,
} from "./timelineSchema";

type Json = Record<string, unknown>;

export function assetOf(tl: Timeline, clip: Clip): Asset | undefined {
  return "assetId" in clip ? tl.assets.find((a) => a.id === clip.assetId) : undefined;
}

/** Where the clip's picture is inside its box, which is as big as the composition. */
export const pictureOf = (comp: Pick<Composition, "width" | "height">, clip: Clip, asset: Asset | undefined, frame = 0, fit: LookFit = clipFit(clip)): LookBox =>
  pictureBox(comp, asset, fit, resolveFocus(clip, frame));

// ---- Values ----

/** A number set at a frame of the clip: a keyframed one gets (or moves) the keyframe there, as in
 *  the inspector, so dragging never throws an animation away. */
export function numberAt(current: Animatable<number> | undefined, frameInClip: number, value: number): Animatable<number> {
  if (!current || !isKeyframed(current)) return value;
  const rest = current.keyframes.filter((k) => k.frame !== frameInClip);
  const here = current.keyframes.find((k) => k.frame === frameInClip);
  return { keyframes: [...rest, here ? { ...here, value } : { frame: frameInClip, value, easing: "ease-in-out" as const }].sort((a, b) => a.frame - b.frame) };
}

/**
 * A number set while the picture holds still: the whole stretch takes it, from one cut or move to the next, so the
 * camera doesn't slide to a keyframe in the middle and back. Where it is moving, a keyframe as anywhere else. Two
 * keyframes on consecutive frames are a cut.
 */
export function stillAt(current: Animatable<number> | undefined, frameInClip: number, value: number): Animatable<number> {
  if (!current || !isKeyframed(current) || !current.keyframes.length) return value;
  const keys = current.keyframes;
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  const after = keys.findIndex((k) => k.frame > frameInClip);
  const before = (after < 0 ? keys.length : after) - 1;
  const at = Math.max(0, before);
  const next = keys[at + 1];
  const moving = before >= 0 && keys[at].frame !== frameInClip && next && (!same(keys[at].value, next.value) || next.frame - keys[at].frame === 1);
  if (moving) return numberAt(current, frameInClip, value);
  const goesOn = (a: number, b: number) => !!keys[a] && !!keys[b] && same(keys[a].value, keys[b].value) && keys[b].frame - keys[a].frame > 1;
  let first = at;
  let last = at;
  while (goesOn(first - 1, first)) first--;
  while (goesOn(last, last + 1)) last++;
  return { keyframes: keys.map((k, i) => (i >= first && i <= last ? { ...k, value } : k)) };
}

export type FocusValues = Partial<Record<(typeof FOCUS_NUMBERS)[number], number>>;

/** The focus with these numbers at a frame of the clip, in all the stretch where the picture holds still. */
export function focusAt(focus: ClipFocus, frameInClip: number, values: Readonly<FocusValues>): ClipFocus {
  const out = { ...focus };
  for (const name of FOCUS_NUMBERS) {
    const v = values[name];
    if (v !== undefined && Number.isFinite(v)) out[name] = stillAt(focus[name], frameInClip, tidy(v));
  }
  return out;
}

const tidy = (v: number) => Math.round(v * 1e5) / 1e5;

export const DEFAULT_BORDER = { width: 0.03, color: "#ffffff" } as const;

/** A mask of this shape that leaves most of the picture; what `from` already says is kept. */
export function maskOf(shape: ClipMask["shape"], from?: ClipMask): ClipMask {
  const kept = from ? { x: from.x, y: from.y, ...(from.feather !== undefined ? { feather: from.feather } : {}), ...(from.invert ? { invert: true } : {}), ...(from.border ? { border: from.border } : {}), ...(from.rotation !== undefined && shape !== "circle" ? { rotation: from.rotation } : {}) } : { x: 0.5, y: 0.5 };
  if (shape === "line") return { shape, ...kept };
  const width = from?.width ?? 0.8;
  if (shape === "circle") return { shape, ...kept, width };
  return { shape, ...kept, width, height: from?.height ?? 0.8, radius: from?.radius ?? 0.15 };
}

export const NEW_COVER: CoverEffect = { kind: "cover", shape: "rect", mode: "blur", amount: 0.4, x: 0.5, y: 0.5, width: 0.35, height: 0.25 };

// ---- Layouts ----

export const FRAME_LAYOUTS = ["full", "circle", "left", "right", "top", "bottom"] as const;
export type FrameLayout = (typeof FRAME_LAYOUTS)[number];
export const FRAME_CORNERS = ["bottom-right", "bottom-left", "top-right", "top-left"] as const;
export type FrameCorner = (typeof FRAME_CORNERS)[number];

/** The other half, for the second of two clips placed together. */
const OTHER_HALF: Partial<Record<FrameLayout, FrameLayout>> = { left: "right", right: "left", top: "bottom", bottom: "top" };

/** What must stay in sight, in shares of the source: a face, or the middle when there is none. */
export interface FrameFocus {
  x: number;
  y: number;
  /** The face's height, as a share of the source's. */
  size?: number;
}

/** Where the main face is over the frames that were looked at, or undefined without one. */
export function focusFrom(a: Pick<ReframeAnalysis, "width" | "height" | "frames">): FrameFocus | undefined {
  const faces = a.frames.map(mainFace).filter((f) => f !== null);
  if (!faces.length || !a.width || !a.height) return undefined;
  const mean = (of: (f: (typeof faces)[number]) => number) => faces.reduce((sum, f) => sum + of(f), 0) / faces.length;
  return { x: mean((f) => f.x + f.w / 2) / a.width, y: mean((f) => f.y + f.h / 2) / a.height, size: mean((f) => f.h) / a.height };
}

/** Where what shows of the clip is in the composition, not counting its turn. */
export function clipOnScreen(comp: Pick<Composition, "width" | "height">, clip: Clip, asset: Asset | undefined, frame = 0): LookBox {
  const b = shownBox(comp, pictureOf(comp, clip, asset, frame), resolveCrop(clip.crop, frame), resolveMask(clip.mask, frame));
  const t = resolveTransform(clip.transform, frame, comp);
  return { x: t.x + (b.x - comp.width / 2) * t.scale, y: t.y + (b.y - comp.height / 2) * t.scale, width: b.width * t.scale, height: b.height * t.scale };
}

/** The layout a clip is in, or null when it was placed by hand. */
export function layoutOf(comp: Pick<Composition, "width" | "height">, clip: Clip, asset: Asset | undefined): FrameLayout | null {
  if (resolveFocus(clip, 0)) return null;
  if (!clip.crop && !clip.mask && !clip.transform) return "full";
  const b = clipOnScreen(comp, clip, asset);
  const short = Math.min(comp.width, comp.height);
  if (clip.mask?.shape === "circle" && !clip.mask.invert) return Math.abs(b.width - short * CIRCLE.size) < 2 ? "circle" : null;
  if (clip.mask) return null;
  const { width: w, height: h } = comp;
  const is = (x: number, y: number, bw: number, bh: number) => Math.abs(b.x - x) < 3 && Math.abs(b.y - y) < 3 && Math.abs(b.width - bw) < 5 && Math.abs(b.height - bh) < 5;
  if (is(0, 0, w / 2, h)) return "left";
  if (is(w / 2, 0, w / 2, h)) return "right";
  if (is(0, 0, w, h / 2)) return "top";
  return is(0, h / 2, w, h / 2) ? "bottom" : null;
}

const CENTER: FrameFocus = { x: 0.5, y: 0.5 };
/** The circle's diameter and its distance to the edges, as shares of the composition's shorter side. */
const CIRCLE = { size: 0.36, margin: 0.05 };
/** The halves go one pixel past their edges, so no line of background shows where two meet. */
const BLEED = 1;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** The fields that put a clip in a layout. The whole picture is the starting point ("contain"), so a
 *  vertical video can fill a horizontal half and the other way round, never stretched. */
export function layoutPatch(comp: Pick<Composition, "width" | "height">, clip: Clip, asset: Asset | undefined, layout: FrameLayout, opts: { focus?: FrameFocus; corner?: FrameCorner } = {}): Partial<Clip> {
  const fits = clip.type === "video" || clip.type === "image";
  const clear = { crop: undefined, mask: undefined, transform: undefined, ...(fits ? { focus: undefined } : {}) };
  if (layout === "full") {
    const same = !asset?.width || !asset.height || Math.abs(asset.width / asset.height - comp.width / comp.height) < 0.01;
    return { ...clear, ...(fits ? { fit: same ? undefined : "cover" } : {}) } as Partial<Clip>;
  }
  const pic = pictureOf(comp, clip, asset, 0, fits ? "contain" : "fill");
  const fit = fits ? { fit: "contain" as const } : {};
  const focus = opts.focus ?? CENTER;
  const transform = (scale: number, at: { x: number; y: number }, center: { x: number; y: number }) => ({
    x: Math.round((at.x - (center.x - comp.width / 2) * scale) * 100) / 100,
    y: Math.round((at.y - (center.y - comp.height / 2) * scale) * 100) / 100,
    scale: tidy(scale),
    rotation: 0,
  });
  if (layout === "circle") {
    const side = Math.min(pic.width, pic.height);
    const d = focus.size ? clamp(focus.size * pic.height * 2.1, side * 0.35, side) : side * 0.9;
    const cx = clamp(pic.x + pic.width * focus.x, pic.x + d / 2, pic.x + pic.width - d / 2);
    const cy = clamp(pic.y + pic.height * focus.y, pic.y + d / 2, pic.y + pic.height - d / 2);
    const short = Math.min(comp.width, comp.height);
    const size = short * CIRCLE.size;
    const edge = short * CIRCLE.margin + size / 2;
    const corner = opts.corner ?? "bottom-right";
    const at = { x: corner.endsWith("right") ? comp.width - edge : edge, y: corner.startsWith("bottom") ? comp.height - edge : edge };
    const mask: ClipMask = { shape: "circle", x: tidy((cx - pic.x) / pic.width), y: tidy((cy - pic.y) / pic.height), width: tidy(d / side), ...(clip.mask?.border ? { border: clip.mask.border } : {}) };
    return { ...clear, ...fit, mask, transform: transform(size / d, at, { x: cx, y: cy }) } as Partial<Clip>;
  }
  const half = layout === "left" || layout === "right" ? { width: comp.width / 2, height: comp.height } : { width: comp.width, height: comp.height / 2 };
  const cell = { x: layout === "right" ? half.width : 0, y: layout === "bottom" ? half.height : 0 };
  const w = half.width + 2 * BLEED;
  const h = half.height + 2 * BLEED;
  const ww = Math.min(pic.width, (pic.height * w) / h);
  const wh = (ww * h) / w;
  const x = clamp(pic.x + pic.width * focus.x - ww / 2, pic.x, pic.x + pic.width - ww);
  const y = clamp(pic.y + pic.height * focus.y - wh / 2, pic.y, pic.y + pic.height - wh);
  const crop: ClipCrop = {
    left: tidy((x - pic.x) / pic.width),
    top: tidy((y - pic.y) / pic.height),
    right: tidy((pic.x + pic.width - x - ww) / pic.width),
    bottom: tidy((pic.y + pic.height - y - wh) / pic.height),
  };
  const at = { x: cell.x + half.width / 2, y: cell.y + half.height / 2 };
  return { ...clear, ...fit, crop: isEmptyCrop(crop) ? undefined : crop, transform: transform(w / ww, at, { x: x + ww / 2, y: y + wh / 2 }) } as Partial<Clip>;
}

function pictureClips(tl: Timeline, compId: string, ids: readonly string[]) {
  const comp = requireComp(tl, compId);
  return ids.map((id) => {
    const loc = requireClip(comp, id);
    if (loc.track.locked) throw new VideoToolError(`Track "${loc.track.name}" (${loc.track.id}) is locked. Unlock it first if the user wants it edited.`);
    if (!framesPicture(loc.clip)) throw new VideoToolError(`"${id}" is a ${loc.clip.type} clip: only video, image and scene clips can be cropped, masked, covered or placed.`);
    return loc;
  });
}

const overlaps = (a: Clip, b: Clip) => a.from < clipEnd(b) && b.from < clipEnd(a);

/** `baseId` from `baseFrom` and `overId` from `overFrom` on a track above it: where they are if that
 *  is so already, else on a track with room, or a new one. */
function stack(tl: Timeline, compId: string, baseId: string, baseFrom: number, overId: string, overFrom: number): Timeline {
  const comp = requireComp(tl, compId);
  const base = requireClip(comp, baseId);
  const over = requireClip(comp, overId);
  if (base.clip.from === baseFrom && over.clip.from === overFrom && over.trackIndex > base.trackIndex) return tl;
  // A clip that leaves its place has nothing before it to come from any more.
  const moved = (clip: Clip, from: number): Clip => {
    const { transitionIn, ...rest } = { ...clip, from } as Clip;
    return (from === clip.from && transitionIn ? { ...rest, transitionIn } : rest) as Clip;
  };
  let doc = ops.removeClips(tl, compId, [baseId, overId]);
  const put = (clip: Clip, from: number, own: string, above: number) => {
    const { tracks } = requireComp(doc, compId);
    const takes = (t: (typeof tracks)[number], i: number) =>
      i > above && !t.locked && !t.hidden && ops.trackAccepts(t.kind, clip.type) && ops.fitsInTrack(t, from, clip.durationInFrames);
    const room = tracks.find((t, i) => t.id === own && takes(t, i)) ?? (above >= 0 ? tracks.find(takes) : undefined);
    let trackId = room?.id ?? null;
    if (!trackId) {
      const added = ops.addTrack(doc, compId, "video", { index: (above >= 0 ? above : base.trackIndex) + 1 });
      doc = added.timeline;
      trackId = added.trackId;
    }
    doc = ops.addClip(doc, compId, trackId as string, moved(clip, from)).timeline;
    return requireComp(doc, compId).tracks.findIndex((t) => t.id === trackId);
  };
  put(over.clip, overFrom, over.track.id, put(base.clip, baseFrom, base.track.id, -1));
  return doc;
}

/**
 * Puts one clip in a layout, or two at once: the halves take one each, and in a circle the one with a
 * face (or the later one) goes over the other. Two that play one after the other then play together:
 * the second moves to a track above, at the first one's start.
 */
export function applyLayout(tl: Timeline, compId: string, input: { clip_ids: readonly string[]; layout: FrameLayout; corner?: FrameCorner; focus?: ReadonlyMap<string, FrameFocus> }): EditResult {
  const { layout } = input;
  if (!FRAME_LAYOUTS.includes(layout)) throw new VideoToolError(`layout must be one of ${FRAME_LAYOUTS.join(", ")}, got ${JSON.stringify(layout)}.`);
  if (input.corner !== undefined && !FRAME_CORNERS.includes(input.corner)) throw new VideoToolError(`corner must be one of ${FRAME_CORNERS.join(", ")}, got ${JSON.stringify(input.corner)}.`);
  const ids = [...new Set(input.clip_ids)];
  if (ids.length === 0) throw new VideoToolError("Pass the clips to place in clip_ids.");
  if (ids.length > 2 && layout !== "full") throw new VideoToolError(`A layout places one clip or two, not ${ids.length}.`);
  const locs = pictureClips(tl, compId, ids).sort((a, b) => a.clip.from - b.clip.from || a.trackIndex - b.trackIndex);
  const focus = (id: string) => input.focus?.get(id);
  const place = (doc: Timeline, id: string, as: FrameLayout) => {
    const comp = requireComp(doc, compId);
    const { clip } = requireClip(comp, id);
    return ops.updateClip(doc, compId, id, layoutPatch(comp, clip, assetOf(doc, clip), as, { focus: focus(id), corner: input.corner }));
  };
  let doc = tl;
  let moved = "";
  if (locs.length === 2 && layout !== "full") {
    let [first, second] = locs.map((l) => l.clip);
    if (layout === "circle" && focus(first.id)?.size && !focus(second.id)?.size) [first, second] = [second, first];
    const from = Math.min(first.from, second.from);
    const together = overlaps(first, second);
    // Side by side they don't cover each other, so clips that already play together stay put.
    if (!together || layout === "circle") doc = stack(doc, compId, first.id, together ? first.from : from, second.id, together ? second.from : from);
    if (!together) moved = ` They play together from frame ${from}.`;
    if (layout === "circle") doc = place(doc, second.id, "circle");
    else doc = place(place(doc, first.id, layout), second.id, OTHER_HALF[layout] as FrameLayout);
  } else for (const l of locs) doc = place(doc, l.clip.id, layout);
  const what = layout === "full" ? "fills the frame again" : layout === "circle" ? `in a circle, ${input.corner ?? "bottom-right"}` : `on the ${layout}`;
  return { timeline: doc, clipIds: ids, message: `Placed ${ids.map((id) => `"${id}"`).join(" and ")}: ${what}${ids.length === 2 && OTHER_HALF[layout] ? `, the other on the ${OTHER_HALF[layout]}` : ""}.${moved}` };
}

// ---- Crop, mask, covered areas ----

const NUMBER = (v: unknown) => typeof v === "number" || (typeof v === "object" && v !== null && "keyframes" in v);

function pick(input: Json, names: readonly string[]): Json {
  const out: Json = {};
  for (const name of names) {
    const v = input[name];
    if (v === undefined) continue;
    if (v !== null && !NUMBER(v)) throw new VideoToolError(`${name} must be a number or { keyframes: [...] }, got ${JSON.stringify(v)}.`);
    out[name] = v ?? undefined;
  }
  return out;
}

const compact = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export function setCrop(tl: Timeline, compId: string, clipId: string, crop: ClipCrop | undefined): Timeline {
  return ops.updateClip(tl, compId, clipId, { crop: isEmptyCrop(crop) ? undefined : compact(crop as ClipCrop) } as Partial<Clip>);
}

/** Makes what is left of the picture fill the frame, where it is at `frame` of the clip. */
export function fillFrame(tl: Timeline, compId: string, clipId: string, frame = 0): Timeline {
  const comp = requireComp(tl, compId);
  const { clip } = requireClip(comp, clipId);
  const w = cropWindow(comp, pictureOf(comp, clip, assetOf(tl, clip), frame), resolveCrop(clip.crop, frame));
  if (w.width < 1 || w.height < 1) return tl;
  const t = resolveTransform(clip.transform, frame, comp);
  const scale = Math.max(comp.width / w.width, comp.height / w.height);
  const a = (t.rotation * Math.PI) / 180;
  const dx = (w.x + w.width / 2 - comp.width / 2) * scale;
  const dy = (w.y + w.height / 2 - comp.height / 2) * scale;
  const round = (v: number) => Math.round(v * 100) / 100;
  const transform = {
    ...defaultTransform(comp),
    x: round(comp.width / 2 - (dx * Math.cos(a) - dy * Math.sin(a))),
    y: round(comp.height / 2 - (dx * Math.sin(a) + dy * Math.cos(a))),
    scale: tidy(scale),
    rotation: clip.transform?.rotation ?? 0,
  };
  return ops.updateClip(tl, compId, clipId, { transform } as Partial<Clip>);
}

export function setMask(tl: Timeline, compId: string, clipId: string, mask: ClipMask | undefined): Timeline {
  return ops.updateClip(tl, compId, clipId, { mask: mask && compact(mask) } as Partial<Clip>);
}

const setEffects = (tl: Timeline, compId: string, clipId: string, effects: Effect[]) => ops.updateClip(tl, compId, clipId, { effects: effects.length ? effects : undefined } as Partial<Clip>);

/** The covered areas of a clip, each with its place in the list of effects. */
export const coversOf = (clip: Pick<Clip, "effects">): { index: number; cover: CoverEffect }[] =>
  (clip.effects ?? []).flatMap((e, index) => (isCover(e) ? [{ index, cover: e }] : []));

/** A drag over the video: these numbers at the playhead. One that has keyframes gets one there; the
 *  rest of the animation stays. `held` is the focus as it was when its drag began: passing by another shot's point
 *  on the way must not join both. */
export function dragFrame(tl: Timeline, compId: string, clipId: string, target: FrameEdit["target"] | "transform" | "focus", values: Readonly<Record<string, number>>, playhead: number, held?: ClipFocus): Timeline {
  const comp = ops.getComposition(tl, compId);
  const clip = comp && ops.locateClip(comp, clipId)?.clip;
  if (!clip) return tl;
  const frame = clamp(Math.round(playhead - clip.from), 0, clip.durationInFrames - 1);
  const moved = <T extends object>(from: T): T => {
    const out = { ...from } as Record<string, unknown>;
    for (const [k, v] of Object.entries(values)) if (Number.isFinite(v)) out[k] = numberAt(out[k] as Animatable<number> | undefined, frame, tidy(v));
    return out as T;
  };
  if (target === "focus") {
    const focus = focusOf(clip);
    if (!focus) return tl;
    const patch: Partial<VideoClip> = { focus: focusAt(held ?? focus, frame, values) };
    const now = resolveTransform(clip.transform, frame, comp).scale;
    if (values.scale !== undefined && Math.abs(values.scale - now) > 1e-6) {
      const place = clip.transform ?? defaultTransform(comp);
      patch.transform = { ...place, scale: numberAt(place.scale, frame, tidy(values.scale)) };
    }
    return ops.updateClip(tl, compId, clipId, patch as Partial<Clip>);
  }
  if (target === "transform") return ops.updateClip(tl, compId, clipId, { transform: moved(clip.transform ?? defaultTransform(comp)) });
  if (target === "crop") return setCrop(tl, compId, clipId, moved(clip.crop ?? {}));
  if (target === "mask") return clip.mask ? setMask(tl, compId, clipId, moved(clip.mask)) : tl;
  const effect = clip.effects?.[target.cover];
  if (!effect || !isCover(effect)) return tl;
  return setEffects(tl, compId, clipId, (clip.effects ?? []).map((e, i) => (i === target.cover ? moved(effect) : e)));
}

/** A clip dragged, resized or turned over the video. The numbers the drag left alone aren't written:
 *  moving a clip that zooms adds nothing to its zoom. */
export function dragTransform(tl: Timeline, compId: string, clipId: string, to: Transform, playhead: number): Timeline {
  const comp = ops.getComposition(tl, compId);
  const clip = comp && ops.locateClip(comp, clipId)?.clip;
  if (!clip) return tl;
  const now = resolveTransform(clip.transform, clamp(Math.round(playhead - clip.from), 0, clip.durationInFrames - 1), comp);
  const values: Record<string, number> = {};
  // Captions have a place of their own when nothing says where they go.
  for (const [name, by] of [["x", 0.01], ["y", 0.01], ["scale", 0.0001], ["rotation", 0.01]] as const) {
    const v = to[name];
    if (typeof v === "number" && (!clip.transform || Math.abs(v - now[name]) > by)) values[name] = v;
  }
  return dragFrame(tl, compId, clipId, "transform", values, playhead);
}

const FRAME_ACTIONS = ["layout", "crop", "mask", "cover", "uncover", "center"] as const;

/** The agent's `frame` tool, and the panel's buttons through the same words. */
export function editFrame(tl: Timeline, compId: string, input: Json, faces?: ReadonlyMap<string, FrameFocus>, frame?: number): EditResult {
  const action = String(input.action ?? "");
  if (action === "layout") {
    const ids = Array.isArray(input.clip_ids) ? input.clip_ids.map(String) : input.clip_id !== undefined ? [String(input.clip_id)] : [];
    return applyLayout(tl, compId, { clip_ids: ids, layout: input.layout as FrameLayout, corner: input.corner as FrameCorner | undefined, focus: faces });
  }
  if (!(FRAME_ACTIONS as readonly string[]).includes(action)) throw new VideoToolError(`action must be one of ${FRAME_ACTIONS.join(", ")}, got ${JSON.stringify(input.action)}.`);
  const id = String(input.clip_id ?? "");
  const [{ clip }] = pictureClips(tl, compId, [id]);
  const done = (timeline: Timeline, message: string): EditResult => ({ timeline, clipIds: [id], message });
  if (action === "crop") {
    const sides = pick(input, CROP_SIDES);
    if (!Object.keys(sides).length && input.reset !== true && input.fill !== true) throw new VideoToolError("Pass what to cut off in left, top, right and bottom (0.1 = a tenth of the picture), reset: true, or fill: true.");
    let doc = setCrop(tl, compId, id, input.reset === true ? (sides as ClipCrop) : { ...clip.crop, ...(sides as ClipCrop) });
    if (input.fill === true) doc = fillFrame(doc, compId, id);
    const now = requireClip(requireComp(doc, compId), id).clip.crop;
    return done(doc, now ? `Cropped "${id}": ${CROP_SIDES.map((s) => `${s} ${typeof now[s] === "object" ? "animated" : (now[s] ?? 0)}`).join(", ")}${input.fill === true ? "; what is left fills the frame" : ""}.` : `"${id}" shows its whole picture.`);
  }
  if (action === "mask") {
    if (input.shape === "none") return done(setMask(tl, compId, id, undefined), `Took the mask off "${id}".`);
    const shape = (input.shape ?? clip.mask?.shape) as ClipMask["shape"];
    if (!MASK_SHAPES.includes(shape)) throw new VideoToolError(`shape must be one of ${MASK_SHAPES.join(", ")} or none, got ${JSON.stringify(input.shape)}.`);
    const base = clip.mask?.shape === shape ? clip.mask : maskOf(shape, clip.mask);
    const rest: Partial<ClipMask> = {};
    if (input.radius !== undefined) rest.radius = Number(input.radius);
    if (input.invert !== undefined) rest.invert = input.invert === true ? true : undefined;
    if (input.border !== undefined) rest.border = !input.border || (input.border as { width?: unknown }).width === 0 ? undefined : { ...DEFAULT_BORDER, ...clip.mask?.border, ...(input.border as object) };
    const mask = { ...base, ...pick(input, MASK_NUMBERS), ...rest } as ClipMask;
    return done(setMask(tl, compId, id, mask), `"${id}" shows ${mask.invert ? "everything but " : ""}${shape === "line" ? "one side of a line" : `a ${shape === "rect" ? "rectangle" : "circle"}`}.`);
  }
  const covers = coversOf(clip);
  const which = () => {
    const n = Number(input.index);
    if (!covers[n]) throw new VideoToolError(covers.length ? `"${id}" has ${covers.length} covered areas: index goes from 0 to ${covers.length - 1}.` : `"${id}" has no covered areas.`);
    return covers[n];
  };
  if (action === "uncover") {
    const gone = input.index === undefined ? covers.map((c) => c.index) : [which().index];
    if (!gone.length) throw new VideoToolError(`"${id}" has no covered areas.`);
    return done(setEffects(tl, compId, id, (clip.effects ?? []).filter((_, i) => !gone.includes(i))), `Uncovered ${gone.length === 1 ? "an area" : `${gone.length} areas`} of "${id}": what was under ${gone.length === 1 ? "it" : "them"} shows again.`);
  }
  if (action === "center") {
    if (clip.type !== "video" && clip.type !== "image") throw new VideoToolError(`"${id}" is a ${clip.type} clip: only a video or an image has a part of its picture to choose.`);
    const values: Record<string, number> = {};
    for (const name of FOCUS_NUMBERS) {
      if (input[name] === undefined) continue;
      if (typeof input[name] !== "number" || !Number.isFinite(input[name])) throw new VideoToolError(`${name} must be a number, got ${JSON.stringify(input[name])}. To animate it use keyframe, with the path focus.${name}.`);
      values[name] = input[name] as number;
    }
    if (!Object.keys(values).length) throw new VideoToolError("Pass x and y (the point of the picture to center, shares of it, 0.5 the middle) or zoom (1 fills the frame).");
    const focus = focusAt(clip.focus ?? { x: 0.5, y: 0.5 }, clamp(Math.round(frame ?? 0), 0, clip.durationInFrames - 1), values);
    return done(ops.updateClip(tl, compId, id, { fit: "cover", focus } as Partial<Clip>), `"${id}" is centered on another point of its picture, in all the stretch where it holds still at that frame.`);
  }
  const at = input.index === undefined ? null : which();
  const next = compact({
    ...(at?.cover ?? NEW_COVER),
    ...pick(input, COVER_NUMBERS),
    ...(input.shape !== undefined ? { shape: input.shape } : {}),
    ...(input.mode !== undefined ? { mode: input.mode } : {}),
    ...(input.color !== undefined ? { color: input.color, mode: input.mode ?? "color" } : {}),
  }) as CoverEffect;
  if (next.shape !== "rect" && next.shape !== "circle") throw new VideoToolError(`shape must be rect or circle, got ${JSON.stringify(input.shape)}.`);
  if (next.mode !== "blur" && next.mode !== "color") throw new VideoToolError(`mode must be blur or color, got ${JSON.stringify(input.mode)}.`);
  const effects = at ? (clip.effects ?? []).map((e, i) => (i === at.index ? next : e)) : [...(clip.effects ?? []), next];
  return done(setEffects(tl, compId, id, effects), `${at ? "Changed" : "Covered"} an area of "${id}" (${next.mode === "blur" ? "blurred" : next.color ?? "#000000"}), number ${at ? Number(input.index) : covers.length}. Look at the frames where what it hides moves.`);
}
