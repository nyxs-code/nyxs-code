// What a clip's movement adds to it at each frame: how it comes in, repeats and leaves (`motion`), with a clock
// or with the music, and the blur its speed leaves. engine/Clip.tsx draws with it (player and render alike) and
// the app's previews too. Two byte-identical copies: this one in the runtime and src/lib/video/motionLook.ts in
// the app (a vitest test keeps them equal).
//
// Everything here runs for each clip on screen at each frame, so what doesn't change is worked out once
// (`prepareMotion`, `musicTable`) and the rest writes into objects that are used again: no garbage while it plays.

import {
  applyEasing,
  followedSounds,
  resolveAnimatable,
  speedAtFrame,
  type AudioClip,
  type Clip,
  type Composition,
  type Easing,
  type MotionLoopKind,
  type MotionMoveKind,
  type Transform,
  type VideoClip,
} from "./timelineSchema";

/** The strength of a movement that doesn't say it. */
export const MOTION_STRENGTH = 0.5;

/** Added to the clip: the offset in the composition's pixels, the sizes and the opacity as multipliers. */
export interface MotionFrame {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  /** Degrees. */
  rotation: number;
  opacity: number;
  /** px */
  blur: number;
}

export const stillFrame = (): MotionFrame => ({ x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, blur: 0 });

function reset(m: MotionFrame) {
  m.x = 0;
  m.y = 0;
  m.scaleX = 1;
  m.scaleY = 1;
  m.rotation = 0;
  m.opacity = 1;
  m.blur = 0;
}

interface Side {
  kind: MotionMoveKind;
  strength: number;
  /** Not whole when both sides had to be shortened. */
  frames: number;
  easing: Easing;
}

interface Loop {
  kind: MotionLoopKind;
  strength: number;
  speed: number;
  offset: number;
  seed: number;
  music: boolean;
}

/** A clip's movement with everything that is the same at all its frames. */
export interface PreparedMotion {
  in: Side | null;
  out: Side | null;
  loop: Loop | null;
  frames: number;
  outStart: number;
  /** Where the clip starts, to know what plays under it. */
  from: number;
  fps: number;
  width: number;
  height: number;
  /** The shorter side of the composition: what the amounts are a share of. */
  short: number;
  seed: number;
}

/** A number for a text, always the same one. */
export function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 1;
}

/** The easing of a side that doesn't say it. */
export function moveEasing(kind: MotionMoveKind, leaving: boolean): Easing {
  if (kind === "pop") return "back-out";
  return kind === "drop" && !leaving ? "bounce" : "ease-out";
}

