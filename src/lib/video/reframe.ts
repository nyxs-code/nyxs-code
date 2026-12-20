import { clipEnd, defaultTransform, type Animatable, type Timeline, type VideoClip } from "./timelineSchema";
import * as ops from "./timelineOps";

/** The 9:16 reframe: which part of a horizontal picture follows the face, and the keyframes that
 *  keep it centered in a vertical composition. The editor's dialog and the agent's `reframe` make
 *  the same plan from the same frames here, so the same settings give the same keyframes. */

export type ReframeMode = "face" | "subject" | "center";

export interface FaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
}

export interface ReframeSample {
  /** In the asset's time. */
  ms: number;
  faces: FaceBox[];
  /** Where the picture moves the most, for "subject". */
  motion?: FaceBox | null;
}

export interface ReframeAnalysis {
  width: number;
  height: number;
  sampleFps: number;
  fromMs: number;
  toMs: number;
  frames: ReframeSample[];
  tookMs?: number;
  model?: string;
}

export const REFRAME_WIDTH = 1080;
export const REFRAME_HEIGHT = 1920;
export const REFRAME_SAMPLE_FPS = 4;
export const REFRAME_MIN_SCORE = 0.7;
export const REFRAME_SMOOTHING_MS = [200, 500, 1000] as const;
export const REFRAME_ZOOM = { min: 100, max: 140 } as const;
export const REFRAME_DEFAULTS = { mode: "face" as ReframeMode, smoothingMs: 500, zoom: 110 } as const;
/** One keyframe every this long: enough to follow a person, few enough to stay smooth. */
const KEYFRAME_MS = 400;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** The face that matters in a sample: the largest one, or none. */
export function mainFace(sample: ReframeSample): FaceBox | null {
  let best: FaceBox | null = null;
  for (const f of sample.faces) {
    if (f.score < REFRAME_MIN_SCORE) continue;
    const area = f.w * f.h;
    if (!best || area > best.w * best.h || (area === best.w * best.h && (f.x < best.x || (f.x === best.x && f.y < best.y)))) best = f;
  }
  return best;
}

export function pickBox(sample: ReframeSample, mode: ReframeMode): FaceBox | null {
  if (mode === "center") return null;
  const face = mainFace(sample);
  return mode === "face" ? face : face ?? sample.motion ?? null;
}

export interface Track {
  /** What it actually followed: "face" mode without a single face follows the subject, then the center. */
  followed: ReframeMode;
  /** `shot` changes when another person takes over: the picture cuts to them there, it doesn't slide. */
  points: { ms: number; cx: number; cy: number; shot: number }[];
}

/** Someone else has to be this much bigger, for this long, to take the picture from who has it. */
const TAKES_OVER = 1.7;
const TAKES_OVER_MS = 1500;
/** Out of sight for this long, the picture is free. */
const GONE_MS = 1000;

const good = (s: ReframeSample) => s.faces.filter((f) => f.score >= REFRAME_MIN_SCORE);
const centerOf = (f: FaceBox) => ({ x: f.x + f.w / 2, y: f.y + f.h / 2 });

/** The same person in the next sample: the nearest face, no further than its own size, of a like size. */
function samePerson(was: FaceBox, faces: FaceBox[]): FaceBox | null {
  const a = centerOf(was);
  let best: FaceBox | null = null;
  let bestAway = 1.3 * Math.max(was.w, was.h);
  for (const f of faces) {
    const ratio = (f.w * f.h) / (was.w * was.h);
    if (ratio < 0.35 || ratio > 2.9) continue;
    const b = centerOf(f);
    const away = Math.hypot(a.x - b.x, a.y - b.y);
    if (away < bestAway) {
      best = f;
      bestAway = away;
    }
  }
  return best;
}

/** The face to follow in each sample. With two people in the picture it stays with one of them: the
 *  largest of each sample jumped between both, and smoothed it stopped halfway, on neither. */
