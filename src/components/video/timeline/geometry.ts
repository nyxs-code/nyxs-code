import type { Composition, Track } from "@/lib/video/timelineSchema";
import { DEFAULT_TRACK_VIEW, resolveTrackHeight, type TrackHeightView } from "@/lib/video/trackHeights";

/** Width of the track header column: an icon, with the rest in its menu. */
export const HEADER_WIDTH = 52;
export const RULER_HEIGHT = 28;
/** Empty space after the composition end so clips can be dragged past it. */
export const TAIL_PX = 240;
/** Pointer travel before a press turns into a drag. */
export const DRAG_THRESHOLD_PX = 3;
/** How close (in px) an edge must come to a snap target to stick. */
export const SNAP_PX = 8;
/** Width of the grab zone at each end of a clip for trimming. */
export const TRIM_HANDLE_PX = 6;
/** The selected clip's grab zone: the bar drawn at each end. */
export const SELECTED_HANDLE_PX = 10;
/** Space between a clip and the edges of its track. */
export const CLIP_INSET = 4;

/** Music is told from voices and effects by how it was added (`newId("music")`). */
export const isMusic = (clip: { id: string; type: string }) => clip.type === "audio" && clip.id.startsWith("music-");

export interface TrackRow {
  track: Track;
  /** Index in `composition.tracks` (0 = bottom layer). */
  index: number;
  top: number;
  height: number;
}

/** Rows top to bottom: the top layer (last track) is drawn first, like other editors. */
export function layoutRows(comp: Composition, view: TrackHeightView = DEFAULT_TRACK_VIEW): { rows: TrackRow[]; height: number } {
  const rows: TrackRow[] = [];
  let top = 0;
  for (let index = comp.tracks.length - 1; index >= 0; index--) {
    const track = comp.tracks[index];
    const height = resolveTrackHeight(track, view);
    rows.push({ track, index, top, height });
    top += height;
  }
  return { rows, height: top };
}

/** The row under a y offset (relative to the first row), clamped to the first/last row. */
export function rowAt(rows: TrackRow[], y: number): TrackRow | null {
  if (rows.length === 0) return null;
  if (y < 0) return rows[0];
  for (const r of rows) if (y < r.top + r.height) return r;
  return rows[rows.length - 1];
}

/** Nice ruler steps in frames, given fps: frames, then seconds, then minutes. */
function stepCandidates(fps: number): number[] {
  const f = Math.max(1, Math.round(fps));
  const frameSteps = [1, 2, 5, 10].filter((s) => s < f);
  if (f >= 24) frameSteps.push(Math.round(f / 2));
  const secs = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].map((s) => s * f);
  return [...new Set([...frameSteps, ...secs])].sort((a, b) => a - b);
}

/** Major tick step (frames) so labels sit at least `minPx` apart, and how many minor ticks
 *  divide it. */
export function rulerStep(zoom: number, fps: number, minPx = 90): { major: number; minor: number } {
  const steps = stepCandidates(fps);
  const major = steps.find((s) => s * zoom >= minPx) ?? steps[steps.length - 1];
  let minor = 1;
  for (const n of [10, 5, 4, 2]) {
    const sub = major / n;
    if (Number.isInteger(sub) && sub * zoom >= 8) {
      minor = n;
      break;
    }
  }
  return { major, minor };
}

/** Ruler label for a frame: `0:05`, `1:02:05`, or `0:05:12` (with frames) when the step is under
 *  a second. */
export function rulerLabel(frame: number, fps: number, withFrames: boolean): string {
  const f = Math.max(1, Math.round(fps));
  const totalSecs = Math.floor(frame / f);
  const s = totalSecs % 60;
  const m = Math.floor(totalSecs / 60) % 60;
  const h = Math.floor(totalSecs / 3600);
  const two = (n: number) => String(n).padStart(2, "0");
  const base = h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
  return withFrames ? `${base}:${two(frame % f)}` : base;
}

/**
 * How wide the lanes are, in px: the view when the whole composition fits in it, so there is
 * nothing to scroll to (the space after the end still shows); otherwise the composition and a
 * tail past its end to drop clips on. While a drag is on the tail is always there, so a clip
 * carried to the edge of a fitted timeline still finds room to go on.
 */
export function laneWidthFor(durationInFrames: number, zoom: number, viewWidth: number, dragging = false): number {
  const content = durationInFrames * zoom;
  if (content <= viewWidth && !dragging) return viewWidth;
  return Math.max(content + TAIL_PX, viewWidth);
}

/**
 * The ruler's ticks from the left of the view to its right, never past the ruler's own `width`:
 * the view's window is rounded out by a few hundred px, and ticks drawn there (absolutely placed)
 * made the timeline scroll that far past its end, to an empty stretch.
 */
export function rulerTicks(viewLeft: number, viewRight: number, zoom: number, fps: number, width: number): { ticks: { x: number; major: boolean; frame: number }[]; withFrames: boolean } {
  const { major, minor } = rulerStep(zoom, fps);
  const withFrames = major < Math.round(fps);
  const firstFrame = Math.max(0, Math.floor(viewLeft / zoom / major) * major);
  const lastFrame = Math.min(viewRight, width) / zoom;
  const ticks: { x: number; major: boolean; frame: number }[] = [];
  const sub = major / minor;
  for (let f = firstFrame; f <= lastFrame; f += sub) ticks.push({ x: f * zoom, major: f % major === 0, frame: f });
  return { ticks, withFrames };
}

/** Zoom that fits `frames` in `widthPx`. */
export function fitZoom(frames: number, widthPx: number): number {
  return Math.max(0.0001, (widthPx - 24) / Math.max(1, frames));
}

/** Clips of a sorted track that overlap [fromFrame, toFrame). */
export function visibleClips<T extends { from: number; durationInFrames: number }>(clips: T[], fromFrame: number, toFrame: number): T[] {
  // Clips don't overlap, so their ends are sorted too: binary search the first one ending after
  // `fromFrame`.
  let lo = 0;
  let hi = clips.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (clips[mid].from + clips[mid].durationInFrames <= fromFrame) lo = mid + 1;
    else hi = mid;
  }
  const out: T[] = [];
  for (let i = lo; i < clips.length && clips[i].from < toFrame; i++) out.push(clips[i]);
  return out;
}

/** Where the playhead's 2 px line starts: centred on its frame and, at the first one, whole beside the track icons. */
export const playheadLeft = (frame: number, zoom: number): number => Math.max(0, frame * zoom - 1);
