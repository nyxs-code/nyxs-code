import { TEXT_ANIMATION_KINDS, type TextAnimation, type TextAnimationKind, type TextClip } from "./timelineSchema";
import { cutText, goesByParts, TEXT_STAGGER } from "./textParts";

// The named ways a text comes in and leaves: each is an ordinary text animation by letters, words or lines, so it
// can be changed afterwards field by field. The interface and the agent's `effect` {action: "animate", text_style}
// both build it here, so the same style on the same text gives the same animation.

export const TEXT_MOTION_CATEGORIES = ["soft", "lively", "strong", "playful"] as const;
export type TextMotionCategory = (typeof TEXT_MOTION_CATEGORIES)[number];

/** A side without its length: `pace` says how long it takes. */
type Side = Omit<TextAnimation, "durationInFrames">;

interface Def {
  id: string;
  category: TextMotionCategory;
  in: Side;
  /** How it leaves; as it came when missing. */
  out?: Side;
  /** Seconds a part takes, and seconds it waits for the one before. */
  pace: readonly [number, number];
}

const DEFS = [
  { id: "mist", category: "soft", in: { kind: "blur", unit: "letter", from: { blur: 0.35, y: 0.1 } }, pace: [0.6, 0.03] },
  { id: "tide", category: "soft", in: { kind: "slide-up", unit: "word", from: { y: 0.6 } }, pace: [0.6, 0.08] },
  { id: "breath", category: "soft", in: { kind: "scale", unit: "word", from: { scale: 0.88, blur: 0.12 } }, pace: [0.7, 0.09] },
  { id: "horizon", category: "soft", in: { kind: "fade", unit: "letter", order: "center", from: { spacing: 0.35 } }, pace: [0.8, 0.012] },
  { id: "curtain", category: "soft", in: { kind: "slide-down", unit: "line", from: { y: -0.5 } }, pace: [0.6, 0.16] },
  { id: "embers", category: "soft", in: { kind: "fade", unit: "letter", order: "random", from: { y: 0.25, blur: 0.15 } }, pace: [0.5, 0.025] },
  { id: "whisper", category: "soft", in: { kind: "fade", unit: "word", from: { x: 0.35, blur: 0.08 } }, pace: [0.55, 0.1] },
  { id: "ripple", category: "lively", in: { kind: "slide-up", unit: "letter", easing: "back-out", from: { y: 0.7 } }, pace: [0.4, 0.028] },
  { id: "staircase", category: "lively", in: { kind: "slide-up", unit: "letter", from: { x: -0.4, y: 1.1 } }, pace: [0.35, 0.04] },
  { id: "breeze", category: "lively", in: { kind: "slide-left", unit: "letter", from: { x: 1.6, rotation: 12 } }, pace: [0.4, 0.025] },
  { id: "headwind", category: "lively", in: { kind: "slide-right", unit: "word", from: { x: -1.4 } }, pace: [0.4, 0.07] },
  { id: "bloom", category: "lively", in: { kind: "scale", unit: "letter", order: "center", easing: "back-out", from: { scale: 0.2 } }, pace: [0.4, 0.03] },
  { id: "zipper", category: "lively", in: { kind: "slide-down", unit: "letter", order: "center", from: { y: -0.8 } }, pace: [0.35, 0.03] },
  { id: "sprint", category: "lively", in: { kind: "slide-left", unit: "word", easing: { bezier: [0.1, 0.9, 0.2, 1] }, from: { x: 3, blur: 0.1 } }, pace: [0.45, 0.06] },
  { id: "backwards", category: "lively", in: { kind: "slide-right", unit: "letter", order: "end", from: { x: -0.9 } }, pace: [0.3, 0.025] },
  { id: "hammer", category: "strong", in: { kind: "scale", unit: "word", easing: { bezier: [0.6, 0, 0.9, 0.5] }, from: { scale: 2.6 } }, out: { kind: "fade", unit: "word" }, pace: [0.22, 0.16] },
  { id: "stamp", category: "strong", in: { kind: "scale", easing: "ease-in", from: { scale: 2.2, rotation: -8 } }, out: { kind: "fade" }, pace: [0.25, 0] },
  { id: "burst", category: "strong", in: { kind: "scale", unit: "letter", order: "center", from: { scale: 0, spacing: -0.4 } }, pace: [0.4, 0.008] },
  { id: "press", category: "strong", in: { kind: "scale", unit: "line", from: { scale: 1.6, blur: 0.12 } }, pace: [0.35, 0.18] },
  { id: "magnet", category: "strong", in: { kind: "fade", unit: "letter", easing: { bezier: [0.7, 0, 0.2, 1] }, from: { spacing: 1.2 } }, pace: [0.6, 0] },
  { id: "arrival", category: "strong", in: { kind: "slide-up", unit: "line", easing: { bezier: [0.1, 0.9, 0.2, 1] }, from: { y: 1.4 } }, pace: [0.6, 0.12] },
  { id: "hail", category: "playful", in: { kind: "slide-down", unit: "letter", order: "random", easing: "bounce", from: { y: -1.8 } }, out: { kind: "slide-down", unit: "letter", order: "random", from: { y: -1 } }, pace: [0.7, 0.03] },
  { id: "springs", category: "playful", in: { kind: "scale", unit: "letter", easing: "elastic", from: { scale: 0.3 } }, out: { kind: "scale", unit: "letter", from: { scale: 0.3 } }, pace: [0.8, 0.035] },
  { id: "tumble", category: "playful", in: { kind: "slide-down", unit: "letter", easing: "back-out", from: { y: -0.9, rotation: -70 } }, pace: [0.5, 0.04] },
  { id: "dominoes", category: "playful", in: { kind: "fade", unit: "letter", easing: "bounce", from: { rotation: 80, x: 0.2 } }, out: { kind: "fade", unit: "letter", from: { rotation: 80 } }, pace: [0.6, 0.045] },
  { id: "popcorn", category: "playful", in: { kind: "scale", unit: "letter", order: "random", easing: "back-out", from: { scale: 0, y: 0.4 } }, pace: [0.35, 0.035] },
  { id: "pinwheel", category: "playful", in: { kind: "scale", unit: "word", easing: "back-out", from: { scale: 0, rotation: -180 } }, pace: [0.55, 0.12] },
  { id: "marbles", category: "playful", in: { kind: "slide-left", unit: "letter", from: { x: 2.4, rotation: 270 } }, pace: [0.55, 0.035] },
] as const satisfies readonly Def[];

