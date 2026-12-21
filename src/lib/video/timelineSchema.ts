// Nyxs Video timeline schema: the source of truth for timeline.json.
// The template keeps a byte-identical copy of everything below this header at
// src-tauri/resources/video-template/nyxs/engine/schema.ts (a vitest test checks it).
// This module must stay dependency-free so both copies compile on their own.

export const TIMELINE_VERSION = 1;

export interface Timeline {
  version: 1;
  compositions: Composition[];
  /** Media the project knows about, referenced by clips through `assetId`. */
  assets: Asset[];
}

export interface Composition {
  /** Remotion composition id, [A-Za-z0-9-]. */
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  /** CSS color. */
  background: string;
  /** Index 0 = bottom layer, last = top layer. */
  tracks: Track[];
  markers: Marker[];
  /** Notes the user left on a frame ("this cut feels slow"). Missing in files written before them. */
  comments?: TimelineComment[];
  /** Motion blur of every clip that doesn't say its own, 0..1 (see `motionBlur` in a clip). None when missing. */
  motionBlur?: number;
}

export interface Marker {
  id: string;
  frame: number;
  label: string;
  color?: string;
}

/** A note pinned to a frame. Its `number` is kept for good, so "comment 2" always means the same
 *  one, in the editor and for the agent. */
export interface TimelineComment {
  id: string;
  number: number;
  frame: number;
  note: string;
  author: "user" | "agent";
  /** Epoch milliseconds. */
  createdAt: number;
  /** Set when it no longer needs attention; it stays, greyed, until deleted. */
  resolution?: { by: "user" | "agent"; at: number; what?: string };
}

export type TrackKind = "video" | "audio" | "text" | "overlay";

export interface Track {
  id: string;
  name: string;
  kind: TrackKind;
  hidden?: boolean;
  muted?: boolean;
  locked?: boolean;
  /** 0..2, audio/video tracks. */
  volume?: number;
  /** Sorted by `from`, never overlapping within a track. */
  clips: Clip[];
}

export interface Asset {
  id: string;
  kind: "video" | "image" | "audio" | "font";
  /** Path relative to the project's public/ folder, e.g. "media/intro.mov". */
  src: string;
  /** Display name. For fonts it is also the CSS font-family that TextStyle.fontFamily uses. */
  name: string;
  /** At the asset's own fps, for video/audio. */
  durationInFrames?: number;
  fps?: number;
  width?: number;
  height?: number;
}

interface ClipBase {
  id: string;
  /** Start frame on the composition. */
  from: number;
  durationInFrames: number;
  name?: string;
  transform?: Transform;
  opacity?: Animatable<number>;
  /** Transition INTO this clip from the previous clip on the same track. */
  transitionIn?: Transition;
  effects?: Effect[];
  /** Cut off each side of the picture (video, image and scene clips). */
  crop?: ClipCrop;
  /** Shows only a part of the picture (video, image and scene clips). */
  mask?: ClipMask;
  /** How it comes in, moves and leaves, without keyframes: added to what its transform does, so it stays right
   *  whatever the clip lasts. */
  motion?: ClipMotion;
  /** How long the shutter stays open, 0..1 of a frame (0.5 looks as film does). Only while it moves; 0 takes the
   *  composition's off this clip. */
  motionBlur?: number;
}

/** Slides are named by where the clip goes: "slide-up" comes from below and, leaving, goes on upwards. */
export type MotionMoveKind =
  | "fade"
  | "slide-up"
  | "slide-down"
  | "slide-left"
  | "slide-right"
  | "grow"
  | "shrink"
  | "spin"
  | "drop"
  | "pop"
  | "blur"
  | "flicker";

export type MotionLoopKind = "float" | "pulse" | "breathe" | "sway" | "shake" | "spin" | "blink" | "jelly" | "orbit";

/** How a clip comes in, or leaves: leaving, the easing is played backwards. */
export interface MotionMove {
  kind: MotionMoveKind;
  /** 0..1, how far it goes; 0.5 when missing. */
  strength?: number;
  /** When it doesn't fit in the clip with the other one, both are shortened as it's drawn. */
  durationInFrames: number;
  /** "ease-out" when missing, or the kind's own ("back-out" to pop, "bounce" to drop). */
  easing?: Easing;
}

/** A movement that repeats while the clip is on. */
export interface MotionLoop {
  kind: MotionLoopKind;
  /** 0..1; 0.5 when missing. */
  strength?: number;
  /** Times its usual pace; 1 when missing. */
  speed?: number;
  /** "music": as strong at each moment as the sound of the timeline, more by its low notes. */
  sync?: "clock" | "music";
  /** The clip whose sound it follows; without it, the music, or all there is to hear when none is marked as such. */
  sound?: string;
  /** Frames of the loop already gone when the clip starts: what a cut leaves, so nothing jumps there. */
  offset?: number;
  /** Which shake it is; the clip's id says it when missing. */
  seed?: number;
}

export interface ClipMotion {
  in?: MotionMove;
  loop?: MotionLoop;
  out?: MotionMove;
}

/** Shares of the picture itself (0.1 = a tenth of its width or height), whatever its size on screen. */
export interface ClipCrop {
  left?: Animatable<number>;
  top?: Animatable<number>;
  right?: Animatable<number>;
  bottom?: Animatable<number>;
}

export interface ClipMask {
  /** "line" shows one side of a straight edge. */
  shape: "circle" | "rect" | "line";
  /** The center, as a share of the picture's width and height (0.5, 0.5 = its middle). */
  x: Animatable<number>;
  y: Animatable<number>;
  /** Shares of the picture's shorter side; a line has none. The height is the width when missing. */
  width?: Animatable<number>;
  height?: Animatable<number>;
  /** Degrees. A line at 0 is vertical and shows what is on its right. */
  rotation?: Animatable<number>;
  /** Soft edge, 0..1: a share of the mask's shorter side. */
  feather?: Animatable<number>;
  /** A rectangle's corners, 0 (square) to 1 (as round as they can be). */
  radius?: number;
  /** Hides the shape and shows the rest. */
  invert?: boolean;
  /** A colored edge inside the mask; its width is a share of the mask's shorter side. */
  border?: { width: number; color: string };
}

export type Clip = VideoClip | ImageClip | AudioClip | TextClip | ShapeClip | SceneClip | CaptionsClip;
export type ClipType = Clip["type"];

/** A speed that changes inside a clip: the editor's curve, read by the player and the render. */
export interface SpeedPoint {
  /** Frames of the clip, from its start. */
  frame: number;
  /** 0.25..4. */
  speed: number;
}

export interface SpeedCurve {
  points: SpeedPoint[];
}

/** The speed at a frame of the clip, straight between the points around it. */
export function speedAtFrame(points: SpeedPoint[], frame: number): number {
  if (!points.length) return 1;
  if (frame <= points[0].frame) return points[0].speed;
  const last = points[points.length - 1];
  if (frame >= last.frame) return last.speed;
  for (let i = 1; i < points.length; i++) {
    if (points[i].frame < frame) continue;
    const a = points[i - 1];
    const b = points[i];
    const t = (frame - a.frame) / (b.frame - a.frame || 1);
    return a.speed + (b.speed - a.speed) * t;
  }
  return last.speed;
}

/** The source frames a curve consumes over `frames` frames of the clip. The player, the render
 *  and the editor all seek by this same sum. */
export function speedCurveFrames(curve: SpeedCurve, frames: number): number {
  const n = Math.max(1, frames);
  let total = 0;
  for (let f = 0; f < n; f++) total += speedAtFrame(curve.points, f);
  return total;
}

/** What the app does to a clip's sound. Its file is never touched: the app makes another one, and the
 *  clip plays its original until that is ready. */
export interface ClipSound {
  /** How much of the noise behind the voice goes, 0..1. */
  clean?: number;
  /** What brings it to the volume every clip shares, in dB, as it was measured; 0 when it had it. */
  gainDb?: number;
}

const hundredths = (v: number | undefined) => Math.floor((v ?? 0) * 100 + 0.5);

/** The beats of a song shown over its clip, as the user counts them. They are found once per file and
 *  kept apart (`beats.ts`): here is only how to read them. */
export interface ClipBeats {
  /** Half as fast, or twice. */
  tempo?: 0.5 | 2;
  /** Which beat of the bar is the strong one, counted from the one that was found. */
  strong?: number;
}

/** What names the sound a clip needs among those made of its file ("85_60_-35": noise, gain, pan).
 *  Null for a clip that plays its file as it is. */
export function soundKey(clip: { pan?: number; sound?: ClipSound }): string | null {
  const key = [hundredths(clip.sound?.clean), Math.floor((clip.sound?.gainDb ?? 0) * 10 + 0.5), hundredths(clip.pan)];
  return key.some((v) => v !== 0) ? key.join("_") : null;
}

/** The seconds of its file a clip plays. */
export function soundSpan(clip: VideoClip | AudioClip, fps: number): [number, number] {
  const n = clip.durationInFrames;
  const used = clip.type === "audio" ? n : clip.speedCurve ? speedCurveFrames(clip.speedCurve, n) : n * (clip.playbackRate ?? 1);
  return [clip.trimStart / fps, (clip.trimStart + used) / fps];
}

/** Which point of a picture that covers its box is in the middle of it, as far as the picture reaches: what the
 *  vertical reframe writes. Shares of the picture, so it holds in another format. The box stays where it is;
 *  moving it with `transform` would uncover what is behind, as the picture is cut by it. */
