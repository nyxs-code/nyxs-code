import type { Stretch } from "@/lib/video/footageSearch";
import type { Clip } from "@/lib/video/timelineSchema";

/** Drag data type for a media-bin asset. Payload: JSON `{ "assetId": string, "stretch"?: Stretch }`: with a
 *  stretch, only that piece of the file. */
export const VIDEO_ASSET_MIME = "application/x-nyxs-video-asset";

/** Drag data type for a ready-made clip (text preset, shape…). Payload: JSON of a `Clip`; its
 *  `id` and `from` are replaced where it is dropped. */
export const VIDEO_CLIP_MIME = "application/x-nyxs-video-clip";

let draggedAsset: string | null = null;

/** The media-bin asset being dragged right now: a drag's own data can't be read until it's dropped. */
export const assetBeingDragged = (): string | null => draggedAsset;

/** Call from a media-bin item's `onDragStart`. A piece of a file isn't said to be dragged: it's always added,
 *  and never offered to take the place of a clip, which would bring the whole file. */
export function setAssetDragData(dt: DataTransfer, assetId: string, stretch?: Stretch): void {
  draggedAsset = stretch ? null : assetId;
  window.addEventListener("dragend", () => (draggedAsset = null), { once: true });
  dt.setData(VIDEO_ASSET_MIME, JSON.stringify({ assetId, stretch }));
  dt.effectAllowed = "copy";
}

export function setClipDragData(dt: DataTransfer, clip: Clip): void {
  dt.setData(VIDEO_CLIP_MIME, JSON.stringify(clip));
  dt.effectAllowed = "copy";
}

/** Drag data type for a library sound (an effect or a music mood), made where it lands.
 *  Payload: JSON `{ "type": "sfx", "kind" } | { "type": "music", "mood" }`. */
export const VIDEO_SOUND_MIME = "application/x-nyxs-video-sound";

export function setSoundDragData(dt: DataTransfer, sound: { type: "sfx"; kind: string } | { type: "music"; mood: string }): void {
  dt.setData(VIDEO_SOUND_MIME, JSON.stringify(sound));
  dt.effectAllowed = "copy";
}

/** Drag data type for a camera move, dropped on a clip. Payload: JSON `{ "preset" }`. */
export const VIDEO_MOTION_MIME = "application/x-nyxs-video-motion";

export function setMotionDragData(dt: DataTransfer, preset: string): void {
  dt.setData(VIDEO_MOTION_MIME, JSON.stringify({ preset }));
  dt.effectAllowed = "copy";
}

/** Drag data type for a way in, a loop or a way out, dropped on a clip. Payload: JSON `{ "side", "card" }`. */
export const VIDEO_MOVE_MIME = "application/x-nyxs-video-move";

export function setMoveDragData(dt: DataTransfer, side: string, card: string): void {
  dt.setData(VIDEO_MOVE_MIME, JSON.stringify({ side, card }));
  dt.effectAllowed = "copy";
}

/** Drag data type for a text's animation, dropped on a text clip. Payload: JSON `{ "id" }`. */
export const VIDEO_TEXT_MOTION_MIME = "application/x-nyxs-video-text-motion";

export function setTextMotionDragData(dt: DataTransfer, id: string): void {
  dt.setData(VIDEO_TEXT_MOTION_MIME, JSON.stringify({ id }));
  dt.effectAllowed = "copy";
}

/** Drag data type for a Transitions tab card, dropped on the clip coming in. Payload: JSON `{ "kind" }`, the card id. */
export const VIDEO_TRANSITION_MIME = "application/x-nyxs-video-transition";

export function setTransitionDragData(dt: DataTransfer, kind: string): void {
  dt.setData(VIDEO_TRANSITION_MIME, JSON.stringify({ kind }));
  dt.effectAllowed = "copy";
}

/** Drag data type for a caption style, dropped on a clip or anywhere. Payload: JSON `{ "style" }`. */
export const VIDEO_CAPTION_STYLE_MIME = "application/x-nyxs-video-caption-style";

export function setCaptionStyleDragData(dt: DataTransfer, style: string): void {
  dt.setData(VIDEO_CAPTION_STYLE_MIME, JSON.stringify({ style }));
  dt.effectAllowed = "copy";
}

/** Drag data type for a colour style, dropped on a video or image clip. Payload: JSON `{ "style" }`. */
export const VIDEO_COLOR_MIME = "application/x-nyxs-video-color";

export function setColorDragData(dt: DataTransfer, style: string): void {
  dt.setData(VIDEO_COLOR_MIME, JSON.stringify({ style }));
  dt.effectAllowed = "copy";
}

export function hasTimelineDragData(dt: DataTransfer): boolean {
  return (
    dt.types.includes(VIDEO_ASSET_MIME) ||
    dt.types.includes(VIDEO_CLIP_MIME) ||
    dt.types.includes(VIDEO_SOUND_MIME) ||
    dt.types.includes(VIDEO_MOTION_MIME) ||
    dt.types.includes(VIDEO_MOVE_MIME) ||
    dt.types.includes(VIDEO_TEXT_MOTION_MIME) ||
    dt.types.includes(VIDEO_TRANSITION_MIME) ||
    dt.types.includes(VIDEO_CAPTION_STYLE_MIME) ||
    dt.types.includes(VIDEO_COLOR_MIME)
  );
}