export type TextMotionId = (typeof DEFS)[number]["id"];
export const TEXT_MOTIONS: readonly (Def & { id: TextMotionId })[] = DEFS;
export const TEXT_MOTION_IDS = DEFS.map((d) => d.id) as readonly TextMotionId[];

export const isTextMotion = (v: unknown): v is TextMotionId => (TEXT_MOTION_IDS as readonly unknown[]).includes(v);

/** The most a side takes, however long the text is, and what's left of the clip for it to be read. */
const MAX_IN_SECS = 1.6;
const MAX_OUT_SECS = 0.7;

/** How many parts of a unit a text has. Lines are the written ones: those it's laid in aren't known here. */
export function countParts(text: string, unit: TextAnimation["unit"]): number {
  if (unit === undefined) return 1;
  if (unit === "line") return Math.max(1, text.split("\n").filter((l) => l.trim()).length);
  const words = cutText(text, unit).filter((p) => !p.gap);
  return Math.max(1, unit === "word" ? words.length : words.reduce((n, w) => n + Math.max(1, w.letters.length), 0));
}

/** A side of a style as long as its text asks for: each part at the style's pace, all of it within bounds. */
function timed(side: Side, [part, wait]: readonly [number, number], text: string, fps: number, most: number, quick: number): TextAnimation {
  const count = countParts(text, side.unit);
  const own = part * quick;
  const rest = Math.min(Math.max(0, most - own), wait * quick * (count - 1));
  const secs = own + rest;
  const stagger = count > 1 ? Math.round(Math.min(0.95, rest / secs) * 100) / 100 : undefined;
  return { ...side, durationInFrames: Math.max(1, Math.round(secs * fps)), ...(stagger !== undefined ? { stagger } : {}) };
}

