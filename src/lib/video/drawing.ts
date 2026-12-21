/**
 * What the user drew, as it goes with a message: each mark read (`marks.ts`), the clips under it
 * (`marksUnder.ts`) and a picture of the frame with the marks on it, which Rust makes (video/marks.rs).
 * Pure: the chat's history builds the model's text from here in Nyxs' window, without the editor.
 */
import type { ImageAttachment } from "@/lib/turnInput";
import type { MarkBox, MarkPoint, MarkShape, MarkTool } from "./marks";
import type { UnderClip } from "./marksUnder";

/** A shape without the points of its stroke: the picture has them. */
export type SentShape =
  | { kind: "point"; at: MarkPoint }
  | { kind: "arrow"; from: MarkPoint; tip: MarkPoint }
  | { kind: "zone"; box: MarkBox; round: boolean; free?: boolean }
  | { kind: "line"; from: MarkPoint; to: MarkPoint; box: MarkBox };

export interface SentMark {
  /** Its number, from 1: the one drawn beside it when there are several. */
  n: number;
  tool: MarkTool;
  color: string;
  frame: number;
  shape: SentShape;
  /** From the top one down; null when the player couldn't say. */
  clips: UnderClip[] | null;
}

export interface DrawnPicture {
  frame: number;
  width: number;
  height: number;
  /** A JPEG. */
  dataUrl: string;
  /** The marks on it, by number. */
  marks: number[];
  /** The part of the composition it shows. */
  view: MarkBox;
}

export interface VideoDrawing {
  /** The composition's size, which the marks' points are in. */
  width: number;
  height: number;
  marks: SentMark[];
  /** One for each frame drawn on; fewer when one couldn't be taken. */
  pictures: DrawnPicture[];
}

const round = (p: MarkPoint): MarkPoint => ({ x: Math.round(p.x), y: Math.round(p.y) });

export function sentShape(shape: MarkShape, boxOf: (points: MarkPoint[]) => MarkBox): SentShape {
  const box = (b: MarkBox): MarkBox => ({ x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) });
  switch (shape.kind) {
    case "point":
      return { kind: "point", at: round(shape.at) };
    case "arrow":
      return { kind: "arrow", from: round(shape.from), tip: round(shape.tip) };
    case "zone":
      return { kind: "zone", box: box(shape.box), round: shape.round, ...(shape.outline ? { free: true } : {}) };
    case "line":
      return { kind: "line", from: round(shape.from), to: round(shape.to), box: box(boxOf(shape.path)) };
  }
}

/** A color as people say it, for "the red one"; the exact one goes beside it. */
export function colorName(hex: string): string {
  const v = /^#[0-9a-f]{6}$/i.test(hex) ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) : null;
  if (!v) return "";
  const [r, g, b] = v;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const light = (max + min) / 2;
  const range = max - min;
  if (light > 0.93) return "white";
  if (light < 0.1) return "black";
  if (range < 0.12) return "grey";
  const hue = (max === r ? ((g - b) / range + 6) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4) * 60;
  const names: [number, string][] = [[14, "red"], [42, "orange"], [70, "yellow"], [165, "green"], [198, "cyan"], [255, "blue"], [290, "purple"], [345, "pink"], [361, "red"]];
  return names.find(([to]) => hue < to)![1];
}

const LINES = ["upper", "middle", "lower"];
const COLUMNS = ["left", "center", "right"];

/** "its upper left", from the middle of the part. */
function partName({ x, y, width, height }: MarkBox): string {
  if (width > 0.8 && height > 0.8) return "all of it";
  const third = (v: number) => Math.min(2, Math.floor(v * 3));
  const row = LINES[third(y + height / 2)];
  const col = COLUMNS[third(x + width / 2)];
  if (height > 0.8) return `its ${col}, top to bottom`;
  if (width > 0.8) return `its ${row} part, side to side`;
  return row === "middle" && col === "center" ? "its middle" : `its ${row} ${col}`;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const at = (p: MarkPoint) => `(${p.x}, ${p.y})`;
const span = (b: MarkBox) => `x ${b.x}–${b.x + b.width}, y ${b.y}–${b.y + b.height}`;

function shapeText({ shape, tool }: SentMark): string {
  switch (shape.kind) {
    case "point":
      return `point at ${at(shape.at)}`;
    case "arrow":
      return `arrow from ${at(shape.from)}, its tip at ${at(shape.tip)}`;
    case "zone":
      return `closed area (${shape.free ? "drawn by hand" : tool === "circle" ? "ellipse" : "rectangle"}), ${span(shape.box)}`;
    case "line":
      return `line from ${at(shape.from)} to ${at(shape.to)}, ${span(shape.box)}`;
  }
}

function clipText(c: UnderClip): string {
  const p = c.part;
  const where = `${partName(p)} (x ${p.x}${p.width ? `–${Math.round((p.x + p.width) * 100) / 100}` : ""}, y ${p.y}${p.height ? `–${Math.round((p.y + p.height) * 100) / 100}` : ""})`;
  const how = [c.near ? "just beside the mark" : "", c.covers !== undefined ? `${pct(c.covers)} of it inside` : "", c.share < 0.95 && !c.near ? `under ${pct(c.share)} of the mark` : ""].filter(Boolean);
  return `${c.id} ${c.type}${c.label ? ` "${c.label.replace(/"/g, "'")}"` : ""} on track ${c.trackId}: ${where}${how.length ? `, ${how.join(", ")}` : ""}`;
}

export const pictureName = (d: VideoDrawing, i: number): string => (d.pictures.length === 1 ? "drawing.jpg" : `drawing-${i + 1}.jpg`);

/** The marks as the agent reads them, after what was selected. Each line begins with words replyLanguage.ts
 *  knows: they aren't the user's own. */
export function drawingText(d: VideoDrawing, fps: number): string {
  const when = (frame: number) => `frame ${frame} (${(frame / Math.max(1, fps)).toFixed(2)} s)`;
  const pictures = d.pictures.length
    ? `Pictures of the marks: attached, ${d.pictures.map((p, i) => `${pictureName(d, i)}, ${when(p.frame)}${d.pictures.length > 1 ? `, mark${p.marks.length > 1 ? "s" : ""} ${p.marks.join(", ")}` : ""}`).join("; ")}.`
    : "Pictures of the marks: none could be taken, look at the frame with screenshot.";
  const lines = d.marks.map((m) => {
    const name = colorName(m.color);
    const under = m.clips === null ? "Clips under it: unknown." : m.clips.length ? `Under it, from the top: ${m.clips.map(clipText).join("; ")}.` : "No clip under it: only the background.";
    return `Mark ${m.n}: ${name ? `${name} ` : ""}${m.color} ${shapeText(m)}, on ${when(m.frame)}. ${under}`;
  });
  return [`Drawn over the video: marks of the user's to point at things (they aren't part of it). Points are pixels of the ${d.width}×${d.height} composition; parts are shares of each clip's own picture or box.`, pictures, ...lines].join("\n");
}

/** The message's images plus the frames drawn on, for the model. */
export function withDrawingPictures(images: ImageAttachment[] | undefined, d: VideoDrawing | undefined): ImageAttachment[] | undefined {
  const shots = d?.pictures.flatMap((p, i) => (p.dataUrl ? [{ mediaType: "image/jpeg", dataUrl: p.dataUrl, name: pictureName(d, i) }] : [])) ?? [];
  return shots.length ? [...(images ?? []), ...shots] : images;
}
