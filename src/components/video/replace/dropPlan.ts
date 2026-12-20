import { canReplace, isMediaClip } from "@/lib/video/replaceClip";
import { clipEnd, findFreeSlot, trackAccepts } from "@/lib/video/timelineOps";
import type { Asset, Track } from "@/lib/video/timelineSchema";

/** What is being dragged, as far as it's known before it lands. */
export interface DraggedMedia {
  kind: Asset["kind"];
  /** Set for a file of the project; one from the system has none yet. */
  assetId?: string;
  /** How long it would be on the timeline, when it's known. */
  frames?: number;
}

export type DropPlan =
  | { kind: "replace"; clipId: string }
  /** `frame`: where it will start; `null` when that isn't known until it lands. */
  | { kind: "add"; frame: number | null };

/** Below this width a clip has no middle to aim at: the drop adds, as it does beside the clip. */
export const MIN_REPLACE_PX = 48;
const EDGE_SHARE = 0.2;
const EDGE_MIN_PX = 8;
const EDGE_MAX_PX = 40;

/**
 * What letting go here would do: over the middle of a clip that can play it, replace its file;
 * anywhere else, add it. The same answer draws the hint while dragging and acts on the drop.
 */
export function dropPlan(track: Track | null, frame: number, zoom: number, media: DraggedMedia | null): DropPlan {
  if (!track || !media) return { kind: "add", frame: null };
  const clip = track.clips.find((c) => frame >= c.from && frame < clipEnd(c));
  if (clip && isMediaClip(clip) && clip.assetId !== media.assetId && canReplace(track, clip, media.kind)) {
    const width = clip.durationInFrames * zoom;
    const edge = Math.min(EDGE_MAX_PX, Math.max(EDGE_MIN_PX, width * EDGE_SHARE));
    const x = (frame - clip.from) * zoom;
    if (width >= MIN_REPLACE_PX && x >= edge && x <= width - edge) return { kind: "replace", clipId: clip.id };
  }
  const type = media.kind === "font" ? null : media.kind;
  if (!type || track.locked || !trackAccepts(track.kind, type) || media.frames === undefined) return { kind: "add", frame: null };
  return { kind: "add", frame: findFreeSlot(track, Math.round(frame), media.frames) };
}

/** The kind of a file from the system by its MIME type, all that can be read of it while it's
 *  dragged. `null` when that doesn't say (subtitles, a format the system doesn't know): such a file
 *  is never offered as a replacement, which the drop would then have to take back. */
export function kindOfMime(mime: string): Asset["kind"] | null {
  for (const kind of ["video", "image", "audio", "font"] as const) if (mime.startsWith(`${kind}/`)) return kind;
  return null;
}

/** One file from the system can replace a clip; several are added one after another. */
export function draggedFiles(dt: DataTransfer): DraggedMedia | null {
  const files = Array.from(dt.items).filter((i) => i.kind === "file");
  const kind = files.length === 1 ? kindOfMime(files[0].type) : null;
  return kind && { kind };
}