/** The animation a style gives a text clip. Leaving is quicker than coming in, and both fit in the clip. */
export function textMotion(id: TextMotionId, clip: Pick<TextClip, "text" | "durationInFrames">, fps: number, sides: "both" | "in" | "out" = "both"): NonNullable<TextClip["animation"]> {
  const def = TEXT_MOTIONS.find((d) => d.id === id)!;
  const secs = clip.durationInFrames / fps;
  const make = (side: "in" | "out") => {
    const most = side === "in" ? Math.min(MAX_IN_SECS, secs * 0.45) : Math.min(MAX_OUT_SECS, secs * 0.25);
    const look = side === "in" ? def.in : (def.out ?? def.in);
    return timed(look, def.pace, clip.text, fps, Math.max(1 / fps, most), side === "in" ? 1 : 0.6);
  };
  return { ...(sides !== "out" ? { in: make("in") } : {}), ...(sides !== "in" ? { out: make("out") } : {}) };
}

/** Everything a text can come in with: the named styles, and the ones that move it whole or write it themselves. */
export type TextAnimationId = TextMotionId | TextAnimationKind;
export const TEXT_ANIMATION_GROUPS = ["letter", "word", "line", "whole"] as const;
export type TextAnimationGroup = (typeof TEXT_ANIMATION_GROUPS)[number];

export const TEXT_ANIMATION_LIST: readonly { id: TextAnimationId; group: TextAnimationGroup }[] = [
  ...TEXT_MOTIONS.map((s) => ({ id: s.id, group: s.in.unit ?? ("whole" as const) })),
  ...TEXT_ANIMATION_KINDS.map((id) => ({ id, group: "whole" as const })),
];

export const isTextAnimation = (v: unknown): v is TextAnimationId => TEXT_ANIMATION_LIST.some((a) => a.id === v);

/** Seconds the ones that write the text take: there is something to read in them meanwhile. */
const KIND_SECS: Partial<Record<TextAnimationKind, number>> = { typewriter: 0.8, words: 0.6, underline: 0.6, highlight: 0.6, count: 1.2, countdown: 3, spoiler: 1.5 };

/** What an animation gives a text: a style, how it comes in and leaves; the rest, how it comes in, or leaves when
 *  that is the side asked for. */
export function textAnimation(id: TextAnimationId, clip: Pick<TextClip, "text" | "durationInFrames">, fps: number, sides: "both" | "in" | "out" = "both"): NonNullable<TextClip["animation"]> {
  if (isTextMotion(id)) return textMotion(id, clip, fps, sides);
  const secs = (KIND_SECS[id] ?? 0.5) * (sides === "out" ? 0.6 : 1);
  return { [sides === "out" ? "out" : "in"]: { kind: id, durationInFrames: Math.max(1, Math.min(clip.durationInFrames, Math.round(secs * fps))) } };
}

/** What tells a style from another: not its parts nor its order, which the user changes and it goes on being it. */
const looks = (a: Pick<TextAnimation, "kind" | "easing" | "from">) => JSON.stringify([a.kind, a.easing, a.from]);

/** Which one a side of a text has, whatever was changed of it; null without any. */
export function textAnimationOf(clip: Pick<TextClip, "animation">, side: "in" | "out" = "in"): TextAnimationId | null {
  const own = clip.animation?.[side];
  if (!own) return null;
  if (!goesByParts(own)) return own.kind;
  return TEXT_MOTIONS.find((d) => looks(side === "in" ? d.in : (d.out ?? d.in)) === looks(own))?.id ?? own.kind;
}

/** What a part takes and how long it waits for the one before, in seconds. */
export interface TextPace {
  part: number;
  wait: number;
}

export function textPace(a: TextAnimation, text: string, fps: number): TextPace {
  const count = countParts(text, a.unit);
  const secs = a.durationInFrames / fps;
  const stagger = count > 1 ? (a.stagger ?? TEXT_STAGGER) : 0;
  return { part: secs * (1 - stagger), wait: count > 1 ? (secs * stagger) / (count - 1) : 0 };
}

/** The animation at another pace: its whole length and how it's shared out come from the two. */
export function atPace(a: TextAnimation, text: string, fps: number, pace: Partial<TextPace>): TextAnimation {
  const { part, wait } = { ...textPace(a, text, fps), ...pace };
  const rest = Math.max(0, wait) * (countParts(text, a.unit) - 1);
  // Nearly one by one at most: past that it's the part that gets longer.
  const secs = Math.max(1 / fps, part + rest, rest / 0.95);
  return { ...a, durationInFrames: Math.max(1, Math.round(secs * fps)), ...(rest > 0 || a.stagger !== undefined ? { stagger: Math.round((rest / secs) * 1e4) / 1e4 } : {}) };
}
