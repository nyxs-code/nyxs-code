import { canMove, setMotion, setTextMotion, type MotionPatch } from "@/lib/video/motionEdits";
import { isTextAnimation } from "@/lib/video/textMotions";
import type { Clip, Timeline } from "@/lib/video/timelineSchema";
import { getTimelineState, timelineActions } from "@/lib/video/timelineStore";
import { kindOfCard, MOVE_CARDS, type MoveCard, type MoveSide } from "./moveCards";
import { setMotionNotice } from "./motionActions";

// What a card of the movement does, wherever it's pressed or dropped, with the same functions as the agent's
// `effect` {action: "animate"}.

const isText = (clip: Clip) => clip.type === "text";

/** Of the open composition, the clips among `ids` that `takes` accepts, on tracks that can be edited. */
function clipsFor(ids: readonly string[], takes: (clip: Clip) => boolean): string[] {
  const s = getTimelineState();
  const comp = s.timeline?.compositions.find((c) => c.id === s.compositionId);
  return comp ? comp.tracks.flatMap((t) => (t.locked ? [] : t.clips)).filter((c) => ids.includes(c.id) && takes(c)).map((c) => c.id) : [];
}

function put(ids: string[], of: "move" | "text", change: (tl: Timeline, compId: string) => Timeline): boolean {
  setMotionNotice(ids.length ? null : { kind: "no-clip", of });
  return ids.length > 0 && timelineActions.apply(change);
}

/** What a card puts on a side: only its kind, and the rest is filled in as for the agent. */
export const patchOfCard = (side: MoveSide, card: MoveCard): MotionPatch => ({ [side]: { kind: kindOfCard(card) } });

export function applyMove(side: MoveSide, card: MoveCard, clipIds: readonly string[]): boolean {
  if (!MOVE_CARDS.some((c) => c.side === side && c.card === card)) return false;
  const ids = clipsFor(clipIds, canMove);
  return put(ids, "move", (tl, compId) => setMotion(tl, compId, ids, patchOfCard(side, card)));
}

export function applyTextAnimation(id: string, clipIds: readonly string[]): boolean {
  if (!isTextAnimation(id)) return false;
  const ids = clipsFor(clipIds, isText);
  return put(ids, "text", (tl, compId) => setTextMotion(tl, compId, ids, id));
}

export const selectedClips = (): readonly string[] => getTimelineState().selection.clipIds;
