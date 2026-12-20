/**
 * Taking out what is behind the people of a clip, putting something there, and texts that go behind them.
 * The inspector and the agent's `cutout` tool make their edits here. The cutting itself is
 * src-tauri/src/video/cutout.rs, asked for by `cutoutJobs.ts`.
 */
import { requireClip, requireComp, VideoToolError, type EditResult } from "./agentEdits";
import * as ops from "./timelineOps";
import { clipEnd, newId, peopleUnder, type Asset, type Clip, type ClipCutout, type Composition, type ImageClip, type TextClip, type Timeline, type VideoClip } from "./timelineSchema";

type Json = Record<string, unknown>;

export type PersonClip = VideoClip | ImageClip;
export const hasPeople = (clip: Clip): clip is PersonClip => clip.type === "video" || clip.type === "image";

export const DEFAULT_BLUR = 0.45;
export const DEFAULT_BEHIND_COLOR = "#2e6bd6";

/** What a clip gets behind its people when only the kind is said; what it had of each stays for later. */
export function cutoutOf(behind: ClipCutout["behind"], from?: ClipCutout): ClipCutout {
  return { ...from, behind, ...(behind === "color" ? { color: from?.color ?? DEFAULT_BEHIND_COLOR } : {}) };
}

export function setCutout(tl: Timeline, compId: string, clipId: string, cutout: ClipCutout | undefined): Timeline {
  return ops.updateClip(tl, compId, clipId, { cutout } as Partial<Clip>);
}

export function setBehindPeople(tl: Timeline, compId: string, textId: string, on: boolean): Timeline {
  return ops.updateClip(tl, compId, textId, { behindPeople: on || undefined } as Partial<Clip>);
}

/** Whether a text has a video or a photo under it, with people to go behind of. */
export const canGoBehind = (comp: Composition, clip: Clip): clip is TextClip => clip.type === "text" && peopleUnder(comp, clip).length > 0;

/** A big title behind the people of a clip, for as long as the clip lasts, in one step. */
export function addTextBehind(tl: Timeline, compId: string, clipId: string, text: string, id = newId("clip")): { timeline: Timeline; textId: string } {
  const comp = requireComp(tl, compId);
  const loc = requireClip(comp, clipId);
  if (!hasPeople(loc.clip)) throw new VideoToolError(`"${clipId}" is a ${loc.clip.type} clip: only a video or a photo has people for a text to go behind.`);
  const { clip } = loc;
  // Wide enough to show at both sides of somebody in the middle, whatever its length.
  const fontSize = Math.round(Math.min(comp.height * 0.42, (comp.width * 1.45) / Math.max(3, text.length)));
  const title: TextClip = {
    id,
    type: "text",
    from: clip.from,
    durationInFrames: clip.durationInFrames,
    text,
    style: { fontFamily: "Inter", fontSize, fontWeight: 800, color: "#ffffff", align: "center", letterSpacing: Math.round(fontSize * -0.04) },
    transform: { x: comp.width / 2, y: Math.round(comp.height * 0.3), scale: 1, rotation: 0 },
    behindPeople: true,
  };
  const room = comp.tracks.find((t, i) => i > loc.trackIndex && !t.locked && !t.hidden && ops.trackAccepts(t.kind, "text") && ops.fitsInTrack(t, title.from, title.durationInFrames) && onlyTexts(comp, loc.trackIndex, i));
  let doc = tl;
  let trackId = room?.id ?? null;
  if (!trackId) {
    const added = ops.addTrack(tl, compId, "text", { index: loc.trackIndex + 1 });
    doc = added.timeline;
    trackId = added.trackId;
  }
  return { timeline: ops.addClip(doc, compId, trackId as string, title).timeline, textId: id };
}

/** No video or photo between two tracks: the text would go behind that one's people instead. */
const onlyTexts = (comp: Composition, low: number, high: number) => comp.tracks.slice(low + 1, high + 1).every((t) => !t.clips.some(hasPeople));