export interface ClipFocus {
  x: Animatable<number>;
  y: Animatable<number>;
  /** 1 covers the box and no more; 1.1 is a tenth closer. */
  zoom?: Animatable<number>;
}

/** The picture without what is behind its people. */
export interface ClipCutout {
  /** What goes there: nothing (the tracks under it show), the same background blurred, or a color. */
  behind: "none" | "blur" | "color";
  /** 0..1, how strong the blur is; 0.45 when missing. */
  blur?: Animatable<number>;
  color?: string;
}

export interface VideoClip extends ClipBase {
  type: "video";
  assetId: string;
  /** Frames (at the composition fps) skipped at the start of the asset. */
  trimStart: number;
  /** 0.25..4 */
  playbackRate?: number;
  /** A speed that changes inside the clip; wins over `playbackRate` when present. */
  speedCurve?: SpeedCurve;
  volume?: Animatable<number>;
  /** -1 (left) .. 1 (right). */
  pan?: number;
  sound?: ClipSound;
  beats?: ClipBeats;
  fit?: "cover" | "contain" | "fill";
  cutout?: ClipCutout;
  focus?: ClipFocus;
}

export interface ImageClip extends ClipBase {
  type: "image";
  assetId: string;
  fit?: "cover" | "contain" | "fill";
  cutout?: ClipCutout;
  focus?: ClipFocus;
  /** Scale and offset (px) at the clip start and end, interpolated with ease-in-out. */
  kenBurns?: { fromScale: number; toScale: number; fromX: number; toX: number; fromY: number; toY: number };
}

export interface AudioClip extends ClipBase {
  type: "audio";
  assetId: string;
  /** Frames (at the composition fps) skipped at the start of the asset. */
  trimStart: number;
  volume?: Animatable<number>;
  /** -1 (left) .. 1 (right). */
  pan?: number;
  sound?: ClipSound;
  beats?: ClipBeats;
  /** Frames. */
  fadeIn?: number;
  /** Frames. */
  fadeOut?: number;
}

export interface TextClip extends ClipBase {
  type: "text";
  text: string;
  style: TextStyle;
  animation?: { in?: TextAnimation; out?: TextAnimation };
  /** Goes behind the people of the video under it. */
  behindPeople?: boolean;
}

export interface ShapeClip extends ClipBase {
  type: "shape";
  shape: "rect" | "circle" | "line";
  fill: string;
  stroke?: string;
  strokeWidth?: number;
  radius?: number;
  width: number;
  height: number;
}

/** A custom React component from the project's scenes/<file>.tsx (or a built-in scene), exported by name. */
export interface SceneClip extends ClipBase {
  type: "scene";
  /** File name inside scenes/, with or without the .tsx extension. */
  file: string;
  exportName: string;
  props?: Record<string, unknown>;
}

export interface CaptionsClip extends ClipBase {
  type: "captions";
  /** Times relative to the clip start. */
  captions: Caption[];
  style: TextStyle;
  mode: "line" | "word-highlight" | "karaoke";
  highlightColor?: string;
  /** How many words show at once (1 to 3 for shorts); by time when it's missing. */
  maxWords?: number;
  /** How each page comes on screen; the words' own timing still drives highlights and karaoke. */
  animation?: CaptionAnimation;
  /** Shows the words in capitals, keeping the text as transcribed. */
  uppercase?: boolean;
  /** How the word being said looks in "word-highlight" mode (over `highlightColor`). */
  active?: CaptionActiveStyle;
  /** Opacity, 0 to 1, of the words not being said (karaoke: not sung yet). */
  dim?: number;
  /** Words show up as they're said. */
  reveal?: boolean;
  /** The whole caption slanted, degrees. */
  tilt?: number;
  /** The language of the captions, as a code ("es"). */
  language?: string;
  /** The same speech in another language, shown with it. */
  second?: SecondCaptions;
}

/** A second language of the captions: whole phrases, not words, in the look of the first one. */
export interface SecondCaptions {
  /** A code ("en"). */
  language: string;
  /** Times relative to the clip start. */
  captions: Caption[];
  /** Its size next to the first language's; 0.72 when missing. */
  size?: number;
  /** Under the first language when missing. */
  position?: "below" | "above";
  /** Kept, but not shown in the video. */
  hidden?: boolean;
}

/** The word being said. Sizes in em, so they follow the font size. */
export interface CaptionActiveStyle {
  color?: string;
  /** A pill behind the word. */
  background?: string;
  /** 1 = the size of the other words. */
  scale?: number;
  /** Pill corners, em. */
  radius?: number;
  /** Pill padding left and right, em. */
  padding?: number;
  /** A coloured glow around the word. */
  glow?: string;
  /** Slant, degrees. */
  skew?: number;
}

export type CaptionAnimation = "none" | "pop" | "bounce" | "fade" | "typewriter";

export interface Caption {
  text: string;
  startMs: number;
  endMs: number;
  timestampMs?: number;
  confidence?: number;
  /** The last word of a phrase that came whole (from a subtitle file): the phrase never shares the
   *  screen with the next one and goes away at its own time. */
  phraseEnd?: boolean;
  /** The last word of a screen, in captions read line by line; without any, they change by time. */
  pageEnd?: boolean;
}

export interface TextStyle {
  /** A font asset's name, a Google Fonts family, or any CSS font stack. */
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  color: string;
  align: "left" | "center" | "right";
  lineHeight?: number;
  /** px */
  letterSpacing?: number;
  background?: string;
  padding?: number;
  radius?: number;
  /** CSS text-shadow. */
  shadow?: string;
  /** Text outline color (2px, scaled with fontSize). */
  stroke?: string;
  /** The outline's width, px; about 7 % of the font size when unset. */
  strokeWidth?: number;
  maxWidth?: number;
  /** A CSS gradient the words are painted with, instead of color. */
  gradient?: string;
  /** The box's shape: a ribbon with notched ends, or a speech bubble with a tail (needs background). */
  box?: "ribbon" | "bubble";
}

export type TextAnimationKind =
  | "fade"
  | "slide-up"
  | "slide-down"
  | "slide-left"
  | "slide-right"
  | "scale"
  | "blur"
  | "typewriter"
  | "words"
  | "underline"
  | "highlight"
  | "count"
  | "countdown"
  | "spoiler";

/** Letters are whole ones as they're read (an accent or an emoji goes with its own); a script that joins
 *  its letters goes by words. */
export type TextUnit = "letter" | "word" | "line";
export type TextOrder = "start" | "end" | "center" | "random";

/** How each part of a text is before it comes in, or once it has left. Lengths in em. */
export interface TextPartState {
  x?: number;
  y?: number;
  /** 1 = its own size. */
  scale?: number;
  /** Degrees. */
  rotation?: number;
  blur?: number;
  opacity?: number;
  /** How much further apart the parts of a line are. */
  spacing?: number;
}

/** The kind alone moves the whole text. The fades, the slides, "scale" and "blur" also go by parts, or with
 *  another easing or starting state: the others have a look of their own. */
export type TextAnimation = {
  kind: TextAnimationKind;
  /** All of it, from the first part to the last. */
  durationInFrames: number;
  /** The whole text at once when missing. */
  unit?: TextUnit;
  /** Which part goes first; "start" when missing. */
  order?: TextOrder;
  /** How much one waits for the one before, 0 (all at once) to 0.95 (nearly one by one); 0.6 when missing. */
  stagger?: number;
  /** "ease-out" when missing. Leaving, it's played backwards. */
  easing?: Easing;
  /** How far each part comes from, 0..1; 0.5, when missing, is `from` as it is. */
  strength?: number;
  /** Over what the kind starts from. */
  from?: TextPartState;
};

/** Position in px from the composition's top-left, of the clip's center; scale 1 = natural size. */
export interface Transform {
  x: Animatable<number>;
  y: Animatable<number>;
  scale: Animatable<number>;
  /** Degrees. */
  rotation: Animatable<number>;
  /** Which point of the clip (x, y) places, and the pivot for scale and rotation. */
  anchor?: "center" | "top-left";
}

/** A fixed value, or keyframes with frames RELATIVE to the clip start. */
export type Animatable<T> = T | { keyframes: Keyframe<T>[] };

/** `easing` shapes the segment that LEAVES this keyframe (towards the next one). Default linear. */
export interface Keyframe<T> {
  frame: number;
  value: T;
  easing?: Easing;
}

export type EasingName =
  | "linear"
  | "ease-in"
  | "ease-out"
  | "ease-in-out"
  | "spring"
  /** Stays as it was and jumps at the end. */
  | "hold"
  /** Goes back a little before it starts, or past the end before it settles. */
  | "back-in"
  | "back-out"
  | "elastic"
  | "bounce";

/** A name, or a curve of its own by its two handles, as CSS writes it: x goes from 0 to 1, y may leave it. */
export type Easing = EasingName | { bezier: readonly [number, number, number, number] };

export type TransitionKind = "fade" | "slide" | "wipe" | "flip" | "clock-wipe" | "iris" | "zoom" | "spin" | "blur" | "glitch" | "dip-white" | "dip-black" | "flash" | "light-leak" | "whip" | "bounce" | "diagonal-wipe" | "blinds" | "bars" | "checker" | "circle" | "heart" | "star" | "zoom-out" | "zoom-spin" | "rgb-split" | "cube" | "page-turn" | "shader" | "none";

