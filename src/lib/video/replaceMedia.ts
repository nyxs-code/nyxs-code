/** The agent's side of replacing a clip's file: checks what `replaceClips` would silently skip and
 *  says what changed, with the same result as doing it in the editor. */
import { requireClip, requireComp, VideoToolError, type EditResult } from "./agentEdits";
import { closeGapAfter, isMediaClip, replaceClips, slowToFill, typeWith, type ReplaceNote } from "./replaceClip";
import { addAssetOnce, updateClip } from "./timelineOps";
import type { Asset, Timeline } from "./timelineSchema";

const IF_SHORT = ["gap", "slow", "close"] as const;
export type IfShort = (typeof IF_SHORT)[number];
const FITS = ["cover", "contain", "fill"] as const;

export interface ReplaceInput {
  clip_ids?: unknown;
  asset_id?: unknown;
  start_seconds?: unknown;
  if_short?: unknown;
  fit?: unknown;
}

export const REPLACE_IF_SHORT: readonly string[] = IF_SHORT;
export const REPLACE_FITS: readonly string[] = FITS;

function oneOf<T extends string>(value: unknown, allowed: readonly T[], name: string): T | undefined {
  if (value === undefined) return undefined;
  if (allowed.includes(value as T)) return value as T;
  throw new VideoToolError(`${name} must be one of ${allowed.join(", ")}, got ${JSON.stringify(value)}.`);
}

/** `imported`: the file came with the call, so it joins the assets in this same step. `leveled`: the
 *  clips whose volume has to be measured again, on the new file. */
export function replaceMedia(tl: Timeline, compId: string, input: ReplaceInput, imported?: Asset): EditResult & { leveled?: string[] } {
  const comp = requireComp(tl, compId);
  const ids = Array.isArray(input.clip_ids) ? [...new Set(input.clip_ids.map(String))] : [];
  if (ids.length === 0) throw new VideoToolError("Pass the clips in clip_ids.");
  const withFile = imported ? addAssetOnce(tl, imported) : tl;
  const assetId = imported?.id ?? String(input.asset_id ?? "");
  const asset = withFile.assets.find((a) => a.id === assetId);
  if (!asset) throw new VideoToolError(`No asset "${assetId}". Assets: ${tl.assets.map((a) => `${a.id} (${a.kind}, ${a.name})`).slice(0, 40).join(", ") || "none"}; or pass path to bring a file in.`);
  const ifShort = oneOf(input.if_short, IF_SHORT, "if_short") ?? "gap";
  const fit = oneOf(input.fit, FITS, "fit");
  for (const id of ids) {
    const { clip, track } = requireClip(comp, id);
    if (track.locked) throw new VideoToolError(`Track "${track.name}" (${track.id}) is locked. Unlock it first with track {action: "set", track_id: "${track.id}", locked: false}, if the user wants it edited.`);
    if (!isMediaClip(clip)) throw new VideoToolError(`"${id}" is a ${clip.type} clip, which plays no file. Change it with update_clip.`);
    if (!typeWith(clip, asset.kind)) throw new VideoToolError(`"${id}" is ${clip.type} and "${asset.id}" is ${asset.kind}: a video or image clip takes a video or an image, an audio clip a sound or a video's sound.`);
  }
  const start = input.start_seconds === undefined ? undefined : Number(input.start_seconds);
  if (start !== undefined && !(start >= 0)) throw new VideoToolError(`start_seconds must be 0 or more, got ${JSON.stringify(input.start_seconds)}.`);

  const r = replaceClips(withFile, compId, ids, asset.id, start === undefined ? {} : { start: start * comp.fps });
  if (r.notes.length === 0) return { timeline: tl, clipIds: ids, message: `${ids.join(", ")} already ${ids.length > 1 ? "play" : "plays"} "${asset.name}" (${asset.id}); nothing changed.` };
  let timeline = r.timeline;
  const said = r.notes.map((n) => {
    const lines: string[] = [];
    if (n.missingFrames > 0) {
      const filled = ifShort === "slow" ? slowToFill(timeline, compId, n.clipId, n.wantedFrames) : ifShort === "close" ? closeGapAfter(timeline, compId, n.clipId, n.missingFrames) : timeline;
      lines.push(shortText(n, ifShort, filled !== timeline));
      timeline = filled;
    }
    if (n.shape && fit === undefined) {
      const at = n.shape.at === "sides" ? "sides" : "top and bottom";
      lines.push(n.shape.fills ? `the file has another shape and fills the frame, cropped at the ${at} (fit: "contain" shows it whole)` : `the file has another shape and shows whole, with empty bands at the ${at} (fit: "cover" fills the frame)`);
    }
    if (n.covers) lines.push(`its ${n.covers > 1 ? `${n.covers} covered areas stay` : "covered area stays"} where ${n.covers > 1 ? "they were" : "it was"}, and what ${n.covers > 1 ? "they hide" : "it hides"} may be elsewhere in this file: look at several frames and move ${n.covers > 1 ? "them" : "it"} with frame before anything is exported`);
    if (n.lost.length) lines.push(`gone with the old file: ${n.lost.map((l) => ({ sound: "its sound", speed: "its speed change", zoom: "its slow zoom (kenBurns)" })[l]).join(", ")}`);
    if (n.oldSound.length) lines.push(`its detached sound (${n.oldSound.join(", ")}) is still the old file's`);
    if (n.oldCaptions) lines.push("the captions over it were written from the old file");
    return lines.length ? `${n.clipId}: ${lines.join("; ")}.` : "";
  });
  if (fit !== undefined) for (const n of r.notes) timeline = updateClip(timeline, compId, n.clipId, { fit });
  return {
    timeline,
    clipIds: r.notes.map((n) => n.clipId),
    select: r.notes.map((n) => n.clipId),
    leveled: r.notes.filter((n) => n.leveled).map((n) => n.clipId),
    message: [
      `${r.notes.map((n) => n.clipId).join(", ")} now ${r.notes.length > 1 ? "play" : "plays"} "${asset.name}" (${asset.id}), with the same place, framing, effects, keyframes and transitions.`,
      ...said.filter(Boolean),
    ].join("\n"),
  };
}

function shortText(n: ReplaceNote, ifShort: IfShort, done: boolean): string {
  const short = `the file is ${n.missingFrames} frames short of the clip's ${n.wantedFrames}${n.curveCut ? ", so the end was cut off with its speed curve" : ""}`;
  if (ifShort === "slow") return done ? `${short}: slowed to ${n.fillRate}x to fill it` : `${short}, and it can't be slowed enough to fill it (${n.curveCut ? "it has a speed curve" : "under 0.5x, or something took the place"}): the clip is shorter and leaves a gap`;
  if (ifShort === "close") return done ? `${short}: later clips on its track moved left to close the gap` : `${short}; nothing follows it on its track, so there was no gap to close`;
  return `${short}: the clip is shorter and nothing else moved (if_short: "slow"${n.fillRate === null ? " can't fill it" : ` would play it at ${n.fillRate}x`}, "close" closes the gap)`;
}
