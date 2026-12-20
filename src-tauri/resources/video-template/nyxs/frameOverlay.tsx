// The handles over the video for a clip's crop, its mask or one of the areas it covers: what the
// inspector's "Adjust on the video" opens. The drawing and the numbers come from engine/frameLook.ts.
import React, { useRef } from "react";
import { resolveCover, resolveCrop, resolveFocus, resolveMask } from "./engine/schema";
import type { Asset, Clip, Composition, ResolvedTransform, Timeline } from "./engine/schema";
import { cropWindow, fromShape, lineEnds, shapePath, shapePx, shortSide, showsAt, shownBox, toShape, type LookBox, type LookPoint, type MaskShapePx } from "./engine/frameLook";
import { clipPicture } from "./engine/pictureFrame";

/** What is being adjusted. The app keeps the same words in src/lib/video/frameTarget.ts. */
export type FrameEdit = { clipId: string; target: "crop" | "mask" | { cover: number } };
/** And what a drag of the clip itself can change besides: which part of its picture is seen. */
export type PlayerEdit = FrameEdit | { clipId: string; target: "focus" };
/** The numbers a drag has changed, by name ("x", "width", "left"…). */
export type FrameValues = Record<string, number>;

export type ScreenRect = { left: number; top: number; width: number; height: number };

const ACCENT = "#7C9CFF";
const HANDLE = 10;
/** A handle takes the pointer a little past what is drawn, so a finger or a small window can hit it. */
const GRAB = 11;
/** How far the turning handle sits from the shape, in screen pixels. */
const TURN = 28;
/** The smallest a crop leaves, as a share of the picture. */
const LEAST = 0.02;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** From the clip's own box (composition pixels, from its corner) to the screen, and back. */
export interface ClipSpace {
  toScreen: (p: LookPoint) => LookPoint;
  toBox: (p: LookPoint) => LookPoint;
  /** Screen pixels per pixel of the box. */
  scale: number;
  /** The box as an SVG transform, to draw its paths in place. */
  matrix: string;
}

export function clipSpace(t: ResolvedTransform, box: { width: number; height: number }, rect: ScreenRect, composition: Pick<Composition, "width">): ClipSpace {
  const k = rect.width / composition.width;
  const scale = Math.max(1e-6, k * t.scale);
  const a = (t.rotation * Math.PI) / 180;
  const cos = Math.cos(a) * scale;
  const sin = Math.sin(a) * scale;
  const ox = t.anchor === "center" ? box.width / 2 : 0;
  const oy = t.anchor === "center" ? box.height / 2 : 0;
  const left = rect.left + t.x * k;
  const top = rect.top + t.y * k;
  const e = left - ox * cos + oy * sin;
  const f = top - ox * sin - oy * cos;
  return {
    scale,
    matrix: `matrix(${cos} ${sin} ${-sin} ${cos} ${e} ${f})`,
    toScreen: (p) => ({ x: e + p.x * cos - p.y * sin, y: f + p.x * sin + p.y * cos }),
    toBox: (p) => {
      const dx = p.x - e;
      const dy = p.y - f;
      return { x: (dx * cos + dy * sin) / (scale * scale), y: (-dx * sin + dy * cos) / (scale * scale) };
    },
  };
}

/** The turning handle of what `shownOutline` draws: from the middle of its top edge, upwards. */
export function turnHandle(outline: { box: LookBox; corners: LookPoint[]; round: boolean }, space: ClipSpace): { from: LookPoint; to: LookPoint } {
  const [a, b] = outline.corners;
  const top = outline.round ? { x: outline.box.x + outline.box.width / 2, y: outline.box.y } : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  return { from: space.toScreen(top), to: space.toScreen({ x: top.x, y: top.y - TURN / space.scale }) };
}

