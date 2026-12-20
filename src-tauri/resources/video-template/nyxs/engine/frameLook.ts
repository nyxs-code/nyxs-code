// Where a clip's crop, mask and covered areas fall, in the pixels of the clip's box, and the CSS that
// draws them. engine/Clip.tsx draws with it (player and render alike), the player's handles and the
// inspector measure with it. Two byte-identical copies: this one in the runtime and
// src/lib/video/frameLook.ts in the app (a vitest test keeps them equal). No imports.
//
// Everything is kept in shares of the picture itself, not of the box or the composition: a mask over a
// face stays over it when the format, the fit or the light copy of the file changes.

export interface LookBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LookPoint {
  x: number;
  y: number;
}

export type LookFit = "cover" | "contain" | "fill";

/** What is cut off each side, as a share of the picture (0.1 = a tenth of its width or height). */
export interface CropLook {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface MaskLook {
  shape: "circle" | "rect" | "line";
  /** The center, as a share of the picture's width and height. */
  x: number;
  y: number;
  /** Shares of the picture's shorter side, so a circle stays round. A line has none. */
  width: number;
  height: number;
  /** Degrees. A line at 0 is vertical and shows what is on its right. */
  rotation: number;
  /** How wide the soft edge is: a share of the mask's shorter side (a line: of the picture's). */
  feather: number;
  /** A rectangle's corners: 0 square, 1 as round as they can be. */
  radius: number;
  invert: boolean;
}

export interface CoverLook {
  shape: "rect" | "circle";
  mode: "blur" | "color";
  color: string;
  /** How strong the blur is, 0..1. */
  amount: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}

export type LookStyle = Record<string, string | number>;

/** Never less of the picture than this, whatever the numbers say. */
const MIN_WINDOW = 0.01;
/** The blur of a covered area, from the weakest to the strongest, as shares of the area's shorter
 *  side: a face or a number plate fills the area that hides it, so what hides it grows with it. */
const BLUR = { least: 0.14, most: 0.45 };
/** And never more than this of the picture: past it nothing changes and it only costs. */
const BLUR_REACH = 0.11;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
/** Hundredths of a pixel: what CSS keeps, without 1e-15 tails. */
const n = (v: number) => Math.round(v * 100) / 100 || 0;
const px = (v: number) => `${n(v)}px`;

/** Which point of a covering picture goes to the middle of its box, in shares of the picture, and how close. */
export interface FocusLook {
  x: number;
  y: number;
  zoom: number;
}

/** A picture moved to one side goes this far past the box, so a half pixel there never shows what is behind. */
const PAST_EDGE = 0.5;

/** Where the whole picture falls in the clip's box; a covering one sticks out of it. With a `focus` it moves as
 *  far as it reaches, and never past its own edge. */
export function pictureBox(box: { width: number; height: number }, source: { width?: number; height?: number } | undefined, fit: LookFit, focus?: FocusLook): LookBox {
  const sw = source?.width ?? 0;
  const sh = source?.height ?? 0;
  if (fit === "fill" || !(sw > 0) || !(sh > 0)) return { x: 0, y: 0, width: box.width, height: box.height };
  const k = fit === "cover" ? Math.max(box.width / sw, box.height / sh) * Math.max(1, focus?.zoom ?? 1) : Math.min(box.width / sw, box.height / sh);
  const width = sw * k;
  const height = sh * k;
  if (focus && fit === "cover") {
    const place = (room: number, size: number, share: number) => {
      const past = Math.min(PAST_EDGE, Math.max(0, size - room) / 2);
      return clamp(room / 2 - size * share, room - size + past, -past);
    };
    return { x: place(box.width, width, focus.x), y: place(box.height, height, focus.y), width, height };
  }
  return { x: (box.width - width) / 2, y: (box.height - height) / 2, width, height };
}

/** The part of the box that shows picture once cropped. */
export function cropWindow(box: { width: number; height: number }, picture: LookBox, crop: CropLook | undefined): LookBox {
  const c = crop ?? { left: 0, top: 0, right: 0, bottom: 0 };
  const left = clamp(c.left, 0, 1 - MIN_WINDOW);
  const top = clamp(c.top, 0, 1 - MIN_WINDOW);
  const right = clamp(c.right, 0, 1 - MIN_WINDOW - left);
  const bottom = clamp(c.bottom, 0, 1 - MIN_WINDOW - top);
  const x0 = clamp(picture.x + picture.width * left, 0, box.width);
  const y0 = clamp(picture.y + picture.height * top, 0, box.height);
  const x1 = clamp(picture.x + picture.width * (1 - right), x0, box.width);
  const y1 = clamp(picture.y + picture.height * (1 - bottom), y0, box.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export interface MaskShapePx {
  cx: number;
  cy: number;
  width: number;
  height: number;
  /** Degrees. */
  rotation: number;
  feather: number;
  radius: number;
}

export const shortSide = (b: { width: number; height: number }) => Math.min(b.width, b.height);

/** The mask, or a covered area, in the box's pixels. */
export function shapePx(
  picture: LookBox,
  m: { shape: "circle" | "rect" | "line"; x: number; y: number; width: number; height: number; rotation: number; feather?: number; radius?: number },
): MaskShapePx {
  const side = shortSide(picture);
  const width = Math.max(1, m.width * side);
  const height = Math.max(1, m.height * side);
  const least = Math.min(width, height);
  return {
    cx: picture.x + picture.width * m.x,
    cy: picture.y + picture.height * m.y,
    width,
    height,
    rotation: m.rotation,
    feather: clamp(m.feather ?? 0, 0, 1) * (m.shape === "line" ? side : least),
    radius: m.shape === "circle" ? least / 2 : (clamp(m.radius ?? 0, 0, 1) * least) / 2,
  };
}

const rad = (deg: number) => (deg * Math.PI) / 180;

/** A point of the shape's own axes (from its center) in the box. */
export function fromShape(s: MaskShapePx, x: number, y: number): LookPoint {
  const a = rad(s.rotation);
  return { x: s.cx + x * Math.cos(a) - y * Math.sin(a), y: s.cy + x * Math.sin(a) + y * Math.cos(a) };
}

/** A point of the box in the shape's own axes, from its center. */
export function toShape(s: MaskShapePx, p: LookPoint): LookPoint {
  const a = rad(-s.rotation);
  const dx = p.x - s.cx;
  const dy = p.y - s.cy;
  return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
}

const at = (p: LookPoint) => `${n(p.x)} ${n(p.y)}`;

/** The edge of a circle or a rectangle, as an SVG path in the box's pixels. */
export function shapePath(shape: "circle" | "rect", s: MaskShapePx): string {
  const w = s.width / 2;
  const h = s.height / 2;
  const turn = n(s.rotation);
  if (shape === "circle") {
    const a = fromShape(s, -w, 0);
    const b = fromShape(s, w, 0);
    return `M${at(a)}A${n(w)} ${n(h)} ${turn} 1 1 ${at(b)}A${n(w)} ${n(h)} ${turn} 1 1 ${at(a)}Z`;
  }
  const r = Math.min(s.radius, w, h);
  const P = (x: number, y: number) => at(fromShape(s, x, y));
  if (r < 0.01) return `M${P(-w, -h)}L${P(w, -h)}L${P(w, h)}L${P(-w, h)}Z`;
  const arc = (x: number, y: number) => `A${n(r)} ${n(r)} 0 0 1 ${P(x, y)}`;
  return `M${P(-w + r, -h)}L${P(w - r, -h)}${arc(w, -h + r)}L${P(w, h - r)}${arc(w - r, h)}L${P(-w + r, h)}${arc(-w, h - r)}L${P(-w, -h + r)}${arc(-w + r, -h)}Z`;
}

/** Far enough along a line to leave the box, wherever its middle is. */
const reach = (box: { width: number; height: number }, s: MaskShapePx) => 2 * (box.width + box.height) + Math.abs(s.cx) + Math.abs(s.cy);

/** The two ends of a line mask, past the box's edges. */
export function lineEnds(box: { width: number; height: number }, s: MaskShapePx): [LookPoint, LookPoint] {
  const d = reach(box, s);
  return [fromShape(s, 0, -d), fromShape(s, 0, d)];
}

export interface FrameStyles {
  /** Holds the mask. A soft or plain shape is this element's own box, turned, with `inner` turned back. */
  outer: LookStyle;
  inner: LookStyle;
  /** The crop. */
  window: LookStyle;
}

const FULL: LookStyle = { position: "absolute", left: 0, top: 0, width: "100%", height: "100%" };

/** A rectangle with round corners whose edge fades over `f` px, as gradients: corners, then the two
 *  bars of a cross between them. They ramp alike, so no seam shows where they meet. */
function softRect(x: number, y: number, w: number, h: number, r: number, f: number): [string, string, string][] {
  const R = Math.min(Math.max(r, f), w / 2, h / 2);
  const inner = Math.max(0, R - f);
  const corner = (cx: string, cy: string, left: number, top: number): [string, string, string] => [
    `radial-gradient(circle at ${cx} ${cy}, #000 ${px(inner)}, transparent ${px(R)})`,
    `${px(left)} ${px(top)}`,
    `${px(R)} ${px(R)}`,
  ];
  const bar = (deg: number, left: number, top: number, bw: number, bh: number): [string, string, string] => [
    `linear-gradient(${deg}deg, transparent, #000 ${px(f)}, #000 calc(100% - ${px(f)}), transparent)`,
    `${px(left)} ${px(top)}`,
    `${px(Math.max(0, bw))} ${px(Math.max(0, bh))}`,
  ];
  return [
    corner("100%", "100%", x, y),
    corner("0%", "100%", x + w - R, y),
    corner("100%", "0%", x, y + h - R),
    corner("0%", "0%", x + w - R, y + h - R),
    bar(180, x + R, y, w - 2 * R, h),
    bar(90, x, y + R, w, h - 2 * R),
  ];
}

function layers(list: [string, string, string][], composite?: string): LookStyle {
  const image = list.map((l) => l[0]).join(", ");
  const position = list.map((l) => l[1]).join(", ");
  const size = list.map((l) => l[2]).join(", ");
  return {
    maskImage: image,
    maskPosition: position,
    maskSize: size,
    maskRepeat: "no-repeat",
    ...(composite ? { maskComposite: composite } : {}),
  };
}

/** The element that carries a turned mask: `bounds` in the shape's axes, from its center. */
function turned(box: { width: number; height: number }, s: MaskShapePx, bounds: { x0: number; y0: number; x1: number; y1: number }, style: LookStyle): Pick<FrameStyles, "outer" | "inner"> {
  const left = s.cx + bounds.x0;
  const top = s.cy + bounds.y0;
  const rotation = n(s.rotation);
  return {
    outer: {
      position: "absolute",
      left: n(left),
      top: n(top),
      width: n(bounds.x1 - bounds.x0),
      height: n(bounds.y1 - bounds.y0),
      ...(rotation ? { transform: `rotate(${rotation}deg)`, transformOrigin: `${px(-bounds.x0)} ${px(-bounds.y0)}` } : {}),
      ...style,
    },
    inner: {
      position: "absolute",
      left: n(-left),
      top: n(-top),
      width: box.width,
      height: box.height,
      ...(rotation ? { transform: `rotate(${-rotation}deg)`, transformOrigin: `${px(s.cx)} ${px(s.cy)}` } : {}),
    },
  };
}

function maskStyles(box: { width: number; height: number }, picture: LookBox, mask: MaskLook): Pick<FrameStyles, "outer" | "inner"> {
  const s = shapePx(picture, mask);
  if (mask.shape === "line") {
    const turn = mask.invert ? s.rotation + 180 : s.rotation;
    if (s.feather < 0.5) {
      const d = reach(box, s);
      const half = { ...s, rotation: turn };
      const corners = [fromShape(half, 0, -d), fromShape(half, d, -d), fromShape(half, d, d), fromShape(half, 0, d)];
      return { outer: { ...FULL, clipPath: `polygon(${corners.map((c) => `${px(c.x)} ${px(c.y)}`).join(", ")})` }, inner: FULL };
    }
    const a = rad(turn);
    const along = (Math.abs(box.width * Math.cos(a)) + Math.abs(box.height * Math.sin(a))) / 2 + (s.cx - box.width / 2) * Math.cos(a) + (s.cy - box.height / 2) * Math.sin(a);
    const ramp = `linear-gradient(${n(turn + 90)}deg, transparent ${px(along - s.feather / 2)}, #000 ${px(along + s.feather / 2)})`;
    return { outer: { ...FULL, maskImage: ramp }, inner: FULL };
  }
  const w = s.width / 2;
  const h = s.height / 2;
  if (s.feather < 0.5) {
    if (mask.invert) {
      const all = `M0 0H${n(box.width)}V${n(box.height)}H0Z`;
      return { outer: { ...FULL, clipPath: `path(evenodd, "${all}${shapePath(mask.shape, s)}")` }, inner: FULL };
    }
    return turned(box, s, { x0: -w, y0: -h, x1: w, y1: h }, { overflow: "hidden", borderRadius: mask.shape === "circle" ? "50%" : px(s.radius) });
  }
  const f = s.feather;
  const ow = w + f / 2;
  const oh = h + f / 2;
  const soft = (x: number, y: number): [string, string, string][] =>
    mask.shape === "circle"
      ? [[`radial-gradient(closest-side, #000 ${n((Math.max(0, Math.min(w, h) - f / 2) / Math.min(ow, oh)) * 100)}%, transparent 100%)`, `${px(x)} ${px(y)}`, `${px(2 * ow)} ${px(2 * oh)}`]]
      : softRect(x, y, 2 * ow, 2 * oh, s.radius + f / 2, f);
  if (!mask.invert) return turned(box, s, { x0: -ow, y0: -oh, x1: ow, y1: oh }, layers(soft(0, 0)));
  // What is outside the shape, so the element has to reach every corner of the box.
  const corners = [0, box.width].flatMap((x) => [0, box.height].map((y) => toShape(s, { x, y })));
  const bounds = {
    x0: Math.min(-ow, ...corners.map((c) => c.x)) - 1,
    y0: Math.min(-oh, ...corners.map((c) => c.y)) - 1,
    x1: Math.max(ow, ...corners.map((c) => c.x)) + 1,
    y1: Math.max(oh, ...corners.map((c) => c.y)) + 1,
  };
  const shape = soft(-ow - bounds.x0, -oh - bounds.y0);
  return turned(box, s, bounds, layers([["linear-gradient(#000, #000)", "0px 0px", "100% 100%"], ...shape], ["exclude", ...shape.map(() => "add")].join(", ")));
}

/** The three nested elements every picture clip is drawn in. Without a crop or a mask they change
 *  nothing, and are there all the same: a <video> that changes parents starts again, black. */
export function frameStyles(box: { width: number; height: number }, picture: LookBox, crop: CropLook | undefined, mask: MaskLook | undefined): FrameStyles {
  const { outer, inner } = mask ? maskStyles(box, picture, mask) : { outer: FULL, inner: FULL };
  if (!crop) return { outer, inner, window: FULL };
  const w = cropWindow(box, picture, crop);
  return { outer, inner, window: { ...FULL, clipPath: `inset(${px(w.y)} ${px(box.width - w.x - w.width)} ${px(box.height - w.y - w.height)} ${px(w.x)})` } };
}

/** Where a moving picture (its slow zoom) puts a point of the box: scaled from the middle, then moved. */
export interface PictureMove {
  x: number;
  y: number;
  scale: number;
}

/** A covered area as the engine's filter draws it. */
export interface CoverArea {
  px: MaskShapePx;
  /** The upright box around the area, which is hidden whole. */
  bounds: LookBox;
  /** The corners of that box outside a round or turned area, as an SVG picture stretched over it: where
   *  it shows again. Null for an upright rectangle. The same area anywhere and at any size gives the
   *  same picture, so it is loaded once. */
  corners: { svg: string; at: LookBox } | null;
  /** Blurs to apply one after the other; none for a color. A wide one works on a smaller copy of the
   *  picture, where fine stripes turn into blotches that change from frame to frame, so a light one
   *  takes them away first. */
  blurs: number[];
  color: string | null;
}

export function coverArea(box: { width: number; height: number }, picture: LookBox, cover: CoverLook, move?: PictureMove): CoverArea {
  const still = shapePx(picture, cover);
  const k = move?.scale ?? 1;
  const s: MaskShapePx = {
    ...still,
    cx: box.width / 2 + (still.cx - box.width / 2) * k + (move?.x ?? 0),
    cy: box.height / 2 + (still.cy - box.height / 2) * k + (move?.y ?? 0),
    width: still.width * k,
    height: still.height * k,
  };
  const sigma = Math.min((BLUR.least + clamp(cover.amount, 0, 1) * (BLUR.most - BLUR.least)) * Math.min(s.width, s.height), BLUR_REACH * shortSide(picture) * k);
  const b = shapeBounds(cover.shape, s);
  const upright = cover.shape === "rect" && Math.abs(Math.sin(2 * rad(s.rotation))) < 1e-4;
  return {
    px: s,
    bounds: { x: n(b.x), y: n(b.y), width: n(b.width), height: n(b.height) },
    corners: upright ? null : cornersOf(cover.shape, s, b),
    blurs: cover.mode === "blur" ? [n(sigma / 5), n(sigma)] : [],
    color: cover.mode === "color" ? cover.color : null,
  };
}

/** Thousandths of the box across and down. */
const CORNER_GRID = 1000;
/** How far that picture goes past the box, so no line of the box's own edge is left around it. */
const CORNER_PAST = 20;
/** A round edge in this many straight pieces, drawn just outside it: they hide a hair more, never less. */
const ROUND_STEPS = 90;

function cornersOf(shape: "circle" | "rect", s: MaskShapePx, b: LookBox): { svg: string; at: LookBox } {
  const out = 1 / Math.cos(Math.PI / ROUND_STEPS);
  const points: LookPoint[] =
    shape === "rect"
      ? [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => fromShape(s, (x * s.width) / 2, (y * s.height) / 2))
      : Array.from({ length: ROUND_STEPS }, (_, i) => {
          const t = (2 * Math.PI * i) / ROUND_STEPS;
          return fromShape(s, (Math.cos(t) * s.width * out) / 2, (Math.sin(t) * s.height * out) / 2);
        });
  const g = CORNER_GRID;
  const d = points.map((p) => `${Math.round(((p.x - b.x) / b.width) * g)} ${Math.round(((p.y - b.y) / b.height) * g)}`).join("L");
  const past = CORNER_PAST;
  const all = `M${-past} ${-past}H${g + past}V${g + past}H${-past}Z`;
  const px = (b.width * past) / g;
  const py = (b.height * past) / g;
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-past} ${-past} ${g + 2 * past} ${g + 2 * past}" preserveAspectRatio="none"><path fill-rule="evenodd" d="${all}M${d}Z"/></svg>`,
    at: { x: n(b.x - px), y: n(b.y - py), width: n(b.width + 2 * px), height: n(b.height + 2 * py) },
  };
}

/** The upright box around a turned circle or rectangle. */
export function shapeBounds(shape: "circle" | "rect", s: MaskShapePx): LookBox {
  const a = rad(s.rotation);
  const c = Math.abs(Math.cos(a));
  const d = Math.abs(Math.sin(a));
  const w = s.width / 2;
  const h = s.height / 2;
  const hw = shape === "circle" ? Math.hypot(w * c, h * d) : w * c + h * d;
  const hh = shape === "circle" ? Math.hypot(w * d, h * c) : w * d + h * c;
  return { x: s.cx - hw, y: s.cy - hh, width: 2 * hw, height: 2 * hh };
}

/** What still shows of the clip, in the box's pixels: the crop's window, less what a mask hides.
 *  An inverted mask or a line leaves the window as it is. */
export function shownBox(box: { width: number; height: number }, picture: LookBox, crop: CropLook | undefined, mask: MaskLook | undefined): LookBox {
  const w = cropWindow(box, picture, crop);
  if (!mask || mask.invert || mask.shape === "line") return w;
  const s = shapePx(picture, mask);
  const b = shapeBounds(mask.shape, s);
  const x0 = clamp(b.x, w.x, w.x + w.width);
  const y0 = clamp(b.y, w.y, w.y + w.height);
  return { x: x0, y: y0, width: clamp(b.x + b.width, x0, w.x + w.width) - x0, height: clamp(b.y + b.height, y0, w.y + w.height) - y0 };
}

/** Whether a point of the box still shows the clip: a click on what was cut off goes to what is under it. */
export function showsAt(box: { width: number; height: number }, picture: LookBox, crop: CropLook | undefined, mask: MaskLook | undefined, p: LookPoint): boolean {
  const w = cropWindow(box, picture, crop);
  if (p.x < w.x || p.y < w.y || p.x > w.x + w.width || p.y > w.y + w.height) return false;
  if (!mask) return true;
  const s = shapePx(picture, mask);
  const q = toShape(s, p);
  let inside: boolean;
  if (mask.shape === "line") inside = q.x >= 0;
  else if (mask.shape === "circle") inside = (q.x / (s.width / 2)) ** 2 + (q.y / (s.height / 2)) ** 2 <= 1;
  else {
    const dx = Math.max(0, Math.abs(q.x) - (s.width / 2 - s.radius));
    const dy = Math.max(0, Math.abs(q.y) - (s.height / 2 - s.radius));
    inside = Math.abs(q.x) <= s.width / 2 && Math.abs(q.y) <= s.height / 2 && Math.hypot(dx, dy) <= Math.max(s.radius, 0.001);
    if (s.radius < 0.01) inside = Math.abs(q.x) <= s.width / 2 && Math.abs(q.y) <= s.height / 2;
  }
  return inside !== mask.invert;
}
