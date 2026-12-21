import type { Translations } from "@/lib/i18n";
import { isTextMotion, type TextAnimationId } from "@/lib/video/textMotions";
import { MOTION_LOOP_KINDS, MOTION_MOVE_KINDS, type Clip, type MotionLoopKind, type MotionMoveKind, type TextAnimationKind } from "@/lib/video/timelineSchema";

// The cards of the movement: which ones each part of a clip has, and their names. The four slides are one card,
// whose direction is chosen afterwards.

export const MOVE_SIDES = ["in", "loop", "out"] as const;
export type MoveSide = (typeof MOVE_SIDES)[number];
type SlideKind = Extract<MotionMoveKind, `slide-${string}`>;
export type MoveCard = "slide" | Exclude<MotionMoveKind, SlideKind> | MotionLoopKind;

const isSlide = (kind: string): kind is SlideKind => kind.startsWith("slide-");
export const cardOfKind = (kind: MotionMoveKind | MotionLoopKind): MoveCard => (isSlide(kind) ? "slide" : (kind as MoveCard));

const MOVES = [...new Set(MOTION_MOVE_KINDS.map(cardOfKind))];
export const MOVE_CARDS: readonly { side: MoveSide; card: MoveCard }[] = MOVE_SIDES.flatMap((side) => (side === "loop" ? MOTION_LOOP_KINDS : MOVES).map((card) => ({ side, card })));

/** The kind a card first puts: a slide comes from the right and leaves to the left. */
export const kindOfCard = (card: MoveCard): MotionMoveKind | MotionLoopKind => (card === "slide" ? "slide-left" : card);

/** The card a clip wears on a side; null without any. */
export function moveCardOf(clip: Clip, side: MoveSide): MoveCard | null {
  const kind = clip.motion?.[side]?.kind;
  return kind ? cardOfKind(kind) : null;
}

export function moveName(side: MoveSide, card: MoveCard, t: Translations["videoLibrary"]): string {
  if (side === "loop") return t.motionLoops[card as MotionLoopKind];
  if (card === "slide") return t.moveSlide;
  if (side === "out" && card === "fade") return t.moveFadeOut;
  if (side === "out" && card === "pop") return t.movePopOut;
  return t.motionMoves[card as Exclude<MotionMoveKind, SlideKind>];
}

const KIND_KEYS: Record<TextAnimationKind, keyof Translations["videoPanel"]["animations"]> = {
  fade: "fade",
  "slide-up": "slideUp",
  "slide-down": "slideDown",
  "slide-left": "slideLeft",
  "slide-right": "slideRight",
  scale: "scale",
  blur: "blur",
  typewriter: "typewriter",
  words: "words",
  underline: "underline",
  highlight: "highlight",
  count: "count",
  countdown: "countdown",
  spoiler: "spoiler",
};

export const textAnimationName = (id: TextAnimationId, { videoLibrary, videoPanel }: Pick<Translations, "videoLibrary" | "videoPanel">): string =>
  isTextMotion(id) ? videoLibrary.textMotions[id] : videoPanel.animations[KIND_KEYS[id]];