/** What shows of a clip and the outline to select it by: the mask's edge, the crop's, or the box. */
export function shownOutline(clip: Clip, asset: Asset | undefined, composition: Composition, frame: number): { box: LookBox; path: string; corners: LookPoint[]; round: boolean } | null {
  const picture = clipPicture(clip, asset, composition, frame);
  const crop = resolveCrop(clip.crop, frame);
  const mask = resolveMask(clip.mask, frame);
  if (!crop && !mask) return null;
  const box = shownBox(composition, picture, crop, mask);
  if (mask && !mask.invert && mask.shape !== "line") {
    const s = shapePx(picture, mask);
    const c = mask.shape === "circle" ? Math.SQRT1_2 : 1;
    return { box, round: mask.shape === "circle", path: shapePath(mask.shape, s), corners: [[-c, -c], [c, -c], [c, c], [-c, c]].map(([x, y]) => fromShape(s, (x * s.width) / 2, (y * s.height) / 2)) };
  }
  const { x, y, width: w, height: h } = box;
  return { box, round: false, path: `M${x} ${y}h${w}v${h}h${-w}Z`, corners: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] };
}

/** Whether a press on the screen lands on what still shows of the clip. */
export function pressOnClip(clip: Clip, asset: Asset | undefined, composition: Composition, t: ResolvedTransform, frame: number, rect: ScreenRect, at: LookPoint): boolean {
  if (!clip.crop && !clip.mask) return true;
  return showsAt(composition, clipPicture(clip, asset, composition, frame), resolveCrop(clip.crop, frame), resolveMask(clip.mask, frame), clipSpace(t, composition, rect, composition).toBox(at));
}

/** The timeline with a drag's numbers in place, for the picture to follow the pointer. */
export function withFrameValues(timeline: Timeline, compositionId: string, edit: PlayerEdit, values: FrameValues): Timeline {
  const change = (clip: Clip): Clip => {
    if (edit.target === "focus") {
      const { scale, ...point } = values;
      if ((clip.type !== "video" && clip.type !== "image") || !clip.focus) return clip;
      const { width, height } = timeline.compositions.find((c) => c.id === compositionId) as Composition;
      const place = scale === undefined ? {} : { transform: { x: width / 2, y: height / 2, rotation: 0, ...clip.transform, scale } };
      return { ...clip, ...place, focus: { ...clip.focus, ...point } };
    }
    if (edit.target === "crop") return { ...clip, crop: { ...clip.crop, ...values } } as Clip;
    if (edit.target === "mask") return clip.mask ? ({ ...clip, mask: { ...clip.mask, ...values } } as Clip) : clip;
    const { cover } = edit.target;
    return { ...clip, effects: clip.effects?.map((e, i) => (i === cover && e.kind === "cover" ? { ...e, ...values } : e)) } as Clip;
  };
  return {
    ...timeline,
    compositions: timeline.compositions.map((c) =>
      c.id !== compositionId ? c : { ...c, tracks: c.tracks.map((tr) => ({ ...tr, clips: tr.clips.map((cl) => (cl.id === edit.clipId ? change(cl) : cl)) })) },
    ),
  };
}

/** A clip whose picture is seen through its frame (`focus`), with the frame where it was: dragging it moves the
 *  picture inside, and what is behind never shows. */
export interface InsideFrame {
  /** Where the picture is in the frame, and the frame, in its own pixels. */
  picture: LookBox;
  frame: { width: number; height: number };
  zoom: number;
}

/** Null for a clip somebody has moved, turned or made smaller than the video: that one is moved itself. */
export function insideFrame(clip: Clip, asset: Asset | undefined, composition: Composition, frame: number, t: ResolvedTransform): InsideFrame | null {
  const focus = resolveFocus(clip, frame);
  const still = Math.abs(t.x - composition.width / 2) < 1 && Math.abs(t.y - composition.height / 2) < 1 && t.rotation === 0 && t.scale >= 1 && t.anchor === "center";
  if (!focus || !still || !asset?.width || !asset.height) return null;
  return { picture: clipPicture(clip, asset, composition, frame), frame: { width: composition.width, height: composition.height }, zoom: Math.max(1, focus.zoom) };
}