/**
 * Plays over the first `durationInFrames` of the clip. If the previous clip on the track ends
 * exactly where this one starts, it keeps rendering underneath as the exiting side; otherwise
 * the clip transitions in from transparent.
 */
export interface Transition {
  kind: TransitionKind;
  durationInFrames: number;
  direction?: "from-left" | "from-right" | "from-top" | "from-bottom";
  /** `shader`: the id of its program, a file of the project at `transitions/<id>.json`. */
  program?: string;
}

/** A transition program's id: what its file is named by, so nothing else can be reached through it. */
export const TRANSITION_PROGRAM_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Amounts: blur in px; brightness/contrast/saturate as multipliers (1 = unchanged);
 * grayscale/sepia/invert 0..1; vignette 0..1; chroma-key tolerance 0..1.
 */
export type Effect =
  | { kind: "blur"; amount: Animatable<number> }
  | { kind: "brightness" | "contrast" | "saturate"; amount: Animatable<number> }
  | { kind: "grayscale" | "sepia" | "invert"; amount: Animatable<number> }
  | { kind: "hue-rotate"; degrees: Animatable<number> }
  | { kind: "drop-shadow"; x: number; y: number; blur: number; color: string }
  | { kind: "chroma-key"; color: string; tolerance: number }
  | { kind: "vignette"; amount: number }
  /** A colour mixed in with a blend mode, amount 0..1 (blend "soft-light" by default). */
  | { kind: "tint"; color: string; amount: Animatable<number>; blend?: "color" | "soft-light" | "overlay" | "multiply" | "screen" | "lighten" | "darken" }
  /** Hides an area of the picture, blurred or under a color (a face, a number plate). Placed like a
   *  mask, in shares of the picture; amount 0..1 is how strong the blur is. */
  | {
      kind: "cover";
      shape: "rect" | "circle";
      mode: "blur" | "color";
      color?: string;
      amount: Animatable<number>;
      x: Animatable<number>;
      y: Animatable<number>;
      width: Animatable<number>;
      height: Animatable<number>;
      rotation?: Animatable<number>;
    };

export type EffectKind = Effect["kind"];

export const CLIP_TYPES: readonly ClipType[] = ["video", "image", "audio", "text", "shape", "scene", "captions"];
export const TRACK_KINDS: readonly TrackKind[] = ["video", "audio", "text", "overlay"];
export const EASINGS: readonly EasingName[] = ["linear", "ease-in", "ease-out", "ease-in-out", "spring", "hold", "back-in", "back-out", "elastic", "bounce"];
export const MOTION_MOVE_KINDS: readonly MotionMoveKind[] = ["fade", "slide-up", "slide-down", "slide-left", "slide-right", "grow", "shrink", "spin", "drop", "pop", "blur", "flicker"];
export const MOTION_LOOP_KINDS: readonly MotionLoopKind[] = ["float", "pulse", "breathe", "sway", "shake", "spin", "blink", "jelly", "orbit"];
export const TEXT_UNITS: readonly TextUnit[] = ["letter", "word", "line"];
export const TEXT_ORDERS: readonly TextOrder[] = ["start", "end", "center", "random"];
/** The text animations that also go by parts. */
export const TEXT_PART_KINDS: readonly TextAnimationKind[] = ["fade", "slide-up", "slide-down", "slide-left", "slide-right", "scale", "blur"];
export const TRANSITION_KINDS: readonly TransitionKind[] = ["fade", "slide", "wipe", "flip", "clock-wipe", "iris", "zoom", "spin", "blur", "glitch", "dip-white", "dip-black", "flash", "light-leak", "whip", "bounce", "diagonal-wipe", "blinds", "bars", "checker", "circle", "heart", "star", "zoom-out", "zoom-spin", "rgb-split", "cube", "page-turn", "shader", "none"];
export const TEXT_ANIMATION_KINDS: readonly TextAnimationKind[] = [
  "fade",
  "slide-up",
  "slide-down",
  "slide-left",
  "slide-right",
  "scale",
  "blur",
  "typewriter",
  "words",
  "underline",
  "highlight",
  "count",
  "countdown",
  "spoiler",
];
export const EFFECT_KINDS: readonly EffectKind[] = [
  "blur",
  "brightness",
  "contrast",
  "saturate",
  "grayscale",
  "sepia",
  "invert",
  "hue-rotate",
  "drop-shadow",
  "chroma-key",
  "vignette",
  "tint",
  "cover",
];
export const MASK_SHAPES: readonly ClipMask["shape"][] = ["circle", "rect", "line"];

/** True when the value is keyframed rather than a fixed value. */
export function isKeyframed<T>(value: Animatable<T>): value is { keyframes: Keyframe<T>[] } {
  return typeof value === "object" && value !== null && Array.isArray((value as { keyframes?: unknown }).keyframes);
}

function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const sample = (a1: number, a2: number, t: number) => {
    const u = 1 - t;
    return 3 * u * u * t * a1 + 3 * u * t * t * a2 + t * t * t;
  };
  const slope = (a1: number, a2: number, t: number) => {
    const u = 1 - t;
    return 3 * u * u * a1 + 6 * u * t * (a2 - a1) + 3 * t * t * (1 - a2);
  };
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = sample(x1, x2, t) - x;
      if (Math.abs(err) < 1e-6) return sample(y1, y2, t);
      const d = slope(x1, x2, t);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    // Newton did not converge (flat slope): bisect.
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 30; i++) {
      const v = sample(x1, x2, t);
      if (Math.abs(v - x) < 1e-6) break;
      if (v < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return sample(y1, y2, t);
  };
}

const EASE_IN = cubicBezier(0.42, 0, 1, 1);
const EASE_OUT = cubicBezier(0, 0, 0.58, 1);
const EASE_IN_OUT = cubicBezier(0.42, 0, 0.58, 1);
const BACK_IN = cubicBezier(0.4, 0, 0.7, -0.5);
const BACK_OUT = cubicBezier(0.3, 1.5, 0.6, 1);

/** The user's own curves, each worked out once for as long as its document is around. */
const OWN_CURVES = new WeakMap<object, (t: number) => number>();

function ownCurve(easing: { bezier: readonly [number, number, number, number] }): (t: number) => number {
  let curve = OWN_CURVES.get(easing);
  if (!curve) {
    curve = cubicBezier(...easing.bezier);
    OWN_CURVES.set(easing, curve);
  }
  return curve;
}

// Underdamped spring (damping ratio 0.6, ~10% overshoot) stretched so it settles at t = 1,
// whatever the segment length. Remotion's spring() depends on fps; this one only on progress,
// so the same keyframes look the same at any frame rate.
const SPRING_ZETA = 0.6;
const SPRING_DECAY = 6.5;
const SPRING_OMEGA_D = (SPRING_DECAY / SPRING_ZETA) * Math.sqrt(1 - SPRING_ZETA * SPRING_ZETA);

function springProgress(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const envelope = Math.exp(-SPRING_DECAY * t);
  return 1 - envelope * (Math.cos(SPRING_OMEGA_D * t) + (SPRING_DECAY / SPRING_OMEGA_D) * Math.sin(SPRING_OMEGA_D * t));
}

/** Falls on 1, and jumps back from it lower each time: half as long and a quarter as high. */
function bounceProgress(t: number): number {
  let at = t * 2.75;
  if (at < 1) return at * at;
  at -= 1;
  for (let hop = 1; ; hop /= 2) {
    if (at <= hop || hop <= 0.25) {
      const x = Math.min(at, hop) - hop / 2;
      return 1 - (hop * hop) / 4 + x * x;
    }
    at -= hop;
  }
}

/** Maps linear progress 0..1 through an easing. The ones that overshoot leave 0..1 on their way. */
export function applyEasing(easing: Easing | undefined, t: number): number {
  const p = Math.min(1, Math.max(0, t));
  if (typeof easing === "object") return ownCurve(easing)(p);
  switch (easing) {
    case "ease-in":
      return EASE_IN(p);
    case "ease-out":
      return EASE_OUT(p);
    case "ease-in-out":
      return EASE_IN_OUT(p);
    case "spring":
      return springProgress(p);
    case "hold":
      return p < 1 ? 0 : 1;
    case "back-in":
      return BACK_IN(p);
    case "back-out":
      return BACK_OUT(p);
    case "elastic":
      return p <= 0 || p >= 1 ? p : 1 - Math.exp(-7 * p) * Math.cos(5 * Math.PI * p);
    case "bounce":
      return bounceProgress(p);
    default:
      return p;
  }
}

/**
 * Value of an Animatable at a frame relative to the clip start. Holds the first/last keyframe
 * outside their range. Numbers interpolate; other types hold the previous keyframe's value.
 */
export function resolveAnimatable<T>(value: Animatable<T>, frameInClip: number): T {
  if (!isKeyframed(value)) return value;
  let frames = value.keyframes;
  if (frames.length === 0) {
    throw new Error("resolveAnimatable: keyframes must not be empty");
  }
  // This runs for every animated value of every frame: they're only put in order when they aren't.
  for (let k = 1; k < frames.length; k++) {
    if (frames[k].frame >= frames[k - 1].frame) continue;
    frames = [...frames].sort((a, b) => a.frame - b.frame);
    break;
  }
  if (frameInClip <= frames[0].frame) return frames[0].value;
  const last = frames[frames.length - 1];
  if (frameInClip >= last.frame) return last.value;
  let i = 0;
  while (i < frames.length - 2 && frameInClip >= frames[i + 1].frame) i++;
  const a = frames[i];
  const b = frames[i + 1];
  if (typeof a.value !== "number" || typeof b.value !== "number") return a.value;
  const span = b.frame - a.frame;
  const p = span <= 0 ? 1 : applyEasing(a.easing, (frameInClip - a.frame) / span);
  return (a.value + (b.value - a.value) * p) as T;
}

