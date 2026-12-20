/**
 * The crop, the mask and the covered areas of a clip as fields of the document: which of their
 * numbers can have keyframes, how those move with a cut, and which ones are about what the file
 * shows. No edits here (`frameEdits.ts`) and no drawing (`frameLook.ts`): `timelineOps` imports it.
 */
import { resolveAnimatable, type Animatable, type Clip, type ClipCrop, type ClipMask, type Effect } from "./timelineSchema";

export type CoverEffect = Extract<Effect, { kind: "cover" }>;

export const CROP_SIDES = ["left", "top", "right", "bottom"] as const;
export type CropSide = (typeof CROP_SIDES)[number];
export const MASK_NUMBERS = ["x", "y", "width", "height", "rotation", "feather"] as const;
export type MaskNumber = (typeof MASK_NUMBERS)[number];
export const COVER_NUMBERS = ["x", "y", "width", "height", "rotation", "amount"] as const;
export type CoverNumber = (typeof COVER_NUMBERS)[number];

/** Which point of the picture is in the middle (`ClipFocus`). */
export const FOCUS_NUMBERS = ["x", "y", "zoom"] as const;
export const focusOf = (clip: Clip) => (clip.type === "video" || clip.type === "image" ? clip.focus : undefined);

/** The clips that have a picture to crop, mask or cover. */
export const framesPicture = (clip: Pick<Clip, "type">): boolean => clip.type === "video" || clip.type === "image" || clip.type === "scene";

export const isCover = (e: Effect): e is CoverEffect => e.kind === "cover";

type Map = (a: Animatable<number>) => Animatable<number>;

function mapped<T extends object>(target: T, names: readonly string[], fn: Map): T {
  const out = { ...target } as Record<string, unknown>;
  for (const name of names) if (out[name] !== undefined) out[name] = fn(out[name] as Animatable<number>);
  return out as T;
}

/** Every animatable number of the clip's crop, mask, focus and covered areas through `fn`. */
export function mapFrameNumbers(clip: Clip, fn: Map): Clip {
  const cutout = clip.type === "video" || clip.type === "image" ? clip.cutout : undefined;
  const focus = focusOf(clip);
  if (!clip.crop && !clip.mask && !focus && cutout?.blur === undefined && !clip.effects?.some(isCover)) return clip;
  return {
    ...clip,
    ...(clip.crop ? { crop: mapped(clip.crop, CROP_SIDES, fn) } : {}),
    ...(clip.mask ? { mask: mapped(clip.mask, MASK_NUMBERS, fn) } : {}),
    ...(cutout ? { cutout: mapped(cutout, ["blur"], fn) } : {}),
    ...(focus ? { focus: mapped(focus, FOCUS_NUMBERS, fn) } : {}),
    ...(clip.effects ? { effects: clip.effects.map((e) => (isCover(e) ? mapped(e, COVER_NUMBERS, fn) : e)) } : {}),
  } as Clip;
}

/** The same clip with those numbers as they are at `frame`, for a picture that holds that frame. */
export const heldFrameNumbers = (clip: Clip, frame: number): Clip => mapFrameNumbers(clip, (a) => resolveAnimatable(a, frame));

/** "mask.x", "crop.left"; the covered areas are effects, with the effects' own paths. */
export function frameNumber(clip: Clip, path: string): Animatable<number> | undefined {
  const [field, name] = path.split(".");
  if (field === "crop") return clip.crop?.[name as CropSide];
  if (field === "mask") return clip.mask?.[name as MaskNumber];
  if (path === "cutout.blur" && (clip.type === "video" || clip.type === "image")) return clip.cutout?.blur;
  if (field === "focus") return focusOf(clip)?.[name as (typeof FOCUS_NUMBERS)[number]];
  return undefined;
}

/** Null when the path isn't one of these, or the clip has no mask to put the number in. */
export function withFrameNumber(clip: Clip, path: string, value: Animatable<number>): Clip | null {
  const [field, name] = path.split(".");
  if (field === "crop" && (CROP_SIDES as readonly string[]).includes(name)) return { ...clip, crop: { ...clip.crop, [name]: value } } as Clip;
  if (field === "mask" && clip.mask && (MASK_NUMBERS as readonly string[]).includes(name)) return { ...clip, mask: { ...clip.mask, [name]: value } } as Clip;
  if (path === "cutout.blur" && (clip.type === "video" || clip.type === "image") && clip.cutout) return { ...clip, cutout: { ...clip.cutout, blur: value } };
  if (field === "focus" && (clip.type === "video" || clip.type === "image") && (FOCUS_NUMBERS as readonly string[]).includes(name)) {
    return { ...clip, focus: { x: 0.5, y: 0.5, ...clip.focus, [name]: value } };
  }
  return null;
}

/** The paths this clip can have keyframes on, besides the transform's and the opacity. */
export function framePaths(clip: Clip): string[] {
  if (!framesPicture(clip)) return [];
  return [...CROP_SIDES.map((s) => `crop.${s}`), ...(clip.mask ? MASK_NUMBERS.filter((m) => maskHas(clip.mask as ClipMask, m)).map((m) => `mask.${m}`) : []), ...((clip.type === "video" || clip.type === "image") && clip.cutout?.behind === "blur" ? ["cutout.blur"] : []), ...(clip.type === "video" || clip.type === "image" ? FOCUS_NUMBERS.map((n) => `focus.${n}`) : [])];
}

export function maskHas(mask: Pick<ClipMask, "shape">, name: MaskNumber): boolean {
  return mask.shape !== "line" || (name !== "width" && name !== "height");
}

/** The names a covered area's numbers have inside its effect ("effects.0.x"). */
export const coverPaths = (index: number): string[] => COVER_NUMBERS.map((name) => `effects.${index}.${name}`);

/** Nothing cut off: the field can go. */
export function isEmptyCrop(crop: ClipCrop | undefined): boolean {
  return !crop || CROP_SIDES.every((s) => crop[s] === undefined || crop[s] === 0);
}

/**
 * What a clip has that was placed looking at what its file shows: over another file it may fall
 * anywhere, so whoever replaces the file decides. `covers` matter most: one that no longer falls on
 * the face or the number plate it hid leaves it in plain sight, so never keep them without saying so.
 */
export interface ContentFields {
  crop: boolean;
  mask: boolean;
  covers: number;
}

export function contentFields(clip: Clip): ContentFields {
  return { crop: !isEmptyCrop(clip.crop), mask: !!clip.mask, covers: clip.effects?.filter(isCover).length ?? 0 };
}

/** The clip without the ones named. The size and the place (transform) are the layout's: they stay. */
export function withoutContentFields(clip: Clip, drop: { crop?: boolean; mask?: boolean; covers?: boolean } = { crop: true, mask: true, covers: true }): Clip {
  const out = { ...clip } as Clip;
  if (drop.crop) delete out.crop;
  if (drop.mask) delete out.mask;
  if (drop.covers && out.effects) {
    const effects = out.effects.filter((e) => !isCover(e));
    if (effects.length) out.effects = effects;
    else delete out.effects;
  }
  return out;
}

/** Whether the clip has the part those handles adjust. */
export function coversPart(clip: Clip, target: "crop" | "mask" | { cover: number }): boolean {
  if (!framesPicture(clip)) return false;
  if (target === "crop") return true;
  if (target === "mask") return !!clip.mask;
  const effect = clip.effects?.[target.cover];
  return !!effect && isCover(effect);
}