/** The point of the picture that is left in the middle when it is moved this many pixels, as far as it reaches. */
export function movedInside({ picture, frame }: InsideFrame, dx: number, dy: number): FrameValues {
  const along = (at: number, size: number, room: number, by: number) => {
    const half = Math.min(0.5, room / size / 2);
    return clamp((room / 2 - at - by) / size, half, 1 - half);
  };
  return { x: along(picture.x, picture.width, frame.width, dx), y: along(picture.y, picture.height, frame.height, dy) };
}

/** The same picture `ratio` times as big: closer, or farther until it fills the frame and no more. Past that the clip
 *  itself gets smaller, as any other. */
export function sizedInside({ zoom }: InsideFrame, ratio: number, rounded: boolean): FrameValues {
  const whole = rounded ? Math.round(zoom * ratio * 20) / 20 : zoom * ratio;
  return { zoom: Math.max(1, whole), scale: clamp(whole, 0.01, 1) };
}

type Grip = { kind: "move" | "turn" | "size" } | { kind: "edge"; x: -1 | 0 | 1; y: -1 | 0 | 1 };
type Held = { grip: Grip; from: LookPoint; shape: MaskShapePx | null; window: LookBox; values: FrameValues };

const EDGES: { x: -1 | 0 | 1; y: -1 | 0 | 1; cursor: string }[] = [
  { x: -1, y: -1, cursor: "nwse-resize" },
  { x: 0, y: -1, cursor: "ns-resize" },
  { x: 1, y: -1, cursor: "nesw-resize" },
  { x: 1, y: 0, cursor: "ew-resize" },
  { x: 1, y: 1, cursor: "nwse-resize" },
  { x: 0, y: 1, cursor: "ns-resize" },
  { x: -1, y: 1, cursor: "nesw-resize" },
  { x: -1, y: 0, cursor: "ew-resize" },
];