export interface ResolvedTransform {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  anchor: "center" | "top-left";
}

/** Clip transform at a frame relative to the clip start; no transform = centered, natural size. */
export function resolveTransform(
  transform: Transform | undefined,
  frameInClip: number,
  composition: Pick<Composition, "width" | "height">,
): ResolvedTransform {
  if (!transform) {
    return { x: composition.width / 2, y: composition.height / 2, scale: 1, rotation: 0, anchor: "center" };
  }
  return {
    x: resolveAnimatable(transform.x, frameInClip),
    y: resolveAnimatable(transform.y, frameInClip),
    scale: resolveAnimatable(transform.scale, frameInClip),
    rotation: resolveAnimatable(transform.rotation, frameInClip),
    anchor: transform.anchor ?? "center",
  };
}

/** How a video, an image or a scene fits its frame when the clip doesn't say. */
export function clipFit(clip: Clip): "cover" | "contain" | "fill" {
  if (clip.type === "video") return clip.fit ?? "contain";
  if (clip.type === "image") return clip.fit ?? "cover";
  return "fill";
}

/** A clip's crop at a frame relative to its start; undefined when it has none. */
export function resolveCrop(crop: ClipCrop | undefined, frameInClip: number): { left: number; top: number; right: number; bottom: number } | undefined {
  if (!crop) return undefined;
  const side = (v: Animatable<number> | undefined) => (v === undefined ? 0 : resolveAnimatable(v, frameInClip));
  return { left: side(crop.left), top: side(crop.top), right: side(crop.right), bottom: side(crop.bottom) };
}

/** Where a picture is centered at a frame relative to its clip's start; only one that covers its box is. */
export function resolveFocus(clip: Clip, frameInClip: number): { x: number; y: number; zoom: number } | undefined {
  if ((clip.type !== "video" && clip.type !== "image") || !clip.focus || clipFit(clip) !== "cover") return undefined;
  const { x, y, zoom } = clip.focus;
  return { x: resolveAnimatable(x, frameInClip), y: resolveAnimatable(y, frameInClip), zoom: zoom === undefined ? 1 : resolveAnimatable(zoom, frameInClip) };
}

/** A clip's mask at a frame relative to its start, every number filled in. */
export function resolveMask(mask: ClipMask | undefined, frameInClip: number) {
  if (!mask) return undefined;
  const at = (v: Animatable<number> | undefined, fallback: number) => (v === undefined ? fallback : resolveAnimatable(v, frameInClip));
  const width = at(mask.width, 0.8);
  return {
    shape: mask.shape,
    x: at(mask.x, 0.5),
    y: at(mask.y, 0.5),
    width,
    height: at(mask.height, width),
    rotation: at(mask.rotation, 0),
    feather: at(mask.feather, 0),
    radius: mask.radius ?? 0,
    invert: mask.invert === true,
  };
}

/** A covered area at a frame relative to the clip start, every number filled in. */
export function resolveCover(cover: Extract<Effect, { kind: "cover" }>, frameInClip: number) {
  const at = (v: Animatable<number> | undefined, fallback: number) => (v === undefined ? fallback : resolveAnimatable(v, frameInClip));
  return {
    shape: cover.shape,
    mode: cover.mode,
    color: cover.color ?? "#000000",
    amount: at(cover.amount, 0.4),
    x: at(cover.x, 0.5),
    y: at(cover.y, 0.5),
    width: at(cover.width, 0.3),
    height: at(cover.height, 0.3),
    rotation: at(cover.rotation, 0),
  };
}

/** Default transform for a new clip: centered in the composition. */
export function defaultTransform(composition: Pick<Composition, "width" | "height">): Transform {
  return { x: composition.width / 2, y: composition.height / 2, scale: 1, rotation: 0, anchor: "center" };
}

/** First frame after the clip (exclusive end). */
export function clipEnd(clip: Pick<ClipBase, "from" | "durationInFrames">): number {
  return clip.from + clip.durationInFrames;
}

/** The second of its file a clip shows at one of its frames. */
export function sourceSecs(clip: VideoClip, frame: number, fps: number): number {
  const used = frame <= 0 ? 0 : clip.speedCurve ? speedCurveFrames(clip.speedCurve, frame) : frame * (clip.playbackRate ?? 1);
  return (clip.trimStart + used) / fps;
}

/** A stretch of a clip whose people have to be drawn apart, in the clip's own frames, `to` exclusive. */
export interface CutoutNeed {
  clip: VideoClip | ImageClip;
  from: number;
  to: number;
}

/** How many frames a clip stays on screen past its end, while the next one comes in over it. */
export function tailFrames(track: Pick<Track, "clips">, clip: Clip): number {
  const next = track.clips[track.clips.indexOf(clip) + 1];
  const t = next?.transitionIn;
  return next && t && t.kind !== "none" && next.from === clipEnd(clip) ? t.durationInFrames : 0;
}

/** The clips a text goes behind the people of: those of the nearest track under it that shows a video or
 *  a photo while the text is on. */
export function peopleUnder(composition: Pick<Composition, "tracks">, text: TextClip): CutoutNeed[] {
  const at = composition.tracks.findIndex((t) => t.clips.includes(text));
  for (let i = at - 1; i >= 0; i--) {
    const track = composition.tracks[i];
    if (track.hidden) continue;
    const found: CutoutNeed[] = [];
    for (const clip of track.clips) {
      if (clip.type !== "video" && clip.type !== "image") continue;
      const from = Math.max(0, text.from - clip.from);
      const to = Math.min(clip.durationInFrames + tailFrames(track, clip), clipEnd(text) - clip.from);
      if (to > from) found.push({ clip, from, to });
    }
    if (found.length) return found;
  }
  return [];
}

/** Every stretch of a composition that needs the people apart from what is behind them. */
export function cutoutNeeds(composition: Pick<Composition, "tracks">): CutoutNeed[] {
  const out: CutoutNeed[] = [];
  for (const track of composition.tracks) {
    if (track.hidden) continue;
    for (const clip of track.clips) {
      if ((clip.type === "video" || clip.type === "image") && clip.cutout) out.push({ clip, from: 0, to: clip.durationInFrames + tailFrames(track, clip) });
      if (clip.type === "text" && clip.behindPeople) out.push(...peopleUnder(composition, clip));
    }
  }
  return out;
}

/** Whether a clip moves with the music, and so needs its level. */
export const followsMusic = (clip: Clip): boolean => clip.motion?.loop?.sync === "music";

/** The clips a loop that goes with the music listens to: the one it names; else the music (added as such, or with
 *  its beats shown); else everything that is heard. The app works out the levels of these files
 *  (`followed` in src-tauri/src/video/level.rs counts them the same way). */
export function followedSounds(composition: Pick<Composition, "tracks">, sound?: string): { clip: VideoClip | AudioClip; track: Track }[] {
  const heard: { clip: VideoClip | AudioClip; track: Track }[] = [];
  for (const track of composition.tracks) {
    if (track.muted || track.hidden) continue;
    for (const clip of track.clips) if ((clip.type === "video" || clip.type === "audio") && clip.volume !== 0) heard.push({ clip, track });
  }
  const named = sound === undefined ? [] : heard.filter((h) => h.clip.id === sound);
  if (named.length) return named;
  const music = heard.filter(({ clip }) => clip.beats !== undefined || (clip.type === "audio" && clip.id.startsWith("music-")));
  return music.length ? music : heard;
}

/** Scene file name without extension, as imported from scenes/. */
export function sceneModuleName(file: string): string {
  return file.replace(/\.(tsx|ts|jsx|js)$/i, "");
}

/** Random id like "clip-k3j9x2ab". The alphabet keeps it valid as a Remotion composition id. */
export function newId(prefix: string): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(10);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return `${prefix}-${out}`;
}

export interface EmptyTimelineOptions {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  name?: string;
  compositionId?: string;
  background?: string;
}

/** A valid timeline with one composition and empty video, text and audio tracks. */
export function emptyTimeline(opts: EmptyTimelineOptions): Timeline {
  return {
    version: 1,
    compositions: [
      {
        id: opts.compositionId ?? "Main",
        name: opts.name ?? "Main",
        width: opts.width,
        height: opts.height,
        fps: opts.fps,
        durationInFrames: opts.durationInFrames,
        background: opts.background ?? "#000000",
        tracks: [
          { id: newId("track"), name: "Video 1", kind: "video", clips: [] },
          { id: newId("track"), name: "Text 1", kind: "text", clips: [] },
          { id: newId("track"), name: "Audio 1", kind: "audio", clips: [] },
        ],
        markers: [],
        comments: [],
      },
    ],
    assets: [],
  };
}

export type ValidationResult = { ok: true; timeline: Timeline } | { ok: false; errors: string[] };

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function show(v: unknown): string {
  if (v === undefined) return "nothing";
  try {
    const s = JSON.stringify(v);
    return s.length > 60 ? `${s.slice(0, 57)}...` : s;
  } catch {
    return String(v);
  }
}

