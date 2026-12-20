// Where what was just recorded goes in the document.

import { addTrack, addClip, clipFromAsset, findFreeSlot, getComposition } from "./timelineOps";
import type { Asset, Timeline } from "./timelineSchema";

/** A name no other file of the project has: "Voice", "Voice 2"… */
export function recordName(tl: Timeline, base: string): string {
  const taken = new Set(tl.assets.map((a) => a.name));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

export function withAsset(tl: Timeline, asset: Asset): Timeline {
  return { ...tl, assets: [...tl.assets.filter((a) => a.id !== asset.id), asset] };
}

/**
 * Adds a voice at `frame`, on the track of the voices recorded before when it is free there, else on one
 * of its own under the others, where it was seen growing: what was on the timeline stays as it was.
 */
export function placeVoice(tl: Timeline, compId: string, asset: Asset, frame: number, trackName: string): { timeline: Timeline; clipId: string | null } {
  const before = withAsset(tl, asset);
  const comp = getComposition(before, compId) ?? before.compositions[0];
  const clip = comp && clipFromAsset(asset, comp, frame);
  if (!clip) return { timeline: before, clipId: null };
  const own = comp.tracks.find((t) => t.kind === "audio" && !t.locked && !t.muted && t.name.startsWith(trackName) && findFreeSlot(t, clip.from, clip.durationInFrames) === clip.from);
  if (own) return addClip(before, comp.id, own.id, clip);
  const names = new Set(comp.tracks.map((t) => t.name));
  let name = trackName;
  for (let n = 2; names.has(name); n++) name = `${trackName} ${n}`;
  const added = addTrack(before, comp.id, "audio", { name, index: 0 });
  return added.trackId ? addClip(added.timeline, comp.id, added.trackId, clip) : { timeline: before, clipId: null };
}
