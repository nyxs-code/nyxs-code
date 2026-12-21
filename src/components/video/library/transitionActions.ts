import { useSyncExternalStore } from "react";
import { setTransition } from "@/lib/video/agentEdits";
import { getTimelineState, timelineActions } from "@/lib/video/timelineStore";
import type { Clip, Timeline } from "@/lib/video/timelineSchema";
import { presetTransition, transitionPreset } from "@/lib/video/transitionPresets";
import { catalogCard, installCard, LIBRARY_PREFIX } from "@/lib/video/transitionCatalog";

export const takesTransition = (clip: Clip) => clip.type !== "audio";

type Notice = { kind: "no-clip" } | { kind: "error"; message: string } | null;
let notice: Notice = null;
const listeners = new Set<() => void>();
const setNotice = (n: Notice) => {
  notice = n;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useTransitionNotice = () => useSyncExternalStore(subscribe, () => notice);
export const clearTransitionNotice = () => setNotice(null);

/** Sets a card's transition into these clips, in one undo step, with the agent's `set_transition`
 *  code (half a second, the card's direction). */
export function applyTransition(presetId: string, clipIds: string[]): boolean {
  if (presetId.startsWith(LIBRARY_PREFIX)) {
    void applyLibraryTransition(presetId.slice(LIBRARY_PREFIX.length), clipIds);
    return true;
  }
  const preset = transitionPreset(presetId);
  return !!preset && setInto(clipIds, () => presetTransition(preset));
}

/** A card of the library: put into the project first (a download the first time), then set like the others. */
export async function applyLibraryTransition(id: string, clipIds: string[]): Promise<boolean> {
  const s = getTimelineState();
  const card = catalogCard(id);
  if (!s.project || !card || !targets(clipIds).length) return setInto(clipIds, () => ({ kind: "shader", program: id }));
  try {
    await installCard(s.project.workspace, s.project.slug, card);
  } catch (e) {
    setNotice({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    return false;
  }
  return setInto(clipIds, (fps) => ({ kind: "shader", program: id, durationInFrames: Math.max(1, Math.round((card.durationMs / 1000) * fps)) }));
}

function targets(clipIds: string[]): Clip[] {
  const s = getTimelineState();
  const comp = s.timeline?.compositions.find((c) => c.id === s.compositionId);
  return comp ? comp.tracks.flatMap((t) => (t.locked ? [] : t.clips)).filter((c) => clipIds.includes(c.id) && takesTransition(c)) : [];
}

/** Sets a transition into these clips, in one undo step, with the agent's `set_transition` code. */
function setInto(clipIds: string[], input: (fps: number) => Record<string, unknown>): boolean {
  const s = getTimelineState();
  const comp = s.timeline?.compositions.find((c) => c.id === s.compositionId);
  if (!comp) return false;
  const clips = targets(clipIds);
  if (clips.length === 0) {
    setNotice({ kind: "no-clip" });
    return false;
  }
  let failure: string | null = null;
  const done = timelineActions.apply((tl, compId) => {
    let doc: Timeline = tl;
    for (const c of clips) {
      try {
        doc = setTransition(doc, compId, { clip_id: c.id, ...input(comp.fps) }).timeline;
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
        return tl;
      }
    }
    return doc;
  });
  setNotice(failure ? { kind: "error", message: failure } : null);
  return done && !failure;
}

export function selectedTransitionClips(): string[] {
  const s = getTimelineState();
  const comp = s.timeline?.compositions.find((c) => c.id === s.compositionId);
  if (!comp) return [];
  const ids = new Set(s.selection.clipIds);
  return comp.tracks.flatMap((t) => t.clips).filter((c) => ids.has(c.id) && takesTransition(c)).map((c) => c.id);
}
