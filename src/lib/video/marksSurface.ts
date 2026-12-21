/**
 * The canvas the marks are drawn on, over the player: one for all of them, painted at most once for each
 * frame of the screen however fast the pointer moves, and only when something in it changed. A stroke lives
 * here until it ends: neither React nor the player hears of it meanwhile.
 *
 * It paints with the numbers of `MARK_LOOK`, as `src-tauri/src/video/marks.rs` does the agent's picture.
 */
import { boxOf, MARK_LOOK, MOST_MARKS, type FrameSize, type MarkPoint, type MarkTool, type VideoMark } from "./marks";
import type { StageRect } from "./playerProtocol";
import { toVideo } from "./stage";

/** Points nearer than this to the last one, in screen pixels, say nothing new. */
const STEP = 1.5;

type Mark = Pick<VideoMark, "tool" | "color" | "points">;

export interface SurfaceView {
  /** Where the video is in the player's page, whose corner is the canvas'. */
  stage: StageRect | null;
  composition: FrameSize;
  /** The canvas in screen pixels, and how many of the device each one is. */
  width: number;
  height: number;
  ratio: number;
}

interface Live extends Mark {
  began: number;
  paints: number;
  spent: number;
  worst: number;
}

export class MarksSurface {
  private canvas: HTMLCanvasElement;
  private view: SurfaceView | null = null;
  private marks: readonly VideoMark[] = [];
  private frame = 0;
  private hidden = false;
  private live: Live | null = null;
  private raf = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  setView(view: SurfaceView): void {
    this.view = view;
    this.schedule();
  }

  setMarks(marks: readonly VideoMark[]): void {
    if (marks === this.marks) return;
    this.marks = marks;
    this.schedule();
  }

  /** The frame on screen: a mark shows on the one it was drawn on. Playing over none costs a comparison. */
  setFrame(frame: number): void {
    const was = this.frame;
    if (frame === was) return;
    this.frame = frame;
    if (this.marks.some((m) => m.frame === was || m.frame === frame)) this.schedule();
  }

  /** Nothing over the player while its picture is taken. */
  setHidden(hidden: boolean): void {
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    this.schedule();
  }

  get drawing(): boolean {
    return this.live !== null;
  }

  /** A press at this point of the canvas; false outside the video, or with as many marks as a message takes. */
  begin(tool: MarkTool, color: string, at: MarkPoint): boolean {
    const { view } = this;
    if (!view?.stage || this.marks.length >= MOST_MARKS) return false;
    const { left, top, width, height } = view.stage;
    if (at.x < left || at.y < top || at.x > left + width || at.y > top + height) return false;
    this.live = { tool, color, points: [toVideo(at, view.stage, view.composition)], began: performance.now(), paints: 0, spent: 0, worst: 0 };
    this.schedule();
    return true;
  }

  /** Where the pointer has been since the last call: all of it for a free stroke, the last for the rest. */
  move(points: readonly MarkPoint[]): void {
    const { live, view } = this;
    if (!live || !view?.stage || !points.length) return;
    const { stage, composition } = view;
    if (live.tool !== "pen") {
      const to = toVideo(points[points.length - 1], stage, composition);
      if (live.tool === "number") live.points[0] = to;
      else live.points[1] = to;
    } else {
      const least = (STEP * composition.width) / stage.width;
      for (const p of points) {
        const to = toVideo(p, stage, composition);
        const last = live.points[live.points.length - 1];
        if (Math.abs(to.x - last.x) >= least || Math.abs(to.y - last.y) >= least) live.points.push(to);
      }
    }
    this.schedule();
  }

  /** The finished stroke, without an id; null when there was none. `frame`: the one on screen now. */
  end(frame: number): Omit<VideoMark, "id"> | null {
    const { live } = this;
    if (!live) return null;
    this.live = null;
    this.schedule();
    const { tool, color, points, began, paints, spent, worst } = live;
    performance.measure("nyxs:marks-draw", { start: began, detail: { tool, points: points.length, paints, averageMs: paints ? spent / paints : 0, worstMs: worst } });
    return { tool, color, frame, points };
  }

  cancel(): void {
    if (!this.live) return;
    this.live = null;
    this.schedule();
  }

  destroy(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.live = null;
  }

  private schedule(): void {
    this.raf ||= requestAnimationFrame(() => {
      this.raf = 0;
      this.paint();
    });
  }