/** Puts a picture or a video under a clip whose background is out, filling the frame for as long as it lasts. */
export function putBehind(tl: Timeline, compId: string, clipId: string, asset: Asset): { timeline: Timeline; behindId: string } {
  const comp = requireComp(tl, compId);
  const loc = requireClip(comp, clipId);
  if (asset.kind !== "video" && asset.kind !== "image") throw new VideoToolError(`"${asset.id}" is ${asset.kind}: only a video or a picture can go behind.`);
  if (!hasPeople(loc.clip)) throw new VideoToolError(`"${clipId}" is a ${loc.clip.type} clip: only a video or a photo has a background to take out.`);
  const { clip } = loc;
  const known = ops.addAssetOnce(tl, asset);
  const made = ops.clipFromAsset(asset, comp, clip.from) as Clip;
  const longest = asset.kind === "video" ? made.durationInFrames : Infinity;
  const behind = { ...made, durationInFrames: Math.max(1, Math.min(clip.durationInFrames, longest)), fit: "cover", ...(asset.kind === "video" ? { volume: 0 } : {}) } as Clip;
  const below = comp.tracks[loc.trackIndex - 1];
  let doc = known;
  let trackId: string | null = null;
  if (below && !below.locked && !below.hidden && ops.trackAccepts(below.kind, behind.type) && ops.fitsInTrack(below, behind.from, behind.durationInFrames)) trackId = below.id;
  else {
    const added = ops.addTrack(known, compId, "video", { index: loc.trackIndex });
    doc = added.timeline;
    trackId = added.trackId;
  }
  doc = ops.addClip(doc, compId, trackId as string, behind).timeline;
  const now = requireClip(requireComp(doc, compId), clipId).clip as PersonClip;
  return { timeline: setCutout(doc, compId, clipId, cutoutOf("none", now.cutout)), behindId: behind.id };
}

const ACTIONS = ["remove", "text_behind", "restore"] as const;

/** The agent's `cutout` tool, for what changes the document. */
export function editCutout(tl: Timeline, compId: string, input: Json): EditResult {
  const action = String(input.action ?? "");
  if (!(ACTIONS as readonly string[]).includes(action)) throw new VideoToolError(`action must be one of try, status, ${ACTIONS.join(", ")}, got ${JSON.stringify(input.action)}.`);
  const comp = requireComp(tl, compId);
  const loc = requireClip(comp, input.clip_id);
  const { clip } = loc;
  if (loc.track.locked) throw new VideoToolError(`Track "${loc.track.name}" (${loc.track.id}) is locked. Unlock it first if the user wants it edited.`);
  if (action === "text_behind") {
    if (clip.type === "text") {
      const on = input.on !== false;
      if (on && !canGoBehind(comp, clip)) throw new VideoToolError(`"${loc.clip.id}" has no video or photo on a track under it while it is on screen.`);
      return { timeline: setBehindPeople(tl, compId, clip.id, on), clipIds: [clip.id], message: on ? `"${clip.id}" goes behind the people of ${peopleUnder(comp, clip).map((n) => `"${n.clip.id}"`).join(", ")}.` : `"${clip.id}" is in front again.` };
    }
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!text) throw new VideoToolError("Pass the words in text, or the id of a text clip in clip_id.");
    const made = addTextBehind(tl, compId, clip.id, text);
    return { timeline: made.timeline, clipIds: [made.textId], select: [made.textId], message: `Added the text "${made.textId}" behind the people of "${clip.id}". Change it with update_clip like any other.` };
  }
  if (!hasPeople(clip)) throw new VideoToolError(`"${clip.id}" is a ${clip.type} clip: only a video or a photo has a background to take out.`);
  if (action === "restore") return { timeline: setCutout(tl, compId, clip.id, undefined), clipIds: [clip.id], message: `"${clip.id}" has its background again.` };
  if (input.asset_id !== undefined) {
    const asset = tl.assets.find((a) => a.id === String(input.asset_id));
    if (!asset) throw new VideoToolError(`No asset "${String(input.asset_id)}". Assets: ${tl.assets.map((a) => a.id).join(", ") || "none"}.`);
    const put = putBehind(tl, compId, clip.id, asset);
    return { timeline: put.timeline, clipIds: [clip.id, put.behindId], message: `The background of "${clip.id}" goes out and "${asset.name}" goes behind it, as the clip "${put.behindId}" under it.` };
  }
  const behind = (input.behind ?? (input.color !== undefined ? "color" : input.blur !== undefined ? "blur" : "none")) as ClipCutout["behind"];
  if (!["none", "blur", "color"].includes(behind)) throw new VideoToolError(`behind must be none, blur or color, got ${JSON.stringify(input.behind)}.`);
  const cutout: ClipCutout = { ...cutoutOf(behind, clip.cutout), ...(input.blur !== undefined ? { blur: Number(input.blur) } : {}), ...(input.color !== undefined ? { color: String(input.color) } : {}) };
  const said = behind === "none" ? "what is on the tracks under it shows behind" : behind === "blur" ? "it goes blurred behind" : `${cutout.color} behind`;
  return { timeline: setCutout(tl, compId, clip.id, cutout), clipIds: [clip.id], message: `The background of "${clip.id}" goes out: ${said}.` };
}

/** The frames a clip is on screen with, for how long cutting it takes. */
export const clipSecs = (clip: Clip, fps: number) => (clipEnd(clip) - clip.from) / fps;