/** A pan is one number: each value is a whole panned file the app makes, so keyframes can't work. */
function checkPan(c: Checker, pan: unknown, path: string) {
  if (pan === undefined) return;
  if (typeof pan !== "number") {
    c.fail(path, `pan takes one number from -1 (left) to 1 (right); it can't be animated (each value is a whole file the app makes)`);
    return;
  }
  c.number(pan, path, { min: -1, max: 1 });
}

function checkSound(c: Checker, sound: unknown, path: string) {
  if (sound === undefined || !c.object(sound, path)) return;
  c.number(sound.clean, `${path}.clean`, { optional: true, min: 0, max: 1 });
  c.number(sound.gainDb, `${path}.gainDb`, { optional: true, min: -30, max: 20 });
}

function checkBeats(c: Checker, beats: unknown, path: string) {
  if (beats === undefined || !c.object(beats, path)) return;
  if (beats.tempo !== undefined && beats.tempo !== 0.5 && beats.tempo !== 2) c.fail(`${path}.tempo`, `must be 0.5 or 2 (leave it out for the song's own), got ${show(beats.tempo)}`);
  c.number(beats.strong, `${path}.strong`, { optional: true, int: true, min: 0, max: 6 });
}

/** Collects errors with a JSON path, e.g. `compositions[0].tracks[1].clips[2].from`. */
class Checker {
  errors: string[] = [];

  fail(path: string, msg: string) {
    this.errors.push(`${path}: ${msg}`);
  }

  object(v: unknown, path: string): v is Obj {
    if (isObj(v)) return true;
    this.fail(path, `expected an object, got ${show(v)}`);
    return false;
  }

  array(v: unknown, path: string): v is unknown[] {
    if (Array.isArray(v)) return true;
    this.fail(path, `expected an array, got ${show(v)}`);
    return false;
  }

  string(v: unknown, path: string, opts: { optional?: boolean; nonEmpty?: boolean } = {}): boolean {
    if (v === undefined && opts.optional) return true;
    if (typeof v !== "string") {
      this.fail(path, `expected a string, got ${show(v)}`);
      return false;
    }
    if (opts.nonEmpty !== false && v.trim() === "") {
      this.fail(path, "must not be empty");
      return false;
    }
    return true;
  }

  bool(v: unknown, path: string) {
    if (v !== undefined && typeof v !== "boolean") this.fail(path, `expected true or false, got ${show(v)}`);
  }

  number(
    v: unknown,
    path: string,
    opts: { optional?: boolean; int?: boolean; min?: number; max?: number; exclusiveMin?: boolean } = {},
  ): boolean {
    if (v === undefined && opts.optional) return true;
    if (typeof v !== "number" || !Number.isFinite(v)) {
      this.fail(path, `expected a ${opts.int ? "whole number" : "number"}, got ${show(v)}`);
      return false;
    }
    if (opts.int && !Number.isInteger(v)) {
      this.fail(path, `expected a whole number of frames/pixels, got ${v}`);
      return false;
    }
    if (opts.min !== undefined && (opts.exclusiveMin ? v <= opts.min : v < opts.min)) {
      this.fail(path, `must be ${opts.exclusiveMin ? ">" : ">="} ${opts.min}, got ${v}`);
      return false;
    }
    if (opts.max !== undefined && v > opts.max) {
      this.fail(path, `must be <= ${opts.max}, got ${v}`);
      return false;
    }
    return true;
  }

  oneOf<T extends string>(v: unknown, allowed: readonly T[], path: string, optional = false): v is T {
    if (v === undefined && optional) return false;
    if (typeof v === "string" && (allowed as readonly string[]).includes(v)) return true;
    this.fail(path, `expected one of ${allowed.map((a) => `"${a}"`).join(", ")}, got ${show(v)}`);
    return false;
  }

  easing(v: unknown, path: string) {
    if (v === undefined) return;
    if (!isObj(v)) {
      this.oneOf(v, EASINGS, path);
      return;
    }
    const b = v.bezier;
    if (!Array.isArray(b) || b.length !== 4 || !b.every((n) => typeof n === "number" && Number.isFinite(n))) {
      this.fail(path, `a curve of its own is { bezier: [x1, y1, x2, y2] }, got ${show(v)}`);
      return;
    }
    for (const i of [0, 2]) this.number(b[i], `${path}.bezier[${i}]`, { min: 0, max: 1 });
    for (const i of [1, 3]) this.number(b[i], `${path}.bezier[${i}]`, { min: -5, max: 5 });
  }

  animatable(v: unknown, path: string, opts: { optional?: boolean; min?: number; max?: number } = {}) {
    if (v === undefined && opts.optional) return;
    if (isObj(v) && "keyframes" in v) {
      const kfs = v.keyframes;
      if (!this.array(kfs, `${path}.keyframes`)) return;
      if (kfs.length === 0) {
        this.fail(`${path}.keyframes`, "needs at least one keyframe (or use a plain number)");
        return;
      }
      let prev = -1;
      kfs.forEach((kf, i) => {
        const p = `${path}.keyframes[${i}]`;
        if (!this.object(kf, p)) return;
        if (this.number(kf.frame, `${p}.frame`, { int: true, min: 0 })) {
          const f = kf.frame as number;
          if (f <= prev) this.fail(`${p}.frame`, `keyframes must be in increasing frame order without duplicates (${f} after ${prev})`);
          prev = f;
        }
        this.number(kf.value, `${p}.value`, { min: opts.min, max: opts.max });
        this.easing(kf.easing, `${p}.easing`);
      });
      return;
    }
    if (typeof v === "number") {
      this.number(v, path, { min: opts.min, max: opts.max });
      return;
    }
    this.fail(path, `expected a number or { keyframes: [...] }, got ${show(v)}`);
  }
}

const COMPOSITION_ID_RE = /^[A-Za-z0-9-]+$/;
const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function checkTextStyle(c: Checker, s: unknown, path: string) {
  if (!c.object(s, path)) return;
  c.string(s.fontFamily, `${path}.fontFamily`);
  c.number(s.fontSize, `${path}.fontSize`, { min: 0, exclusiveMin: true });
  c.number(s.fontWeight, `${path}.fontWeight`, { min: 1, max: 1000 });
  c.string(s.color, `${path}.color`);
  c.oneOf(s.align, ["left", "center", "right"] as const, `${path}.align`);
  c.number(s.lineHeight, `${path}.lineHeight`, { optional: true, min: 0, exclusiveMin: true });
  c.number(s.letterSpacing, `${path}.letterSpacing`, { optional: true });
  c.string(s.background, `${path}.background`, { optional: true });
  c.number(s.padding, `${path}.padding`, { optional: true, min: 0 });
  c.number(s.radius, `${path}.radius`, { optional: true, min: 0 });
  c.string(s.shadow, `${path}.shadow`, { optional: true });
  c.string(s.stroke, `${path}.stroke`, { optional: true });
  c.number(s.strokeWidth, `${path}.strokeWidth`, { optional: true, min: 0 });
  c.number(s.maxWidth, `${path}.maxWidth`, { optional: true, min: 0, exclusiveMin: true });
  c.string(s.gradient, `${path}.gradient`, { optional: true });
  if (s.box !== undefined) c.oneOf(s.box, ["ribbon", "bubble"] as const, `${path}.box`);
}

function checkCaptions(c: Checker, captions: unknown, path: string) {
  if (!c.array(captions, path)) return;
  captions.forEach((cap, i) => {
    const p = `${path}[${i}]`;
    if (!c.object(cap, p)) return;
    c.string(cap.text, `${p}.text`, { nonEmpty: false });
    const okS = c.number(cap.startMs, `${p}.startMs`, { min: 0 });
    const okE = c.number(cap.endMs, `${p}.endMs`, { min: 0 });
    if (okS && okE && (cap.endMs as number) < (cap.startMs as number)) {
      c.fail(p, `endMs (${String(cap.endMs)}) is before startMs (${String(cap.startMs)})`);
    }
    c.number(cap.timestampMs, `${p}.timestampMs`, { optional: true, min: 0 });
    c.number(cap.confidence, `${p}.confidence`, { optional: true, min: 0, max: 1 });
    c.bool(cap.phraseEnd, `${p}.phraseEnd`);
    c.bool(cap.pageEnd, `${p}.pageEnd`);
  });
}

function checkCaptionActive(c: Checker, a: unknown, path: string) {
  if (a === undefined) return;
  if (!c.object(a, path)) return;
  c.string(a.color, `${path}.color`, { optional: true });
  c.string(a.background, `${path}.background`, { optional: true });
  c.number(a.scale, `${path}.scale`, { optional: true, min: 0.5, max: 2 });
  c.number(a.radius, `${path}.radius`, { optional: true, min: 0, max: 2 });
  c.number(a.padding, `${path}.padding`, { optional: true, min: 0, max: 2 });
  c.string(a.glow, `${path}.glow`, { optional: true });
  c.number(a.skew, `${path}.skew`, { optional: true, min: -30, max: 30 });
}