export function followFaces(samples: readonly ReframeSample[]): { box: FaceBox | null; shot: number }[] {
  const out: { box: FaceBox | null; shot: number }[] = samples.map(() => ({ box: null, shot: 0 }));
  let who: { box: FaceBox; ms: number; at: number } | null = null;
  let rival: { since: number; at: number } | null = null;
  let shot = 0;
  /** Whoever is biggest at `until` has the picture: from when they can be told back to, `at` at most, and
   *  not from when it was sure. A face seen once on the way is nobody's. */
  const cutTo = (at: number, until: number) => {
    let sure = until;
    while (sure > at && !mainFace(samples[sure])) sure--;
    const box = mainFace(samples[sure]);
    if (!box) return;
    shot++;
    rival = null;
    who = { box, ms: samples[sure].ms, at: sure };
    let person = box;
    let began = sure;
    const boxes = new Map([[sure, box]]);
    for (let k = sure - 1; k >= at; k--) {
      const was = samePerson(person, good(samples[k]));
      if (!was) continue;
      boxes.set(k, (person = was));
      began = k;
    }
    for (let k = began; k <= until; k++) out[k] = { box: boxes.get(k) ?? null, shot };
  };
  samples.forEach((s, i) => {
    out[i].shot = shot;
    const largest = mainFace(s);
    if (!who) {
      if (largest) {
        who = { box: largest, ms: s.ms, at: i };
        out[i].box = largest;
      }
      return;
    }
    const same = samePerson(who.box, good(s));
    if (!same) {
      // Turned away for a moment, or the footage cut to someone else: a second tells which.
      if (largest && s.ms - who.ms >= GONE_MS) cutTo(who.at + 1, i);
      return;
    }
    who = { box: same, ms: s.ms, at: i };
    out[i].box = same;
    if (!largest || largest === same || largest.w * largest.h <= TAKES_OVER * same.w * same.h) rival = null;
    else {
      rival ??= { since: s.ms, at: i };
      if (s.ms - rival.since >= TAKES_OVER_MS) cutTo(rival.at, i);
    }
  });
  const last = who as { at: number } | null;
  if (last && samples.slice(last.at + 1).some((s) => mainFace(s))) cutTo(last.at + 1, samples.length - 1);
  return out;
}

/** The smoothed centers, in the asset's pixels, that the crop follows. */
export function trackOf(analysis: ReframeAnalysis, mode: ReframeMode, smoothingMs: number): Track {
  const anyFace = analysis.frames.some((s) => mainFace(s));
  const anyMotion = analysis.frames.some((s) => s.motion);
  const followed: ReframeMode =
    mode === "face" && !anyFace ? (anyMotion ? "subject" : "center") : mode === "subject" && !anyFace && !anyMotion ? "center" : mode;
  if (followed === "center") return { followed, points: [] };
  const faces = anyFace ? followFaces(analysis.frames) : null;
  const boxes = analysis.frames.map((s, i) => {
    const face = faces?.[i];
    if (followed === "face") return { ms: s.ms, box: face?.box ?? null, shot: face?.shot ?? 0 };
    return { ms: s.ms, box: face?.box ?? pickBox(s, followed), shot: face?.shot ?? 0 };
  });
  const points: Track["points"] = [];
  for (const b of boxes) {
    if (!b.box) continue;
    let x = 0;
    let y = 0;
    let n = 0;
    for (const o of boxes) {
      if (!o.box || o.shot !== b.shot || Math.abs(o.ms - b.ms) > smoothingMs) continue;
      x += o.box.x + o.box.w / 2;
      y += o.box.y + o.box.h / 2;
      n++;
    }
    points.push({ ms: b.ms, cx: x / n, cy: y / n, shot: b.shot });
  }
  return { followed, points };
}

/** The tracked center at an asset time, interpolated between samples. */
export function centerAt(track: Track, ms: number): { cx: number; cy: number } | null {
  const p = track.points;
  if (!p.length) return null;
  if (ms <= p[0].ms) return { cx: p[0].cx, cy: p[0].cy };
  const last = p[p.length - 1];
  if (ms >= last.ms) return { cx: last.cx, cy: last.cy };
  for (let i = 1; i < p.length; i++) {
    if (p[i].ms < ms) continue;
    const a = p[i - 1];
    const b = p[i];
    if (a.shot !== b.shot) return ms < b.ms ? { cx: a.cx, cy: a.cy } : { cx: b.cx, cy: b.cy };
    const t = (ms - a.ms) / (b.ms - a.ms || 1);
    return { cx: a.cx + (b.cx - a.cx) * t, cy: a.cy + (b.cy - a.cy) * t };
  }
  return { cx: last.cx, cy: last.cy };
}

