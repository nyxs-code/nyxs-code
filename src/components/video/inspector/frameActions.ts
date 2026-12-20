import { useSyncExternalStore } from "react";
import { findFace } from "@/lib/video/frameFace";
import { applyLayout, type FrameCorner, type FrameFocus, type FrameLayout } from "@/lib/video/frameEdits";
import { cancelReframe } from "@/lib/video/reframeApi";
import { locateClip } from "@/lib/video/timelineOps";
import { newId, type Timeline, type VideoClip } from "@/lib/video/timelineSchema";
import { commit, getPlayhead, getTimelineState, timelineActions } from "@/lib/video/timelineStore";

let looking: string | null = null;
const listeners = new Set<() => void>();
const setLooking = (job: string | null) => {
  looking = job;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
/** Whether a layout is being refined with the face it found. */
export const useFindingFace = () => useSyncExternalStore(subscribe, () => looking !== null);

/**
 * Puts the clips in a layout at once, around their middle, and then around the face when one is
 * found: the window never waits for it. Both are the same undo step. Anything the user does meanwhile
 * wins, and no face, or no detector, leaves the middle.
 */
export async function placeClips(workspace: string, slug: string, clipIds: string[], layout: FrameLayout, corner?: FrameCorner): Promise<boolean> {
  if (looking) void cancelReframe(looking).catch(() => undefined);
  setLooking(null);
  const step = newId("layout");
  const before = getTimelineState();
  const comp = before.timeline?.compositions.find((c) => c.id === before.compositionId);
  if (!comp) return false;
  const put = (tl: Timeline, focus?: ReadonlyMap<string, FrameFocus>) => applyLayout(tl, comp.id, { clip_ids: clipIds, layout, corner, focus }).timeline;
  timelineActions.apply((tl) => put(tl), { coalesce: step });
  const placed = getTimelineState().timeline;
  const videos = clipIds.map((id) => locateClip(comp, id)?.clip).filter((c): c is VideoClip => c?.type === "video");
  if (layout === "full" || !placed || !videos.length) return true;
  setLooking(step);
  try {
    const focus = new Map<string, FrameFocus>();
    for (const clip of videos) {
      const face = await findFace(workspace, slug, clip, comp.fps, getPlayhead(), step).catch(() => undefined);
      if (looking !== step) return true;
      if (face) focus.set(clip.id, face);
    }
    // From the document before the layout, so what it moved isn't moved twice.
    if (focus.size && before.timeline && getTimelineState().timeline === placed) commit(put(before.timeline, focus), { coalesce: step, sticky: true });
  } finally {
    if (looking === step) setLooking(null);
  }
  return true;
}