function checkTextAnimation(c: Checker, a: unknown, path: string, clipDuration: number) {
  if (a === undefined) return;
  if (!c.object(a, path)) return;
  c.oneOf(a.kind, TEXT_ANIMATION_KINDS, `${path}.kind`);
  if (c.number(a.durationInFrames, `${path}.durationInFrames`, { int: true, min: 1 }) && Number.isInteger(clipDuration)) {
    if ((a.durationInFrames as number) > clipDuration) {
      c.fail(`${path}.durationInFrames`, `${a.durationInFrames} is longer than the clip (${clipDuration} frames)`);
    }
  }
  const own = ["unit", "order", "stagger", "easing", "strength", "from"].filter((k) => a[k] !== undefined);
  if (own.length && !(TEXT_PART_KINDS as readonly unknown[]).includes(a.kind)) {
    c.fail(`${path}.${own[0]}`, `"${String(a.kind)}" has a look of its own; by parts, or with another easing or starting state, go ${TEXT_PART_KINDS.map((k) => `"${k}"`).join(", ")}`);
    return;
  }
  c.oneOf(a.unit, TEXT_UNITS, `${path}.unit`, true);
  c.oneOf(a.order, TEXT_ORDERS, `${path}.order`, true);
  c.number(a.stagger, `${path}.stagger`, { optional: true, min: 0, max: 0.95 });
  c.easing(a.easing, `${path}.easing`);
  c.number(a.strength, `${path}.strength`, { optional: true, min: 0, max: 1 });
  if (a.from !== undefined && c.object(a.from, `${path}.from`)) {
    const s = a.from;
    for (const k of ["x", "y"]) c.number(s[k], `${path}.from.${k}`, { optional: true, min: -50, max: 50 });
    c.number(s.scale, `${path}.from.scale`, { optional: true, min: 0, max: 20 });
    c.number(s.rotation, `${path}.from.rotation`, { optional: true, min: -3600, max: 3600 });
    c.number(s.blur, `${path}.from.blur`, { optional: true, min: 0, max: 3 });
    c.number(s.opacity, `${path}.from.opacity`, { optional: true, min: 0, max: 1 });
    c.number(s.spacing, `${path}.from.spacing`, { optional: true, min: -1, max: 10 });
  }
}

function checkMotion(c: Checker, clip: Obj, path: string) {
  if (clip.type === "audio") {
    for (const field of ["motion", "motionBlur"]) if (clip[field] !== undefined) c.fail(`${path}.${field}`, "an audio clip isn't seen, so it has no movement");
    return;
  }
  c.number(clip.motionBlur, `${path}.motionBlur`, { optional: true, min: 0, max: 1 });
  if (clip.motion === undefined || !c.object(clip.motion, `${path}.motion`)) return;
  const { in: enter, loop, out } = clip.motion;
  for (const [side, move] of [["in", enter], ["out", out]] as const) {
    const p = `${path}.motion.${side}`;
    if (move === undefined || !c.object(move, p)) continue;
    c.oneOf(move.kind, MOTION_MOVE_KINDS, `${p}.kind`);
    c.number(move.strength, `${p}.strength`, { optional: true, min: 0, max: 1 });
    c.number(move.durationInFrames, `${p}.durationInFrames`, { int: true, min: 1 });
    c.easing(move.easing, `${p}.easing`);
  }
  if (loop === undefined || !c.object(loop, `${path}.motion.loop`)) return;
  const p = `${path}.motion.loop`;
  c.oneOf(loop.kind, MOTION_LOOP_KINDS, `${p}.kind`);
  c.number(loop.strength, `${p}.strength`, { optional: true, min: 0, max: 1 });
  c.number(loop.speed, `${p}.speed`, { optional: true, min: 0.1, max: 5 });
  c.oneOf(loop.sync, ["clock", "music"] as const, `${p}.sync`, true);
  c.string(loop.sound, `${p}.sound`, { optional: true });
  c.number(loop.offset, `${p}.offset`, { optional: true });
  c.number(loop.seed, `${p}.seed`, { optional: true, int: true, min: 0 });
}

function checkEffect(c: Checker, e: unknown, path: string) {
  if (!c.object(e, path)) return;
  if (!c.oneOf(e.kind, EFFECT_KINDS, `${path}.kind`)) return;
  switch (e.kind) {
    case "blur":
      c.animatable(e.amount, `${path}.amount`, { min: 0 });
      break;
    case "brightness":
    case "contrast":
    case "saturate":
      c.animatable(e.amount, `${path}.amount`, { min: 0 });
      break;
    case "grayscale":
    case "sepia":
    case "invert":
      c.animatable(e.amount, `${path}.amount`, { min: 0, max: 1 });
      break;
    case "hue-rotate":
      c.animatable(e.degrees, `${path}.degrees`);
      break;
    case "drop-shadow":
      c.number(e.x, `${path}.x`);
      c.number(e.y, `${path}.y`);
      c.number(e.blur, `${path}.blur`, { min: 0 });
      c.string(e.color, `${path}.color`);
      break;
    case "chroma-key":
      c.string(e.color, `${path}.color`);
      c.number(e.tolerance, `${path}.tolerance`, { min: 0, max: 1 });
      break;
    case "vignette":
      c.number(e.amount, `${path}.amount`, { min: 0, max: 1 });
      break;
    case "tint":
      c.string(e.color, `${path}.color`);
      c.animatable(e.amount, `${path}.amount`, { min: 0, max: 1 });
      if (e.blend !== undefined) c.oneOf(e.blend, ["color", "soft-light", "overlay", "multiply", "screen", "lighten", "darken"] as const, `${path}.blend`);
      break;
    case "cover":
      c.oneOf(e.shape, ["rect", "circle"] as const, `${path}.shape`);
      c.oneOf(e.mode, ["blur", "color"] as const, `${path}.mode`);
      c.string(e.color, `${path}.color`, { optional: true });
      c.animatable(e.amount, `${path}.amount`, { min: 0, max: 1 });
      c.animatable(e.x, `${path}.x`);
      c.animatable(e.y, `${path}.y`);
      c.animatable(e.width, `${path}.width`, { min: 0 });
      c.animatable(e.height, `${path}.height`, { min: 0 });
      c.animatable(e.rotation, `${path}.rotation`, { optional: true });
      break;
  }
}

function checkCutout(c: Checker, cutout: unknown, path: string) {
  if (cutout === undefined || !c.object(cutout, path)) return;
  c.oneOf(cutout.behind, ["none", "blur", "color"] as const, `${path}.behind`);
  c.animatable(cutout.blur, `${path}.blur`, { optional: true, min: 0, max: 1 });
  c.string(cutout.color, `${path}.color`, { optional: true });
}

function checkFocus(c: Checker, clip: Obj, path: string) {
  if (clip.focus === undefined) return;
  if (clip.type !== "video" && clip.type !== "image") return c.fail(`${path}.focus`, `only video and image clips have a picture to center, this one is "${String(clip.type)}"`);
  if (!c.object(clip.focus, `${path}.focus`)) return;
  c.animatable(clip.focus.x, `${path}.focus.x`);
  c.animatable(clip.focus.y, `${path}.focus.y`);
  c.animatable(clip.focus.zoom, `${path}.focus.zoom`, { optional: true, min: 0 });
}

function checkCropAndMask(c: Checker, clip: Obj, path: string) {
  const picture = clip.type === "video" || clip.type === "image" || clip.type === "scene";
  for (const field of ["crop", "mask"] as const) {
    if (clip[field] !== undefined && !picture) c.fail(`${path}.${field}`, `only video, image and scene clips have a ${field}, this one is "${String(clip.type)}"`);
  }
  if (clip.crop !== undefined && c.object(clip.crop, `${path}.crop`)) {
    const crop = clip.crop;
    for (const side of ["left", "top", "right", "bottom"]) c.animatable(crop[side], `${path}.crop.${side}`, { optional: true, min: 0, max: 1 });
    for (const [a, b] of [["left", "right"], ["top", "bottom"]]) {
      const sum = (typeof crop[a] === "number" ? crop[a] : 0) + (typeof crop[b] === "number" ? crop[b] : 0);
      if (sum >= 1) c.fail(`${path}.crop`, `${a} + ${b} cut the whole picture off (${Math.round(sum * 100) / 100}); together they must be under 1`);
    }
  }
  if (clip.mask !== undefined && c.object(clip.mask, `${path}.mask`)) {
    const m = clip.mask;
    const p = `${path}.mask`;
    c.oneOf(m.shape, MASK_SHAPES, `${p}.shape`);
    c.animatable(m.x, `${p}.x`);
    c.animatable(m.y, `${p}.y`);
    c.animatable(m.width, `${p}.width`, { optional: true, min: 0 });
    c.animatable(m.height, `${p}.height`, { optional: true, min: 0 });
    c.animatable(m.rotation, `${p}.rotation`, { optional: true });
    c.animatable(m.feather, `${p}.feather`, { optional: true, min: 0, max: 1 });
    c.number(m.radius, `${p}.radius`, { optional: true, min: 0, max: 1 });
    c.bool(m.invert, `${p}.invert`);
    if (m.border !== undefined && c.object(m.border, `${p}.border`)) {
      c.number(m.border.width, `${p}.border.width`, { min: 0, max: 0.5 });
      c.string(m.border.color, `${p}.border.color`);
    }
  }
  if (!picture && Array.isArray(clip.effects) && clip.effects.some((e) => isObj(e) && e.kind === "cover")) {
    c.fail(`${path}.effects`, `"cover" hides an area of a picture: only video, image and scene clips take it, this one is "${String(clip.type)}"`);
  }
}

