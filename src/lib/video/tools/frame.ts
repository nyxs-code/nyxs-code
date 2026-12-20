// Cropping, masking, covering and placing a clip's picture.

import * as edits from "@/lib/video/agentEdits";
import { VideoToolError } from "@/lib/video/agentEdits";
import { editFrame, FRAME_CORNERS, FRAME_LAYOUTS, type FrameFocus } from "@/lib/video/frameEdits";
import { findFace } from "@/lib/video/frameFace";
import { targetFor, type VideoCallContext } from "@/lib/video/videoControl";
import { ensureRuntime } from "./jobs";
import { compOf, edit } from "./shared";
import { schema, type Json, type VideoToolDef, type VideoToolResult } from "./toolDef";

const number = { type: "number" };

/** The editor's own search for the face, waited for: the answer says where it was put. */
async function place(input: Json, ctx: VideoCallContext): Promise<VideoToolResult> {
  const ids = Array.isArray(input.clip_ids) ? input.clip_ids.map(String) : input.clip_id !== undefined ? [String(input.clip_id)] : [];
  const focus = new Map<string, FrameFocus>();
  const t = await targetFor(ctx);
  const comp = compOf(t);
  const videos = ids.map((id) => edits.requireClip(comp, id).clip).filter((c) => c.type === "video");
  const wanted = input.layout !== "full" && input.follow_face !== false && videos.length > 0;
  if (wanted) {
    await ensureRuntime(ctx.toolCallId).catch(() => undefined);
    for (const clip of videos) {
      const face = await findFace(t.workspace, t.slug, clip, comp.fps, t.playhead(), ctx.toolCallId ?? `frame-${clip.id}`).catch(() => undefined);
      if (face) focus.set(clip.id, face);
    }
  }
  const missed = wanted ? videos.filter((c) => !focus.has(c.id)).map((c) => `"${c.id}"`) : [];
  const done = await edit(ctx, (tl, c) => editFrame(tl, c, { ...input, clip_ids: ids }, focus));
  return missed.length ? { ...done, text: `${done.text} No face was found in ${missed.join(" or ")} near the playhead, so it is centered.` } : done;
}

export const FRAME_TOOLS: VideoToolDef[] = [
  {
    name: "frame",
    description:
      "Places, crops, masks or covers the picture of a video, image or scene clip, the same as the inspector's Place, Mask, Crop and Cover an area. action layout (clip_ids, one clip or two; layout: full, circle (a round picture in a corner, around the face), left, right, top, bottom; two clips take one half each, or the one with a face goes in the circle over the other, and two that play in a row are made to play together), crop (left, top, right, bottom: shares of the picture cut off, 0.1 = a tenth; fill: true makes what is left fill the frame; reset: true shows it whole), mask (shape circle, rect, line or none; x, y the center as shares of the picture; width, height as shares of its shorter side, height only when it isn't as wide; rotation in degrees; feather 0..1 softens the edge; radius 0..1 rounds a rect's corners; invert; border {width, color}; a line at rotation 0 shows what is on its right), cover (hides an area: shape rect or circle, mode blur or color, amount 0..1, x, y, width, height, rotation; index changes one that is there), uncover (index, or all), center (which part of a picture that covers its frame is seen, as after reframe: x, y the point to center, shares of the picture; zoom, 1 fills the frame; at frame, the playhead by default, and in all the stretch where the picture holds still there, from one cut or move to the next). To animate any of them use keyframe, with the paths mask.x, crop.left or effects.N.x. After covering a face or a plate look at a contact_sheet of the whole clip: what moves needs keyframes.",
    inputSchema: schema(
      {
        action: { type: "string", enum: ["layout", "crop", "mask", "cover", "uncover", "center"] },
        clip_id: { type: "string" },
        clip_ids: { type: "array", items: { type: "string" }, description: "For layout: one clip or two." },
        layout: { type: "string", enum: [...FRAME_LAYOUTS] },
        corner: { type: "string", enum: [...FRAME_CORNERS], description: "Where the circle goes; bottom-right by default." },
        follow_face: { type: "boolean", description: "false keeps the middle of the picture instead of looking for the face." },
        left: number,
        top: number,
        right: number,
        bottom: number,
        fill: { type: "boolean" },
        reset: { type: "boolean" },
        shape: { type: "string", enum: ["circle", "rect", "line", "none"] },
        x: number,
        y: number,
        width: number,
        height: number,
        rotation: number,
        zoom: number,
        frame: { type: "number", description: "For center: a frame of the composition." },
        feather: number,
        radius: { type: "number" },
        invert: { type: "boolean" },
        border: { type: "object", description: "{width: share of the mask, 0.03 by default, color}; width 0 takes it off." },
        mode: { type: "string", enum: ["blur", "color"] },
        amount: number,
        color: { type: "string" },
        index: { type: "number", description: "Which covered area, from 0." },
      },
      ["action"],
    ),
    readOnly: false,
    run: async (input, ctx) => {
      if (input.action === "layout") return place(input, ctx);
      if (input.clip_id === undefined) throw new VideoToolError("Pass the clip in clip_id.");
      const t = await targetFor(ctx);
      const { clip } = edits.requireClip(compOf(t), input.clip_id);
      const at = (typeof input.frame === "number" ? input.frame : t.playhead()) - clip.from;
      return edit(ctx, (tl, c) => editFrame(tl, c, input, undefined, at));
    },
  },
];