  private paint(): void {
    const { canvas, view, live } = this;
    const ctx = view && canvas.getContext("2d");
    if (!view || !ctx) return;
    const began = performance.now();
    const width = Math.round(view.width * view.ratio);
    const height = Math.round(view.height * view.ratio);
    // Setting its size takes the canvas' memory again, also to the same one.
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const { stage, composition } = view;
    if (this.hidden || !stage) return;
    ctx.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
    // Of the video, what is seen, as the picture has it.
    const wide = Math.min(view.width, stage.left + stage.width) - Math.max(0, stage.left);
    const high = Math.min(view.height, stage.top + stage.height) - Math.max(0, stage.top);
    const least = Math.max(1, Math.min(wide, high));
    const pen = { ctx, least, x: stage.left, y: stage.top, kx: stage.width / composition.width, ky: stage.height / composition.height };
    const { marks, frame } = this;
    for (const m of marks) if (m.frame === frame) strokeMark(pen, m);
    if (live) strokeMark(pen, live);
    // Over every stroke, and with the number each will have in the message.
    const several = marks.length + (live ? 1 : 0) > 1;
    marks.forEach((m, i) => {
      if (m.frame === frame && (several || m.tool === "number")) badge(pen, m, i + 1);
    });
    if (live && (several || live.tool === "number")) badge(pen, live, marks.length + 1);
    if (live) {
      const took = performance.now() - began;
      live.paints++;
      live.spent += took;
      live.worst = Math.max(live.worst, took);
    }
  }
}

/** A context and where the video is in it, in screen pixels. */
interface Pen {
  ctx: CanvasRenderingContext2D;
  /** The shorter side of what is seen of the video. */
  least: number;
  x: number;
  y: number;
  kx: number;
  ky: number;
}

/** Black or white, whichever is read over a color. */
export function inkOver(color: string): string {
  const part = (i: number) => parseInt(color.slice(i, i + 2), 16);
  return 0.299 * part(1) + 0.587 * part(3) + 0.114 * part(5) > 165 ? "#141414" : "#ffffff";
}

function strokeMark(pen: Pen, mark: Mark): void {
  const { ctx, least, x, y, kx, ky } = pen;
  const { tool, color, points } = mark;
  if (tool === "number" || !points.length) return;
  const first = points[0];
  const last = points[points.length - 1];
  ctx.beginPath();
  if (tool === "pen") {
    ctx.moveTo(x + first.x * kx, y + first.y * ky);
    for (let i = 1; i < points.length; i++) ctx.lineTo(x + points[i].x * kx, y + points[i].y * ky);
    // A dot is a line to itself: without one nothing is painted.
    if (points.length === 1) ctx.lineTo(x + first.x * kx, y + first.y * ky);
  } else if (tool === "arrow") {
    const ax = x + first.x * kx;
    const ay = y + first.y * ky;
    const bx = x + last.x * kx;
    const by = y + last.y * ky;
    const length = Math.hypot(bx - ax, by - ay);
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    if (length >= 1) {
      const head = Math.min(least * MARK_LOOK.head, length * 0.5);
      const back = Math.atan2(by - ay, bx - ax) + Math.PI;
      const turn = MARK_LOOK.headTurn;
      ctx.moveTo(bx + head * Math.cos(back + turn), by + head * Math.sin(back + turn));
      ctx.lineTo(bx, by);
      ctx.lineTo(bx + head * Math.cos(back - turn), by + head * Math.sin(back - turn));
    }
  } else {
    const left = x + Math.min(first.x, last.x) * kx;
    const top = y + Math.min(first.y, last.y) * ky;
    const width = Math.abs(last.x - first.x) * kx;
    const height = Math.abs(last.y - first.y) * ky;
    if (tool === "rect") ctx.rect(left, top, width, height);
    else ctx.ellipse(left + width / 2, top + height / 2, width / 2, height / 2, 0, 0, 2 * Math.PI);
  }
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(least * MARK_LOOK.stroke, MARK_LOOK.leastStroke);
  ctx.stroke();
}

/** A mark's number in a disc: where it begins, or its area's corner. */
function badge(pen: Pen, mark: Mark, n: number): void {
  const { ctx, least } = pen;
  const { tool, color, points } = mark;
  if (!points.length) return;
  let at = points[0];
  if (tool === "circle" || tool === "rect") {
    const box = boxOf(points);
    // A circle doesn't reach its box's corner.
    const k = tool === "circle" ? 0.146 : 0;
    at = { x: box.x + box.width * k, y: box.y + box.height * k };
  }
  const radius = Math.max(least * MARK_LOOK.badge, MARK_LOOK.leastBadge);
  const x = pen.x + at.x * pen.kx;
  const y = pen.y + at.y * pen.ky;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.fillStyle = inkOver(color);
  ctx.font = `700 ${radius * (n > 9 ? 0.95 : 1.15)}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(n), x, y + radius * 0.06);
}