/**
 * The transform that puts `(cx, cy)` of the source at the composition's center, covered and zoomed,
 * moved as far as needed but never past the picture's edge.
 */
export function cropAt(width: number, height: number, assetW: number, assetH: number, cx: number, cy: number, zoom: number): { x: number; y: number; scale: number } {
  const scale = zoom / 100;
  const s = Math.max(width / assetW, height / assetH) * scale;
  const maxX = Math.max(0, (assetW * s - width) / 2);
  const maxY = Math.max(0, (assetH * s - height) / 2);
  const dx = clamp((assetW / 2 - cx) * s, -maxX, maxX);
  const dy = clamp((assetH / 2 - cy) * s, -maxY, maxY);
  return { x: Math.round(width / 2 + dx), y: Math.round(height / 2 + dy), scale };
}

export interface ReframeClipPlan {
  clipId: string;
  /** Composition frames (absolute), with the transform that keeps the tracked point centered. */
  keyframes: { frame: number; x: number; y: number }[];
}

export interface ReframePlan {
  width: number;
  height: number;
  zoom: number;
  /** What the user asked. */
  mode: ReframeMode;
  /** What it could follow: face, subject or center. */
  followed: ReframeMode;
  clips: ReframeClipPlan[];
}

/** The keyframes for `clipIds`, each from the analysis of its own asset. Null when the composition
 *  or every clip is gone. */
export function planReframe(
  tl: Timeline,
  compId: string,
  options: { clipIds: string[]; mode: ReframeMode; smoothingMs: number; zoom: number },
  analyses: Map<string, ReframeAnalysis>,
): ReframePlan | null {
  const comp = ops.getComposition(tl, compId);
  if (!comp) return null;
  const wanted = new Set(options.clipIds);
  const clips = comp.tracks.flatMap((t) => t.clips).filter((c): c is VideoClip => c.type === "video" && wanted.has(c.id));
  if (!clips.length) return null;
  const zoom = clamp(Math.round(options.zoom), REFRAME_ZOOM.min, REFRAME_ZOOM.max);
  const step = Math.max(1, Math.round((comp.fps * KEYFRAME_MS) / 1000));
  const plans: ReframeClipPlan[] = [];
  let followed: ReframeMode = "center";
  for (const clip of clips) {
    const analysis = analyses.get(clip.assetId);
    if (!analysis || !analysis.width || !analysis.height) continue;
    const track = trackOf(analysis, options.mode, options.smoothingMs);
    if (track.followed !== "center") followed = track.followed;
    const last = clipEnd(clip) - 1;
    const keyframeAt = (frame: number) => {
      const assetMs = ((clip.trimStart + (frame - clip.from) * (clip.playbackRate ?? 1)) / comp.fps) * 1000;
      const center = centerAt(track, assetMs) ?? { cx: analysis.width / 2, cy: analysis.height / 2 };
      const crop = cropAt(REFRAME_WIDTH, REFRAME_HEIGHT, analysis.width, analysis.height, center.cx, center.cy, zoom);
      return { frame, x: crop.x, y: crop.y };
    };
    const frames = new Set<number>();
    for (let frame = clip.from; frame <= last; frame += step) frames.add(frame);
    // The last frame always has a keyframe too: the move ends where the clip does.
    frames.add(last);
    // Where the picture cuts to another person, the frame before and the one of the cut: between two
    // keyframes it would slide.
    track.points.forEach((p, i) => {
      if (i === 0 || p.shot === track.points[i - 1].shot) return;
      const cut = Math.ceil(clip.from + ((p.ms / 1000) * comp.fps - clip.trimStart) / (clip.playbackRate ?? 1));
      if (cut > clip.from && cut <= last) frames.add(cut - 1).add(cut);
    });
    const keyframes: ReframeClipPlan["keyframes"] = [...frames].sort((a, b) => a - b).map(keyframeAt);
    // A fixed center needs no keyframes: one number says it.
    plans.push({ clipId: clip.id, keyframes: track.followed === "center" ? [] : keyframes });
  }
  if (!plans.length) return null;
  return { width: REFRAME_WIDTH, height: REFRAME_HEIGHT, zoom, mode: options.mode, followed, clips: plans };
}