function checkClip(
  c: Checker,
  clip: Obj,
  path: string,
  track: Obj,
  assets: Map<string, Obj>,
  compFps: number,
) {
  c.string(clip.id, `${path}.id`);
  if (!c.oneOf(clip.type, CLIP_TYPES, `${path}.type`)) return;
  c.number(clip.from, `${path}.from`, { int: true, min: 0 });
  const durOk = c.number(clip.durationInFrames, `${path}.durationInFrames`, { int: true, min: 1 });
  const duration = durOk ? (clip.durationInFrames as number) : NaN;
  c.string(clip.name, `${path}.name`, { optional: true, nonEmpty: false });
  if (clip.transform !== undefined && c.object(clip.transform, `${path}.transform`)) {
    const t = clip.transform;
    c.animatable(t.x, `${path}.transform.x`);
    c.animatable(t.y, `${path}.transform.y`);
    c.animatable(t.scale, `${path}.transform.scale`, { min: 0 });
    c.animatable(t.rotation, `${path}.transform.rotation`);
    if (t.anchor !== undefined) c.oneOf(t.anchor, ["center", "top-left"] as const, `${path}.transform.anchor`);
  }
  c.animatable(clip.opacity, `${path}.opacity`, { optional: true, min: 0, max: 1 });
  if (clip.transitionIn !== undefined && c.object(clip.transitionIn, `${path}.transitionIn`)) {
    const tr = clip.transitionIn;
    c.oneOf(tr.kind, TRANSITION_KINDS, `${path}.transitionIn.kind`);
    if (c.number(tr.durationInFrames, `${path}.transitionIn.durationInFrames`, { int: true, min: 0 }) && durOk) {
      if ((tr.durationInFrames as number) > duration) {
        c.fail(`${path}.transitionIn.durationInFrames`, `${tr.durationInFrames} is longer than the clip (${duration} frames)`);
      }
    }
    if (tr.direction !== undefined) {
      c.oneOf(tr.direction, ["from-left", "from-right", "from-top", "from-bottom"] as const, `${path}.transitionIn.direction`);
    }
    if (tr.kind === "shader" || tr.program !== undefined) {
      if (c.string(tr.program, `${path}.transitionIn.program`, { nonEmpty: true }) && !TRANSITION_PROGRAM_ID.test(tr.program as string)) {
        c.fail(`${path}.transitionIn.program`, `"${tr.program}" isn't a transition id (lowercase letters, digits and dashes)`);
      }
    }
  }
  if (clip.effects !== undefined && c.array(clip.effects, `${path}.effects`)) {
    clip.effects.forEach((e, i) => checkEffect(c, e, `${path}.effects[${i}]`));
  }
  checkCropAndMask(c, clip, path);
  checkFocus(c, clip, path);
  checkMotion(c, clip, path);
  if (clip.cutout !== undefined && clip.type !== "video" && clip.type !== "image") c.fail(`${path}.cutout`, `only video and image clips have people to cut out, this one is "${String(clip.type)}"`);
  else checkCutout(c, clip.cutout, `${path}.cutout`);
  if (clip.behindPeople !== undefined && clip.type !== "text") c.fail(`${path}.behindPeople`, `only a text clip goes behind the people of the video under it, this one is "${String(clip.type)}"`);
  else c.bool(clip.behindPeople, `${path}.behindPeople`);

  const kind = track.kind;
  if (clip.type === "audio" && kind !== "audio") {
    c.fail(`${path}.type`, `audio clips go on an audio track, this track is "${String(kind)}"`);
  }
  if (clip.type !== "audio" && kind === "audio") {
    c.fail(`${path}.type`, `audio tracks only hold audio clips, got a "${String(clip.type)}" clip`);
  }

  const checkAsset = (expected: "video" | "image" | "audio"): Obj | undefined => {
    if (!c.string(clip.assetId, `${path}.assetId`)) return undefined;
    const asset = assets.get(clip.assetId as string);
    if (!asset) {
      c.fail(`${path}.assetId`, `no asset with id "${String(clip.assetId)}" in timeline.assets`);
      return undefined;
    }
    // Video assets are fine on audio clips (their soundtrack).
    const ok = asset.kind === expected || (expected === "audio" && asset.kind === "video");
    if (!ok) c.fail(`${path}.assetId`, `asset "${String(clip.assetId)}" is a ${String(asset.kind)}, expected ${expected}`);
    return asset;
  };

  const checkTrim = (asset: Obj | undefined, rate: number, consumed?: number) => {
    if (!c.number(clip.trimStart, `${path}.trimStart`, { int: true, min: 0 })) return;
    if (!asset || !durOk || typeof asset.durationInFrames !== "number") return;
    const assetFps = typeof asset.fps === "number" && asset.fps > 0 ? asset.fps : compFps;
    const used = consumed ?? duration * rate;
    // With a curve, say the average speed it comes to, since there is no single rate.
    const shownRate = consumed === undefined ? rate : Math.round((consumed / Math.max(1, duration)) * 100) / 100;
    const needed = (((clip.trimStart as number) + used) * assetFps) / compFps;
    const available = asset.durationInFrames as number;
    if (needed > available + 1) {
      c.fail(
        `${path}.durationInFrames`,
        `clip needs ${Math.ceil(needed)} frames of "${String(asset.name ?? asset.id)}" (trimStart ${String(clip.trimStart)} + ${duration} frames at ${shownRate}x) but the asset has ${available}`,
      );
    }
  };

  switch (clip.type) {
    case "video": {
      const asset = checkAsset("video");
      const rateOk = c.number(clip.playbackRate, `${path}.playbackRate`, { optional: true, min: 0.25, max: 4 });
      const rate = rateOk && typeof clip.playbackRate === "number" ? clip.playbackRate : 1;
      let consumed: number | undefined;
      if (clip.speedCurve !== undefined && c.object(clip.speedCurve, `${path}.speedCurve`)) {
        const curve = clip.speedCurve as unknown as SpeedCurve;
        if (c.array(curve.points, `${path}.speedCurve.points`) && curve.points.length >= 2) {
          let pointsOk = true;
          curve.points.forEach((p, i) => {
            if (!c.object(p, `${path}.speedCurve.points[${i}]`)) {
              pointsOk = false;
              return;
            }
            if (!c.number(p.frame, `${path}.speedCurve.points[${i}].frame`, { int: true, min: 0, max: Math.max(0, duration - 1) })) pointsOk = false;
            if (!c.number(p.speed, `${path}.speedCurve.points[${i}].speed`, { min: 0.25, max: 4 })) pointsOk = false;
          });
          if (pointsOk) consumed = speedCurveFrames(curve, duration);
        } else {
          c.fail(`${path}.speedCurve.points`, "a speed curve needs at least two points");
        }
      }
      checkTrim(asset, rate, consumed);
      c.animatable(clip.volume, `${path}.volume`, { optional: true, min: 0, max: 2 });
      checkPan(c, clip.pan, `${path}.pan`);
      checkSound(c, clip.sound, `${path}.sound`);
      checkBeats(c, clip.beats, `${path}.beats`);
      if (clip.fit !== undefined) c.oneOf(clip.fit, ["cover", "contain", "fill"] as const, `${path}.fit`);
      break;
    }
    case "image": {
      checkAsset("image");
      if (clip.fit !== undefined) c.oneOf(clip.fit, ["cover", "contain", "fill"] as const, `${path}.fit`);
      if (clip.kenBurns !== undefined && c.object(clip.kenBurns, `${path}.kenBurns`)) {
        const kb = clip.kenBurns;
        c.number(kb.fromScale, `${path}.kenBurns.fromScale`, { min: 0, exclusiveMin: true });
        c.number(kb.toScale, `${path}.kenBurns.toScale`, { min: 0, exclusiveMin: true });
        for (const k of ["fromX", "toX", "fromY", "toY"]) c.number(kb[k], `${path}.kenBurns.${k}`);
      }
      break;
    }
    case "audio": {
      const asset = checkAsset("audio");
      checkTrim(asset, 1);
      c.animatable(clip.volume, `${path}.volume`, { optional: true, min: 0, max: 2 });
      checkPan(c, clip.pan, `${path}.pan`);
      checkSound(c, clip.sound, `${path}.sound`);
      checkBeats(c, clip.beats, `${path}.beats`);
      c.number(clip.fadeIn, `${path}.fadeIn`, { optional: true, int: true, min: 0 });
      c.number(clip.fadeOut, `${path}.fadeOut`, { optional: true, int: true, min: 0 });
      const fades = (typeof clip.fadeIn === "number" ? clip.fadeIn : 0) + (typeof clip.fadeOut === "number" ? clip.fadeOut : 0);
      if (durOk && fades > duration) c.fail(`${path}`, `fadeIn + fadeOut (${fades}) are longer than the clip (${duration} frames)`);
      break;
    }
    case "text": {
      c.string(clip.text, `${path}.text`, { nonEmpty: false });
      checkTextStyle(c, clip.style, `${path}.style`);
      if (clip.animation !== undefined && c.object(clip.animation, `${path}.animation`)) {
        checkTextAnimation(c, clip.animation.in, `${path}.animation.in`, duration);
        checkTextAnimation(c, clip.animation.out, `${path}.animation.out`, duration);
      }
      break;
    }
    case "shape": {
      c.oneOf(clip.shape, ["rect", "circle", "line"] as const, `${path}.shape`);
      c.string(clip.fill, `${path}.fill`);
      c.string(clip.stroke, `${path}.stroke`, { optional: true });
      c.number(clip.strokeWidth, `${path}.strokeWidth`, { optional: true, min: 0 });
      c.number(clip.radius, `${path}.radius`, { optional: true, min: 0 });
      c.number(clip.width, `${path}.width`, { min: 0, exclusiveMin: true });
      c.number(clip.height, `${path}.height`, { min: 0 });
      break;
    }
    case "scene": {
      if (c.string(clip.file, `${path}.file`)) {
        const f = clip.file as string;
        if (f.includes("..") || /^[\\/]/.test(f) || /^[A-Za-z]:/.test(f) || f.includes("\\")) {
          c.fail(`${path}.file`, `must be a file name inside scenes/ (like "TitleCard.tsx"), got ${show(f)}`);
        }
      }
      if (c.string(clip.exportName, `${path}.exportName`) && !IDENTIFIER_RE.test(clip.exportName as string)) {
        c.fail(`${path}.exportName`, `must be a JavaScript export name, got ${show(clip.exportName)}`);
      }
      if (clip.props !== undefined && !isObj(clip.props)) c.fail(`${path}.props`, `expected an object, got ${show(clip.props)}`);
      break;
    }
    case "captions": {
      checkCaptions(c, clip.captions, `${path}.captions`);
      c.string(clip.language, `${path}.language`, { optional: true });
      if (clip.second !== undefined && c.object(clip.second, `${path}.second`)) {
        const second = clip.second;
        c.string(second.language, `${path}.second.language`);
        checkCaptions(c, second.captions, `${path}.second.captions`);
        c.number(second.size, `${path}.second.size`, { optional: true, min: 0.3, max: 2 });
        c.oneOf(second.position, ["below", "above"] as const, `${path}.second.position`, true);
        c.bool(second.hidden, `${path}.second.hidden`);
      }
      checkTextStyle(c, clip.style, `${path}.style`);
      c.oneOf(clip.mode, ["line", "word-highlight", "karaoke"] as const, `${path}.mode`);
      c.string(clip.highlightColor, `${path}.highlightColor`, { optional: true });
      c.number(clip.maxWords, `${path}.maxWords`, { optional: true, min: 1, max: 20, int: true });
      c.oneOf(clip.animation, ["none", "pop", "bounce", "fade", "typewriter"] as const, `${path}.animation`, true);
      c.bool(clip.uppercase, `${path}.uppercase`);
      checkCaptionActive(c, clip.active, `${path}.active`);
      c.number(clip.dim, `${path}.dim`, { optional: true, min: 0, max: 1 });
      c.bool(clip.reveal, `${path}.reveal`);
      c.number(clip.tilt, `${path}.tilt`, { optional: true, min: -45, max: 45 });
      break;
    }
  }
}