export const FrameOverlay: React.FC<{
  composition: Composition;
  clip: Clip;
  asset: Asset | undefined;
  transform: ResolvedTransform;
  target: FrameEdit["target"];
  frame: number;
  rect: ScreenRect;
  onDrag: (values: FrameValues, done: boolean) => void;
}> = ({ composition, clip, asset, transform, target, frame, rect, onDrag }) => {
  const held = useRef<Held | null>(null);
  const picture = clipPicture(clip, asset, composition, frame);
  const side = shortSide(picture);
  const space = clipSpace(transform, composition, rect, composition);
  const effect = typeof target === "object" ? clip.effects?.[target.cover] : undefined;
  const cover = effect?.kind === "cover" ? resolveCover(effect, frame) : undefined;
  const mask = target === "mask" ? resolveMask(clip.mask, frame) : undefined;
  const look = cover ?? mask;
  const shape = look ? shapePx(picture, look) : null;
  const window = cropWindow(composition, picture, resolveCrop(clip.crop, frame));
  if (target !== "crop" && (!look || !shape)) return null;

  const grab = (grip: Grip) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    held.current = { grip, from: space.toBox({ x: e.clientX, y: e.clientY }), shape, window, values: {} };
    e.currentTarget.ownerDocument.querySelector("[data-nyxs-frame-overlay]")?.setPointerCapture(e.pointerId);
  };

  const cropped = (w: LookBox): FrameValues => {
    const share = (v: number) => clamp(v, 0, 1);
    // An edge left where the picture leaves the frame is no cut: the hidden part stays, for another format.
    const all = cropWindow(composition, picture, undefined);
    const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
    return {
      left: near(w.x, all.x) ? 0 : share((w.x - picture.x) / picture.width),
      top: near(w.y, all.y) ? 0 : share((w.y - picture.y) / picture.height),
      right: near(w.x + w.width, all.x + all.width) ? 0 : share((picture.x + picture.width - w.x - w.width) / picture.width),
      bottom: near(w.y + w.height, all.y + all.height) ? 0 : share((picture.y + picture.height - w.y - w.height) / picture.height),
    };
  };

  const move = (e: React.PointerEvent): FrameValues | null => {
    const h = held.current;
    if (!h) return null;
    const p = space.toBox({ x: e.clientX, y: e.clientY });
    const dx = p.x - h.from.x;
    const dy = p.y - h.from.y;
    if (target === "crop") {
      const all = cropWindow(composition, picture, undefined);
      const w = h.window;
      if (h.grip.kind !== "edge") return cropped({ ...w, x: clamp(w.x + dx, all.x, all.x + all.width - w.width), y: clamp(w.y + dy, all.y, all.y + all.height - w.height) });
      const leastW = Math.min(w.width, picture.width * LEAST);
      const leastH = Math.min(w.height, picture.height * LEAST);
      let [x0, y0, x1, y1] = [w.x, w.y, w.x + w.width, w.y + w.height];
      if (h.grip.x < 0) x0 = clamp(x0 + dx, all.x, x1 - leastW);
      if (h.grip.x > 0) x1 = clamp(x1 + dx, x0 + leastW, all.x + all.width);
      if (h.grip.y < 0) y0 = clamp(y0 + dy, all.y, y1 - leastH);
      if (h.grip.y > 0) y1 = clamp(y1 + dy, y0 + leastH, all.y + all.height);
      return cropped({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
    }
    const s = h.shape as MaskShapePx;
    if (h.grip.kind === "move") {
      let cx = s.cx + dx;
      let cy = s.cy + dy;
      // It sticks to the picture's middle within 6 screen pixels, as clips do to the frame's.
      if (!e.altKey) {
        if (Math.abs(cx - picture.x - picture.width / 2) * space.scale < 6) cx = picture.x + picture.width / 2;
        if (Math.abs(cy - picture.y - picture.height / 2) * space.scale < 6) cy = picture.y + picture.height / 2;
      }
      return { x: (cx - picture.x) / picture.width, y: (cy - picture.y) / picture.height };
    }
    if (h.grip.kind === "turn") {
      const a0 = Math.atan2(h.from.y - s.cy, h.from.x - s.cx);
      const a1 = Math.atan2(p.y - s.cy, p.x - s.cx);
      let rotation = s.rotation + ((a1 - a0) * 180) / Math.PI;
      if (e.shiftKey) rotation = Math.round(rotation / 15) * 15;
      return { rotation: ((((rotation + 180) % 360) + 360) % 360) - 180 };
    }
    const q0 = toShape(s, h.from);
    const q = toShape(s, p);
    const ratio = Math.hypot(q.x, q.y) / Math.max(1, Math.hypot(q0.x, q0.y));
    const least = 12 / space.scale;
    if (mask?.shape === "circle" || e.shiftKey) {
      const k = Math.max(ratio, least / Math.min(s.width, s.height));
      const width = (s.width * k) / side;
      // A mask without a height of its own is as high as it is wide, and stays so.
      return target === "mask" && clip.mask?.height === undefined ? { width } : { width, height: (s.height * k) / side };
    }
    const round = look?.shape === "circle" ? Math.SQRT2 : 1;
    return { width: Math.max(least, 2 * Math.abs(q.x) * round) / side, height: Math.max(least, 2 * Math.abs(q.y) * round) / side };
  };

  const onMove = (e: React.PointerEvent) => {
    const values = move(e);
    if (!values || !held.current) return;
    held.current.values = values;
    onDrag(values, false);
  };
  const onUp = () => {
    const values = held.current?.values;
    held.current = null;
    if (values && Object.keys(values).length) onDrag(values, true);
  };

  const square = (p: LookPoint, key: React.Key, cursor: string, grip: Grip) => (
    <g key={key} style={{ cursor }} onPointerDown={grab(grip)}>
      <rect x={p.x - GRAB} y={p.y - GRAB} width={2 * GRAB} height={2 * GRAB} fill="transparent" />
      <rect x={p.x - HANDLE / 2} y={p.y - HANDLE / 2} width={HANDLE} height={HANDLE} fill="#fff" stroke={ACCENT} strokeWidth={1.5} />
    </g>
  );
  const line = (a: LookPoint, b: LookPoint) => <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={ACCENT} strokeWidth={1.5} pointerEvents="none" />;
  const turn = (from: LookPoint, to: LookPoint) => (
    <>
      {line(from, to)}
      <g style={{ cursor: "grab" }} onPointerDown={grab({ kind: "turn" })}>
        <circle cx={to.x} cy={to.y} r={GRAB} fill="transparent" />
        <circle cx={to.x} cy={to.y} r={6} fill="#fff" stroke={ACCENT} strokeWidth={1.5} />
      </g>
    </>
  );

  let drawing: React.ReactNode;
  if (target === "crop") {
    const w = window;
    const all = cropWindow(composition, picture, undefined);
    const hole = `M${all.x} ${all.y}h${all.width}v${all.height}h${-all.width}ZM${w.x} ${w.y}v${w.height}h${w.width}v${-w.height}Z`;
    const thirds = [1, 2].map((i) => `M${w.x + (w.width * i) / 3} ${w.y}v${w.height}M${w.x} ${w.y + (w.height * i) / 3}h${w.width}`).join("");
    drawing = (
      <>
        <g transform={space.matrix} pointerEvents="none">
          <path d={hole} fill="#000" fillOpacity={0.6} fillRule="evenodd" />
          <path d={thirds} fill="none" stroke="#fff" strokeOpacity={0.35} vectorEffect="non-scaling-stroke" />
        </g>
        <g transform={space.matrix}>
          <path d={`M${w.x} ${w.y}h${w.width}v${w.height}h${-w.width}Z`} fill="transparent" stroke={ACCENT} strokeWidth={1.5} vectorEffect="non-scaling-stroke" style={{ cursor: "move" }} onPointerDown={grab({ kind: "move" })} />
        </g>
        {EDGES.map(({ x, y, cursor }) => square(space.toScreen({ x: w.x + (w.width * (x + 1)) / 2, y: w.y + (w.height * (y + 1)) / 2 }), `${x}${y}`, cursor, { kind: "edge", x, y }))}
      </>
    );
  } else if (mask?.shape === "line") {
    const s = shape as MaskShapePx;
    const [a, b] = lineEnds(composition, s).map(space.toScreen);
    const middle = space.toScreen({ x: s.cx, y: s.cy });
    drawing = (
      <>
        <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth={2 * GRAB} style={{ cursor: "move" }} onPointerDown={grab({ kind: "move" })} />
        {line(a, b)}
        {turn(middle, space.toScreen(fromShape(s, ((mask.invert ? -1 : 1) * TURN) / space.scale, 0)))}
        {square(middle, "middle", "move", { kind: "move" })}
      </>
    );
  } else {
    const s = shape as MaskShapePx;
    const round = look?.shape === "circle";
    const c = round ? Math.SQRT1_2 : 1;
    const corner = (x: number, y: number) => space.toScreen(fromShape(s, (x * c * s.width) / 2, (y * c * s.height) / 2));
    drawing = (
      <>
        <g transform={space.matrix}>
          <path d={shapePath(round ? "circle" : "rect", s)} fill="transparent" stroke={ACCENT} strokeWidth={1.5} vectorEffect="non-scaling-stroke" style={{ cursor: "move" }} onPointerDown={grab({ kind: "move" })} />
        </g>
        {/* A round circle looks the same turned. */}
        {round && Math.abs(s.width - s.height) < 0.5 ? null : turn(space.toScreen(fromShape(s, 0, -s.height / 2)), space.toScreen(fromShape(s, 0, -s.height / 2 - TURN / space.scale)))}
        {[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y], i) => square(corner(x, y), i, i % 2 === 0 ? "nwse-resize" : "nesw-resize", { kind: "size" }))}
      </>
    );
  }
  return (
    <svg
      data-nyxs-frame-overlay=""
      style={{ position: "fixed", inset: 0, width: "100%", height: "100%", overflow: "visible", touchAction: "none" }}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      {drawing}
    </svg>
  );
};