/** A position (or its keyframes) moved by `ratio`. */
function scaled(v: Animatable<number>, ratio: number): Animatable<number> {
  if (typeof v === "number") return Math.round(v * ratio);
  return { keyframes: v.keyframes.map((k) => ({ ...k, value: Math.round(k.value * ratio) })) };
}

/** The composition in another size with every clip (except `skip`) in the same place relative to
 *  the frame: positions are composition pixels, so they move with it. */
export function resizeComposition(tl: Timeline, compId: string, width: number, height: number, skip: readonly string[] = []): Timeline {
  const before = ops.getComposition(tl, compId);
  let next = ops.updateComposition(tl, compId, { width, height });
  if (!before || (before.width === width && before.height === height)) return next;
  const rx = width / before.width;
  const ry = height / before.height;
  for (const clip of before.tracks.flatMap((t) => t.clips)) {
    if (skip.includes(clip.id) || !clip.transform) continue;
    next = ops.updateClip(next, compId, clip.id, { transform: { ...clip.transform, x: scaled(clip.transform.x, rx), y: scaled(clip.transform.y, ry) } });
  }
  return next;
}

/** How wide a title can be in a size: its width, or what its height allows in a very wide one. */
const titleRoom = (width: number, height: number) => Math.min(width, (height * 4) / 3);

/** The header's format menu: `resizeComposition`, with titles and shapes scaled to the room the new
 *  format has for them, so going from landscape to vertical doesn't cut them. Going back undoes it. */
export function changeFormat(tl: Timeline, compId: string, width: number, height: number): Timeline {
  const before = ops.getComposition(tl, compId);
  let next = resizeComposition(tl, compId, width, height);
  const after = ops.getComposition(next, compId);
  if (!before || !after) return next;
  const ratio = titleRoom(width, height) / titleRoom(before.width, before.height);
  if (ratio === 1) return next;
  const times = (v: Animatable<number>): Animatable<number> => {
    const scale = (n: number) => Math.round(n * ratio * 1000) / 1000;
    return typeof v === "number" ? scale(v) : { keyframes: v.keyframes.map((k) => ({ ...k, value: scale(k.value) })) };
  };
  for (const clip of after.tracks.flatMap((t) => t.clips)) {
    if (clip.type !== "text" && clip.type !== "shape") continue;
    const transform = clip.transform ?? defaultTransform(after);
    next = ops.updateClip(next, compId, clip.id, { transform: { ...transform, scale: times(transform.scale) } });
  }
  return next;
}

/** The timeline with the vertical composition, and every planned clip covered and following.
 *  The other clips (captions, titles, footage left as it was) keep the same place relative to the
 *  frame: a caption centered at 78% of the height stays centered at 78%. */
export function applyReframe(tl: Timeline, compId: string, plan: ReframePlan): Timeline {
  let next = resizeComposition(tl, compId, plan.width, plan.height, plan.clips.map((p) => p.clipId));
  for (const p of plan.clips) {
    const comp = ops.getComposition(next, compId);
    const clip = comp?.tracks.flatMap((t) => t.clips).find((c) => c.id === p.clipId);
    if (!clip) continue;
    const prev = clip.transform;
    const base = { rotation: prev?.rotation ?? 0, anchor: prev?.anchor ?? "center", scale: plan.zoom / 100 };
    const transform =
      p.keyframes.length > 0
        ? {
            x: { keyframes: p.keyframes.map((k) => ({ frame: k.frame - clip.from, value: k.x })) },
            y: { keyframes: p.keyframes.map((k) => ({ frame: k.frame - clip.from, value: k.y })) },
            ...base,
          }
        : { x: Math.round(plan.width / 2), y: Math.round(plan.height / 2), ...base };
    next = ops.updateClip(next, compId, p.clipId, { fit: "cover", transform });
  }
  return next;
}