/**
 * Checks a parsed timeline.json. Errors carry the JSON path and say what was expected, e.g.
 * `compositions[0].tracks[1].clips[2] (id "clip-a1"): overlaps clip "clip-b2" (frames 30-90)`.
 */
export function validateTimeline(json: unknown): ValidationResult {
  const c = new Checker();
  if (!c.object(json, "timeline")) return { ok: false, errors: c.errors };
  if (json.version !== TIMELINE_VERSION) c.fail("version", `expected ${TIMELINE_VERSION}, got ${show(json.version)}`);

  const assets = new Map<string, Obj>();
  if (c.array(json.assets, "assets")) {
    json.assets.forEach((a, i) => {
      const p = `assets[${i}]`;
      if (!c.object(a, p)) return;
      if (c.string(a.id, `${p}.id`)) {
        if (assets.has(a.id as string)) c.fail(`${p}.id`, `duplicate asset id "${String(a.id)}"`);
        else assets.set(a.id as string, a);
      }
      c.oneOf(a.kind, ["video", "image", "audio", "font"] as const, `${p}.kind`);
      if (c.string(a.src, `${p}.src`)) {
        const src = a.src as string;
        if (!/^https?:\/\//.test(src) && (src.includes("..") || /^[\\/]/.test(src) || /^[A-Za-z]:/.test(src))) {
          c.fail(`${p}.src`, `must be a path relative to public/ (like "media/intro.mp4") or an http(s) URL, got ${show(src)}`);
        }
      }
      c.string(a.name, `${p}.name`);
      c.number(a.durationInFrames, `${p}.durationInFrames`, { optional: true, min: 0 });
      c.number(a.fps, `${p}.fps`, { optional: true, min: 0, exclusiveMin: true });
      c.number(a.width, `${p}.width`, { optional: true, min: 0 });
      c.number(a.height, `${p}.height`, { optional: true, min: 0 });
    });
  }

  const compIds = new Set<string>();
  const clipIds = new Map<string, string>();
  if (c.array(json.compositions, "compositions")) {
    if (json.compositions.length === 0) c.fail("compositions", "needs at least one composition");
    json.compositions.forEach((comp, ci) => {
      const cp = `compositions[${ci}]`;
      if (!c.object(comp, cp)) return;
      if (c.string(comp.id, `${cp}.id`)) {
        const id = comp.id as string;
        if (!COMPOSITION_ID_RE.test(id)) c.fail(`${cp}.id`, `may only contain letters, digits and "-", got ${show(id)}`);
        if (compIds.has(id)) c.fail(`${cp}.id`, `duplicate composition id "${id}"`);
        compIds.add(id);
      }
      c.string(comp.name, `${cp}.name`);
      c.number(comp.width, `${cp}.width`, { int: true, min: 1 });
      c.number(comp.height, `${cp}.height`, { int: true, min: 1 });
      const fpsOk = c.number(comp.fps, `${cp}.fps`, { min: 1, max: 240 });
      const compFps = fpsOk ? (comp.fps as number) : 30;
      c.number(comp.durationInFrames, `${cp}.durationInFrames`, { int: true, min: 1 });
      c.string(comp.background, `${cp}.background`);
      c.number(comp.motionBlur, `${cp}.motionBlur`, { optional: true, min: 0, max: 1 });

      if (c.array(comp.markers, `${cp}.markers`)) {
        comp.markers.forEach((m, mi) => {
          const mp = `${cp}.markers[${mi}]`;
          if (!c.object(m, mp)) return;
          c.string(m.id, `${mp}.id`);
          c.number(m.frame, `${mp}.frame`, { int: true, min: 0 });
          c.string(m.label, `${mp}.label`, { nonEmpty: false });
          c.string(m.color, `${mp}.color`, { optional: true });
        });
      }

      // Optional: files written before comments existed don't have it.
      if (comp.comments !== undefined && c.array(comp.comments, `${cp}.comments`)) {
        comp.comments.forEach((cm, ci) => {
          const kp = `${cp}.comments[${ci}]`;
          if (!c.object(cm, kp)) return;
          c.string(cm.id, `${kp}.id`);
          c.number(cm.number, `${kp}.number`, { int: true, min: 1 });
          c.number(cm.frame, `${kp}.frame`, { int: true, min: 0 });
          c.string(cm.note, `${kp}.note`, { nonEmpty: true });
          c.oneOf(cm.author, ["user", "agent"] as const, `${kp}.author`);
          c.number(cm.createdAt, `${kp}.createdAt`, { min: 0 });
          if (cm.resolution !== undefined && c.object(cm.resolution, `${kp}.resolution`)) {
            c.oneOf(cm.resolution.by, ["user", "agent"] as const, `${kp}.resolution.by`);
            c.number(cm.resolution.at, `${kp}.resolution.at`, { min: 0 });
            c.string(cm.resolution.what, `${kp}.resolution.what`, { optional: true, nonEmpty: false });
          }
        });
      }

      const trackIds = new Set<string>();
      if (!c.array(comp.tracks, `${cp}.tracks`)) return;
      comp.tracks.forEach((track, ti) => {
        const tp = `${cp}.tracks[${ti}]`;
        if (!c.object(track, tp)) return;
        if (c.string(track.id, `${tp}.id`)) {
          if (trackIds.has(track.id as string)) c.fail(`${tp}.id`, `duplicate track id "${String(track.id)}"`);
          trackIds.add(track.id as string);
        }
        c.string(track.name, `${tp}.name`, { nonEmpty: false });
        c.oneOf(track.kind, TRACK_KINDS, `${tp}.kind`);
        c.bool(track.hidden, `${tp}.hidden`);
        c.bool(track.muted, `${tp}.muted`);
        c.bool(track.locked, `${tp}.locked`);
        c.number(track.volume, `${tp}.volume`, { optional: true, min: 0, max: 2 });
        if (!c.array(track.clips, `${tp}.clips`)) return;
        let prev: Obj | null = null;
        track.clips.forEach((clip, ki) => {
          const kp0 = `${tp}.clips[${ki}]`;
          if (!c.object(clip, kp0)) return;
          const kp = typeof clip.id === "string" ? `${kp0} (id "${clip.id}")` : kp0;
          if (typeof clip.id === "string") {
            const seen = clipIds.get(clip.id);
            if (seen) c.fail(kp, `duplicate clip id, also used at ${seen}`);
            else clipIds.set(clip.id, kp0);
          }
          checkClip(c, clip, kp, track, assets, compFps);
          if (prev && typeof prev.from === "number" && typeof clip.from === "number" && typeof prev.durationInFrames === "number") {
            const prevEnd = prev.from + prev.durationInFrames;
            if (clip.from < prev.from) {
              c.fail(kp, `clips must be sorted by "from": starts at ${clip.from}, before the previous clip (${prev.from})`);
            } else if (clip.from < prevEnd) {
              c.fail(kp, `overlaps clip "${String(prev.id)}" (frames ${prev.from}-${prevEnd}); this clip starts at ${clip.from}`);
            }
          }
          prev = clip;
        });
      });
    });
  }

  if (c.errors.length > 0) return { ok: false, errors: c.errors };
  return { ok: true, timeline: json as unknown as Timeline };
}
