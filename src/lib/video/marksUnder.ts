/**
 * Which clips are under what the user drew, from the top one down, and which part of each. The player's
 * page says where each box is (`ClipQuad`), with every animation applied; what shows of a picture inside
 * its box (fit, crop, mask) comes from the document, as the engine draws it.
 */
import { clipLabel } from "./editorSelection";
import { pictureBox, showsAt, shownBox, type LookBox } from "./frameLook";
import type { MarkBox, MarkPoint, MarkSamples, MarkShape } from "./marks";
import type { ClipQuad, UnderAnswer } from "./playerProtocol";
import { clipFit, resolveAnimatable, resolveCrop, resolveFocus, resolveMask, type Clip, type ClipType, type Composition, type Timeline } from "./timelineSchema";

export interface UnderClip {
  id: string;
  type: ClipType;
  trackId: string;
  label?: string;
  /** How much of the mark is over it, 0..1. */
  share: number;
  /** The mark stops just short of it. */
  near?: boolean;
  /** The part of its picture (its box, for a text or a shape) the mark is over, in shares of it. */
  part: MarkBox;
  /** A closed area: how much of what shows of the clip is inside, 0..1. */
  covers?: number;
}

/** What names more than this stops helping. */
const MOST_CLIPS = 8;
/** Under this opacity nobody pointed at it. */
const UNSEEN = 0.04;

const two = (v: number) => Math.round(v * 100) / 100;
const unit = (v: number) => Math.min(1, Math.max(0, v));

/** From the composition to a clip's own box, in pixels of the box. */
function intoBox({ quad: [o, right, down], width, height }: ClipQuad): { at(p: MarkPoint): MarkPoint; area: number } | null {
  const ax = right.x - o.x;
  const ay = right.y - o.y;
  const bx = down.x - o.x;
  const by = down.y - o.y;
  const det = ax * by - ay * bx;
  if (Math.abs(det) < 1 || !(width > 0) || !(height > 0)) return null;
  return {
    area: Math.abs(det),
    at: (p) => {
      const dx = p.x - o.x;
      const dy = p.y - o.y;
      return { x: ((dx * by - dy * bx) / det) * width, y: ((ax * dy - ay * dx) / det) * height };
    },
  };
}

/** What of a clip can be pointed at, in its box: where its picture is and whether it shows at a point. */
function surface(tl: Timeline, clip: Clip, quad: ClipQuad, frame: number): { whole: LookBox; shown: LookBox; shows(p: MarkPoint): boolean } {
  const box = { width: quad.width, height: quad.height };
  const full: LookBox = { x: 0, y: 0, ...box };
  const within = (b: LookBox, p: MarkPoint) => p.x >= b.x && p.y >= b.y && p.x <= b.x + b.width && p.y <= b.y + b.height;
  if (clip.type !== "video" && clip.type !== "image" && clip.type !== "scene") return { whole: full, shown: full, shows: (p) => within(full, p) };
  const asset = "assetId" in clip ? tl.assets.find((a) => a.id === clip.assetId) : undefined;
  const picture = pictureBox(box, asset, clipFit(clip), resolveFocus(clip, frame));
  const crop = resolveCrop(clip.crop, frame);
  const mask = resolveMask(clip.mask, frame);
  return { whole: picture, shown: shownBox(box, picture, crop, mask), shows: (p) => within(full, p) && within(picture, p) && showsAt(box, picture, crop, mask, p) };
}

/** `samples` must be the points the page was asked about: `on` and then `near`. */
export function clipsUnder(tl: Timeline, comp: Composition, answer: UnderAnswer, shape: MarkShape, samples: MarkSamples): UnderClip[] {
  const drawn = new Map(answer.clips.map((c) => [c.id, c]));
  const { on, near, each } = samples;
  const out: UnderClip[] = [];
  for (let i = comp.tracks.length - 1; i >= 0; i--) {
    const track = comp.tracks[i];
    if (track.hidden) continue;
    for (const clip of track.clips) {
      const quad = drawn.get(clip.id);
      const space = quad && intoBox(quad);
      if (!quad || !space) continue;
      const at = answer.frame - clip.from;
      if (clip.opacity !== undefined && resolveAnimatable(clip.opacity, at) < UNSEEN) continue;
      const { whole, shown, shows } = surface(tl, clip, quad, at);
      const empty = new Set(quad.empty);
      const hits = (points: MarkPoint[], first: number) => points.map(space.at).filter((p, n) => !empty.has(first + n) && shows(p));
      let found = hits(on, 0);
      const share = found.length / on.length;
      const beside = !found.length;
      if (beside) found = hits(near, on.length);
      if (!found.length) continue;
      const label = clipLabel(tl, clip);
      const under: UnderClip = { id: clip.id, type: clip.type, trackId: track.id, ...(label ? { label } : {}), share: two(share), part: partOf(found, whole, shape, space.at) };
      if (beside) under.near = true;
      // Where a scene paints, inside its frame, is only known at the points asked about.
      const visible = (space.area * shown.width * shown.height) / (quad.width * quad.height);
      if (each && visible > 0 && clip.type !== "scene") under.covers = two(unit((share * on.length * each) / visible));
      out.push(under);
      if (out.length >= MOST_CLIPS) return out;
    }
  }
  return out;
}

/** The part of the picture the points are over; an area's goes to its edges, not to its last point inside. */
function partOf(found: MarkPoint[], whole: LookBox, shape: MarkShape, into: (p: MarkPoint) => MarkPoint): MarkBox {
  let points = found;
  if (shape.kind === "zone") {
    const { x, y, width, height } = shape.box;
    points = [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }].map(into);
  }
  const xs = points.map((p) => unit((p.x - whole.x) / whole.width));
  const ys = points.map((p) => unit((p.y - whole.y) / whole.height));
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x: two(x), y: two(y), width: two(Math.max(...xs) - x), height: two(Math.max(...ys) - y) };
}
