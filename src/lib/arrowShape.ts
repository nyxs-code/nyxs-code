/**
 * The arrow the user draws to point at something: a straight body and a filled triangle whose tip is
 * where the pointer was released. Everything that draws one takes it from here, on screen and in the
 * picture the agent gets. Two can't import it and repeat it: the page bridge (`annArrow` in
 * src-tauri/src/agent/preview_agent.js) and the video's picture (`arrow_of` in
 * src-tauri/src/video/marks.rs). `arrowShape.test.ts` checks that they agree.
 */

export type ArrowPoint = [number, number];

/** In widths of the body: how long the head is and how far it goes to each side. `most`: the share of a
 *  short arrow its heads may take. */
export const ARROW = { length: 4.5, half: 2.2, most: 0.6 } as const;

export interface ArrowShape {
  /** The body's: the one asked for, or less in an arrow too short for its head. */
  width: number;
  /** The body, which ends at the head's base: any further and it would show around the tip. */
  line: [ArrowPoint, ArrowPoint];
  /** Each one's tip and the two ends of its base. */
  heads: [ArrowPoint, ArrowPoint, ArrowPoint][];
}

/** A short arrow is the same one in small, so its body always shows. One with no length has no head. */
export function arrowShape(from: ArrowPoint, to: ArrowPoint, width: number, { start = false, end = true } = {}): ArrowShape {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const length = Math.hypot(dx, dy);
  const count = Number(start) + Number(end);
  if (!count || !(length > 0)) return { width, line: [from, to], heads: [] };
  const w = Math.min(width, (length * ARROW.most) / (ARROW.length * count));
  const [ux, uy] = [dx / length, dy / length];
  const [long, half] = [w * ARROW.length, w * ARROW.half];
  /** `way`: 1 for the head at the end, which points forward; -1 for the one at the start. */
  const head = ([x, y]: ArrowPoint, way: 1 | -1) => {
    const base: ArrowPoint = [x - ux * long * way, y - uy * long * way];
    const triangle: ArrowShape["heads"][number] = [[x, y], [base[0] - uy * half, base[1] + ux * half], [base[0] + uy * half, base[1] - ux * half]];
    return { base, triangle };
  };
  const first = start ? head(from, -1) : null;
  const last = end ? head(to, 1) : null;
  return { width: w, line: [first?.base ?? from, last?.base ?? to], heads: [first, last].flatMap((h) => (h ? [h.triangle] : [])) };
}

/** Draws it on a canvas. */
export function paintArrow(ctx: CanvasRenderingContext2D, from: ArrowPoint, to: ArrowPoint, width: number, color: string): void {
  const { width: w, line, heads } = arrowShape(from, to, width);
  if (!heads.length) return;
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineWidth = w;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(...line[0]);
  ctx.lineTo(...line[1]);
  ctx.stroke();
  for (const [tip, a, b] of heads) {
    ctx.beginPath();
    ctx.moveTo(...tip);
    ctx.lineTo(...a);
    ctx.lineTo(...b);
    ctx.closePath();
    ctx.fill();
  }
}
