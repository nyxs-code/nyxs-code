import { clipOfStretch, type Stretch } from "@/lib/video/footageSearch";
import { getPlayhead, getTimelineState, timelineActions } from "@/lib/video/timelineStore";

/** Adds a piece of a file to the timeline, where it was dropped or at the playhead. */
export function placeStretch(assetId: string, stretch: Stretch, trackId: string | null = null, frame = getPlayhead()): void {
  const { timeline, compositionId } = getTimelineState();
  const comp = timeline?.compositions.find((c) => c.id === compositionId);
  const asset = timeline?.assets.find((a) => a.id === assetId);
  const clip = comp && asset && clipOfStretch(asset, comp, stretch, frame);
  if (clip) timelineActions.placeClip(clip, trackId);
}