/** Null for a clip without movement: it pays nothing. */
export function prepareMotion(clip: Clip, comp: Pick<Composition, "width" | "height" | "fps">): PreparedMotion | null {
  const motion = clip.motion;
  if (!motion || !(motion.in || motion.loop || motion.out)) return null;
  const total = (motion.in?.durationInFrames ?? 0) + (motion.out?.durationInFrames ?? 0);
  const fit = total > clip.durationInFrames ? clip.durationInFrames / total : 1;
  const side = (move: typeof motion.in, leaving: boolean): Side | null =>
    move ? { kind: move.kind, strength: move.strength ?? MOTION_STRENGTH, frames: move.durationInFrames * fit, easing: move.easing ?? moveEasing(move.kind, leaving) } : null;
  const out = side(motion.out, true);
  const seed = seedOf(clip.id);
  const loop = motion.loop;
  return {
    in: side(motion.in, false),
    out,
    loop: loop ? { kind: loop.kind, strength: loop.strength ?? MOTION_STRENGTH, speed: loop.speed ?? 1, offset: loop.offset ?? 0, seed: loop.seed ?? seed, music: loop.sync === "music" } : null,
    frames: clip.durationInFrames,
    outStart: clip.durationInFrames - (out?.frames ?? 0),
    from: clip.from,
    fps: comp.fps,
    width: comp.width,
    height: comp.height,
    short: Math.min(comp.width, comp.height),
    seed,
  };
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const TAU = Math.PI * 2;

/** 0..1, always the same for the same two numbers. */
function chance(n: number, seed: number): number {
  let h = Math.imul(n ^ seed, 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** -1..1, wandering smoothly from one chance to the next. */
function wander(t: number, seed: number): number {
  const n = Math.floor(t);
  const p = t - n;
  const a = chance(n, seed);
  return (a + (chance(n + 1, seed) - a) * p * p * (3 - 2 * p)) * 2 - 1;
}

/** One side at `u`, from 0 (away) to 1 (in its place). */
function addMove(side: Side, u: number, leaving: boolean, p: PreparedMotion, m: MotionFrame) {
  if (u >= 1) return;
  const e = applyEasing(side.easing, u);
  const away = 1 - e;
  const s = side.strength;
  // A slide at half strength crosses a quarter of the frame, and at full strength all of it.
  const reach = s * s;
  const way = leaving ? -1 : 1;
  switch (side.kind) {
    case "fade":
      m.opacity *= clamp01(e);
      return;
    case "slide-up":
      m.y += way * away * p.height * reach;
      break;
    case "slide-down":
      m.y -= way * away * p.height * reach;
      break;
    case "slide-left":
      m.x += way * away * p.width * reach;
      break;
    case "slide-right":
      m.x -= way * away * p.width * reach;
      break;
    case "drop":
      m.y -= way * away * p.height * reach;
      break;
    case "grow":
    case "shrink": {
      const small = (side.kind === "grow") !== leaving;
      const k = Math.max(0, small ? 1 - away * s : 1 + away * s * 2);
      m.scaleX *= k;
      m.scaleY *= k;
      break;
    }
    case "pop": {
      const k = Math.max(0, 1 - away * (0.5 + 0.5 * s));
      m.scaleX *= k;
      m.scaleY *= k;
      m.opacity *= clamp01(u * 5);
      return;
    }
    case "spin": {
      const k = Math.max(0, 1 - away * 0.5);
      m.rotation -= way * away * s * 360;
      m.scaleX *= k;
      m.scaleY *= k;
      break;
    }
    case "blur":
      m.blur += Math.max(0, away) * s * p.short * 0.06;
      m.opacity *= clamp01(e);
      return;
    case "flicker":
      // More and more often on as it arrives.
      if (chance(Math.floor(u * 12), p.seed) >= u) m.opacity *= (1 - s) * u;
      return;
  }
  // What moves also shows up on its way, sooner than it arrives: it never appears at once in the middle.
  m.opacity *= clamp01(u * 2.5);
}

/** The loop at a frame. `level` is how loud the music is (1 without it) and `turned` the seconds of music, at full
 *  volume, since the clip started. */
function addLoop(loop: Loop, frame: number, level: number, turned: number, p: PreparedMotion, m: MotionFrame) {
  const t = ((frame + loop.offset) / p.fps) * loop.speed;
  const s = loop.strength;
  const music = loop.music;
  switch (loop.kind) {
    case "float":
      if (music) m.y -= level * s * p.short * 0.16;
      else {
        m.y -= Math.sin((TAU * t) / 3.4) * s * p.short * 0.05;
        m.x += Math.sin((TAU * t) / 5.3) * s * p.short * 0.012;
      }
      return;
    case "pulse": {
      let k = level * 0.5;
      if (!music) {
        const at = t - Math.floor(t);
        const first = (at - 0.18) / 0.07;
        const second = (at - 0.42) / 0.09;
        k = (Math.exp(-first * first) + 0.6 * Math.exp(-second * second)) * 0.24;
      }
      m.scaleX *= 1 + k * s;
      m.scaleY *= 1 + k * s;
      return;
    }
    case "breathe": {
      const k = 1 + s * (music ? level * 0.25 : (1 - Math.cos((TAU * t) / 4)) * 0.08);
      m.scaleX *= k;
      m.scaleY *= k;
      return;
    }
    case "sway":
      m.rotation += Math.sin((TAU * t) / 3) * s * 12 * level;
      return;
    case "shake":
      m.x += wander(t * 12, loop.seed) * s * p.short * 0.04 * level;
      m.y += wander(t * 12, loop.seed + 101) * s * p.short * 0.04 * level;
      m.rotation += wander(t * 9, loop.seed + 211) * s * 4 * level;
      return;
    case "spin":
      m.rotation += (music ? turned * loop.speed * 2 : t) * s * 180;
      return;
    case "blink":
      m.opacity *= 1 - s * (music ? 1 - level : clamp01(0.5 - 2 * Math.cos(TAU * t)));
      return;
    case "jelly": {
      const at = t % 2;
      const k = Math.sin(TAU * t * 2.5) * s * 0.3 * (music ? level : Math.exp(-2.2 * (at < 0 ? at + 2 : at)));
      m.scaleX *= 1 + k;
      m.scaleY *= 1 - k;
      return;
    }
    case "orbit": {
      const r = s * p.short * 0.06 * level;
      m.x += Math.sin((TAU * t) / 4) * r;
      m.y -= Math.cos((TAU * t) / 4) * r;
    }
  }
}

/** How loud the sound of a composition is at each of its frames, 0..1, and the seconds of it so far. */
export interface MusicTable {
  level: Float32Array;
  sum: Float32Array;
}

/** Writes in `out` what a clip's movement adds at a frame of its own, whole or not. */
export function motionAt(p: PreparedMotion, frame: number, music: MusicTable | null, out: MotionFrame): MotionFrame {
  reset(out);
  if (p.loop) {
    let level = 1;
    let turned = 0;
    if (p.loop.music) {
      level = 0;
      if (music) {
        const last = music.level.length - 1;
        const at = Math.min(last, Math.max(0, p.from + frame));
        const n = Math.floor(at);
        const next = Math.min(last, n + 1);
        level = music.level[n] + (music.level[next] - music.level[n]) * (at - n);
        turned = music.sum[n] + (music.sum[next] - music.sum[n]) * (at - n) - music.sum[Math.min(last, Math.max(0, p.from))];
      }
    }
    addLoop(p.loop, frame, level, turned, p, out);
  }
  if (p.in) addMove(p.in, clamp01(frame / p.in.frames), false, p, out);
  if (p.out && frame > p.outStart) addMove(p.out, clamp01(1 - (frame - p.outStart) / p.out.frames), true, p, out);
  return out;
}

// ---- The music's level.

/** The level of a file's sound as the app worked it out (src-tauri/src/video/level.rs). */
export interface SoundLevel {
  /** Values a second. */
  rate: number;
  /** In base64, a byte for each: 0 is silence and 255 the loudest it gets. */
  data: string;
}

/** By asset id. */
export type SoundLevels = Readonly<Record<string, SoundLevel>>;

const decoded = new WeakMap<SoundLevel, Uint8Array>();

function bytesOf(level: SoundLevel): Uint8Array {
  let bytes = decoded.get(level);
  if (!bytes) {
    const text = atob(level.data);
    bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    decoded.set(level, bytes);
  }
  return bytes;
}

interface Heard {
  clip: VideoClip | AudioClip;
  volume: number;
  level: SoundLevel;
}

const tables = new Map<string, { heard: Heard[]; fps: number; frames: number; table: MusicTable }>();
/** Clips that listen to a sound each are a few at most. */
const MAX_TABLES = 8;

/** The loudest a clip is told to be. */
function topVolume(clip: Heard["clip"]): number {
  const v = clip.volume;
  if (v === undefined) return 1;
  if (typeof v === "number") return v;
  let top = 0;
  for (const k of v.keyframes) top = Math.max(top, k.value);
  return top;
}

/** The volume a clip plays at, fades included, as engine/media.tsx plays it. */
function volumeAt(clip: Heard["clip"], frame: number): number {
  let v = clip.volume === undefined ? 1 : resolveAnimatable(clip.volume, frame);
  if (clip.type === "audio") {
    if (clip.fadeIn) v *= clamp01(frame / clip.fadeIn);
    if (clip.fadeOut) v *= clamp01((clip.durationInFrames - frame) / clip.fadeOut);
  }
  return v;
}

const sameHeard = (a: Heard[], b: Heard[]) => a.length === b.length && a.every((h, i) => h.clip === b[i].clip && h.volume === b[i].volume && h.level === b[i].level);

/**
 * The level of the sound a loop goes with, for every frame of the composition: worked out once, and again only when
 * one of those sounds changes. A bed at a low volume moves things as much as a loud one; its fades and dips count.
 */
export function musicTable(comp: Pick<Composition, "tracks" | "fps" | "durationInFrames">, levels: SoundLevels, sound?: string): MusicTable {
  const heard: Heard[] = [];
  for (const { clip, track } of followedSounds(comp, sound)) {
    const level = levels[clip.assetId];
    if (level) heard.push({ clip, volume: track.volume ?? 1, level });
  }
  const key = sound ?? "";
  const kept = tables.get(key);
  if (kept && kept.fps === comp.fps && kept.frames === comp.durationInFrames && sameHeard(kept.heard, heard)) return kept.table;
  const frames = Math.max(1, comp.durationInFrames);
  const level = new Float32Array(frames);
  let top = 0;
  for (const h of heard) top = Math.max(top, topVolume(h.clip) * h.volume);
  if (top > 0) {
    for (const { clip, volume, level: of } of heard) {
      const bytes = bytesOf(of);
      const points = clip.type === "video" ? clip.speedCurve?.points : undefined;
      const rate = clip.type === "video" ? (clip.playbackRate ?? 1) : 1;
      let used = clip.trimStart;
      for (let f = 0; f < clip.durationInFrames; f++) {
        const at = clip.from + f;
        if (at >= frames) break;
        // The bit over: 29 / 30 * 30 comes out under 29.
        const i = Math.floor((used / comp.fps) * of.rate + 1e-6);
        const v = i < bytes.length ? ((bytes[i] / 255) * volumeAt(clip, f) * volume) / top : 0;
        level[at] += v * v;
        used += points ? speedAtFrame(points, f) : rate;
      }
    }
  }
  const sum = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    level[f] = Math.min(1, Math.sqrt(level[f]));
    sum[f] = (f ? sum[f - 1] : 0) + level[f] / comp.fps;
  }
  const table = { level, sum };
  if (!kept && tables.size >= MAX_TABLES) tables.clear();
  tables.set(key, { heard, fps: comp.fps, frames: comp.durationInFrames, table });
  return table;
}

// ---- Motion blur.

/** Where a clip is: its transform with its movement on top. */
export interface Pose extends MotionFrame {
  scale: number;
  /** Of the transform alone; `rotation` has the movement's too. */
  turn: number;
}

export const stillPose = (): Pose => ({ ...stillFrame(), scale: 1, turn: 0 });

/** Writes in `out` where a clip is at a frame, whole or not. */
export function poseAt(transform: Transform | undefined, comp: Pick<Composition, "width" | "height">, motion: PreparedMotion | null, music: MusicTable | null, frame: number, out: Pose): Pose {
  if (motion) motionAt(motion, frame, music, out);
  else reset(out);
  out.x += transform ? resolveAnimatable(transform.x, frame) : comp.width / 2;
  out.y += transform ? resolveAnimatable(transform.y, frame) : comp.height / 2;
  out.scale = transform ? resolveAnimatable(transform.scale, frame) : 1;
  out.turn = transform ? resolveAnimatable(transform.rotation, frame) : 0;
  out.rotation += out.turn;
  return out;
}

/** The blur a clip's speed leaves, in the pixels of its own box. */
export interface Smear {
  /** What it moves while the shutter is open. */
  dx: number;
  dy: number;
  /** What growing and turning blur, the same everywhere. */
  sigma: number;
}

/** What a number changes in a frame, by the calmer of its two halves. */
const least = (before: number, now: number, after: number) => Math.min(Math.abs(now - before), Math.abs(after - now)) * 2;

/** Past this share of the shorter side a trail says nothing more, and costs. */
const MAX_TRAIL = 0.3;

/**
 * How a clip at `now` smears, from where it is half a frame before and after. The shorter half counts: a jump (a
 * "hold" keyframe, a first frame) isn't a movement, and leaves no trail. False when there is nothing to see.
 */
export function smearOf(before: Pose, now: Pose, after: Pose, shutter: number, box: { width: number; height: number }, short: number, out: Smear): boolean {
  const back = Math.hypot(now.x - before.x, now.y - before.y);
  const ahead = Math.hypot(after.x - now.x, after.y - now.y);
  const a = back < ahead ? before : now;
  const b = back < ahead ? now : after;
  const size = now.scale * Math.sqrt(Math.abs(now.scaleX * now.scaleY));
  if (shutter <= 0 || size < 0.01 || now.opacity <= 0) return false;
  const far = Math.max(1, ((back < ahead ? back : ahead) * 2 * shutter) / (short * MAX_TRAIL));
  const x = ((b.x - a.x) * 2 * shutter) / size / far;
  const y = ((b.y - a.y) * 2 * shutter) / size / far;
  const turn = (-now.rotation * Math.PI) / 180;
  out.dx = x * Math.cos(turn) - y * Math.sin(turn);
  out.dy = x * Math.sin(turn) + y * Math.cos(turn);
  const grown = (least(before.scale * before.scaleX, now.scale * now.scaleX, after.scale * after.scaleX) * shutter) / size;
  const turned = (least(before.rotation, now.rotation, after.rotation) * shutter * Math.PI) / 180;
  // What a point of the box moves on average, as a blur as wide as that path.
  const mean = 0.38 * Math.sqrt(box.width * box.height);
  out.sigma = Math.min(short * 0.03, (grown + turned) * mean * 0.29);
  return Math.hypot(out.dx, out.dy) * size >= 1.5 || out.sigma * size >= 0.4;
}

/** How many times a trail is folded over itself (each one doubles its copies), so that they aren't told apart. */
export const smearFolds = (length: number): number => Math.max(1, Math.min(5, Math.ceil(Math.log2(Math.max(2, length / 3)))));

/** While it plays, what the blur may cost: it goes down to fewer copies and then away before frames are lost, and
 *  comes back whole at the next pause. Never asked in a render. */
export class SmearBudget {
  private at = 0;
  private frame = -1;
  private late = 0;
  private step = 0;

  /** The most folds a trail may have now: 5, 2 or 0. */
  folds(frame: number, now: number): number {
    if (frame !== this.frame) {
      const frames = frame - this.frame;
      const ms = now - this.at;
      if (frames < 1 || frames > 12 || ms > 500) {
        this.late = 0;
        this.step = 0;
      } else {
        // Fewer than 38 pictures a second, and leaving frames out: a video of 30 at its pace leaves none.
        this.late = ms > 26 && frames > 1 ? this.late + 1 : Math.max(0, this.late - 0.1);
        if (this.late >= 4) {
          this.late = 0;
          this.step = Math.min(2, this.step + 1);
        }
      }
      this.frame = frame;
      this.at = now;
    }
    return this.step === 0 ? 5 : this.step === 1 ? 2 : 0;
  }
}
