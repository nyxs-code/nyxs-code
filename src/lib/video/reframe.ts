import { clipEnd, defaultTransform, isKeyframed, type Animatable, type Asset, type Clip, type ClipFocus, type Composition, type Timeline, type VideoClip } from "./timelineSchema";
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
  /** Where the footage changes shot, in the asset's time. Without them, they are told by the faces. */
  cuts?: number[];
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

/** Faces no higher than this much of the picture are a crowd, and nobody leads it: a choir, a group photo. */
const SMALL_FACE = 0.2;
const CROWD = 3;

/** The middle of a crowd: of all the faces, from the first to the last, as who films it frames it. If nobody is
 *  there (two groups apart), the face nearest to it. */
function crowdOf(sample: ReframeSample, cropWidth: number): FaceBox | null {
  const faces = good(sample);
  if (!faces.length) return null;
  const left = Math.min(...faces.map((f) => f.x));
  const right = Math.max(...faces.map((f) => f.x + f.w));
  const top = Math.min(...faces.map((f) => f.y));
  const bottom = Math.max(...faces.map((f) => f.y + f.h));
  const score = 1;
  const middle = (left + right) / 2;
  const nearest = faces.reduce((best, f) => (Math.abs(centerOf(f).x - middle) < Math.abs(centerOf(best).x - middle) ? f : best));
  if (Math.abs(centerOf(nearest).x - middle) > cropWidth / 2) return nearest;
  return { x: left, y: top, w: right - left, h: bottom - top, score };
}

const median = (values: readonly number[]): number => [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)];

/** Whether a shot shows a crowd, by most of its samples with faces. Two people are one if both fit. */
function isCrowd(samples: readonly ReframeSample[], height: number, cropWidth: number): boolean {
  const seen = samples.filter((s) => mainFace(s)).map((s) => ({ faces: good(s), largest: mainFace(s)! }));
  if (!seen.length || median(seen.map((s) => s.largest.h)) >= height * SMALL_FACE) return false;
  const many = median(seen.map((s) => s.faces.length));
  const wide = median(seen.map((s) => Math.max(...s.faces.map((f) => f.x + f.w)) - Math.min(...s.faces.map((f) => f.x))));
  return many >= CROWD || (many === 2 && wide <= cropWidth);
}

/** Someone, or a crowd, followed without a cut. */
interface Take {
  fromMs: number;
  toMs: number;
  spots: { ms: number; x: number; y: number; w: number }[];
}

/** How far from the middle of the crop a face may go, of its size: less when it fills it. */
const ROOM = { least: 0.08, most: 0.2, edge: 0.04 } as const;
/** A move between two stops, in ms: the further, the longer. */
const MOVE = { least: 600, most: 1400, perCrop: 900 } as const;
/** A stop shorter than this is part of a longer move: whoever it follows is walking. */
const STOP_MS = 1000;
const EASE_STEPS = 6;
/** Closer than this, of the crop, the camera stays where it was. */
const NOT_WORTH = 0.06;

type Spot = { ms: number; cx: number; cy: number };

/** Where a camera operator would point: still while the face is comfortable in the picture, whatever gesture
 *  it makes, and in one calm move to its new place when it goes away from there. */
function cameraOf(take: Take, crop: { w: number; h: number }, smoothingMs: number): Spot[] {
  const { spots } = take;
  const calm = spots.map((s) => {
    const near = spots.filter((o) => Math.abs(o.ms - s.ms) <= smoothingMs);
    return { ms: s.ms, x: median(near.map((o) => o.x)), y: median(near.map((o) => o.y)) };
  });
  const free = (crop.w - median(spots.map((s) => s.w))) / 2 - ROOM.edge * crop.w;
  const roomX = clamp(free, ROOM.least * crop.w, ROOM.most * crop.w);
  const roomY = ROOM.least * 1.5 * crop.h;
  const stops: { from: number; to: number; cx: number; cy: number }[] = [];
  for (let i = 0; i < calm.length; ) {
    let [x0, x1, y0, y1] = [calm[i].x, calm[i].x, calm[i].y, calm[i].y];
    let j = i + 1;
    for (; j < calm.length; j++) {
      const { x, y } = calm[j];
      if (Math.max(x1, x) - Math.min(x0, x) > roomX * 2 || Math.max(y1, y) - Math.min(y0, y) > roomY * 2) break;
      [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
    }
    const held = calm.slice(i, j);
    // Where it is most of the time, as long as the rest stays comfortable from there.
    stops.push({ from: calm[i].ms, to: calm[j - 1].ms, cx: clamp(median(held.map((c) => c.x)), x1 - roomX, x0 + roomX), cy: clamp(median(held.map((c) => c.y)), y1 - roomY, y0 + roomY) });
    i = j;
  }
  // A move nobody needs is one that is noticed.
  stops.forEach((s, k) => {
    const was = stops[k - 1];
    if (was && Math.abs(s.cx - was.cx) < NOT_WORTH * crop.w && Math.abs(s.cy - was.cy) < NOT_WORTH * crop.h) Object.assign(s, { cx: was.cx, cy: was.cy });
  });
  stops[0].from = take.fromMs;
  stops[stops.length - 1].to = take.toMs;

  const out: Spot[] = [{ ms: take.fromMs, cx: stops[0].cx, cy: stops[0].cy }];
  const still = (s: (typeof stops)[number]) => s.to - s.from >= STOP_MS;
  stops.slice(1).forEach((next, k) => {
    const was = stops[k];
    if (next.cx === was.cx && next.cy === was.cy) return;
    const change = (was.to + next.from) / 2;
    const half = clamp(MOVE.least + (MOVE.perCrop * Math.hypot(next.cx - was.cx, next.cy - was.cy)) / crop.w, MOVE.least, MOVE.most) / 2;
    // Each stop keeps at least its middle: a short one is only passed by.
    const start = Math.max(change - half, (was.from + was.to) / 2);
    const end = Math.min(change + half, (next.from + next.to) / 2);
    const eased = still(was) && still(next);
    const steps = eased ? EASE_STEPS : 1;
    for (let n = 0; n <= steps; n++) {
      const t = n / steps;
      const p = eased ? t * t * (3 - 2 * t) : t;
      out.push({ ms: start + (end - start) * t, cx: was.cx + (next.cx - was.cx) * p, cy: was.cy + (next.cy - was.cy) * p });
    }
  });
  const last = stops[stops.length - 1];
  out.push({ ms: take.toMs, cx: last.cx, cy: last.cy });
  return out.filter((p, i) => i === 0 || p.ms > out[i - 1].ms);
}

/** Where the camera points, in the asset's pixels: a few points, and straight between them. Each shot of the
 *  footage (`cuts`) is framed on its own. */
export function trackOf(analysis: ReframeAnalysis, mode: ReframeMode, smoothingMs: number, zoom: number = REFRAME_DEFAULTS.zoom): Track {
  const { frames, width, height } = analysis;
  const anyFace = frames.some((s) => mainFace(s));
  const anyMotion = frames.some((s) => s.motion);
  const followed: ReframeMode =
    mode === "face" && !anyFace ? (anyMotion ? "subject" : "center") : mode === "subject" && !anyFace && !anyMotion ? "center" : mode;
  if (followed === "center") return { followed, points: [] };
  const fit = Math.max(REFRAME_WIDTH / width, REFRAME_HEIGHT / height) * (zoom / 100);
  const crop = { w: REFRAME_WIDTH / fit, h: REFRAME_HEIGHT / fit };
  const first = frames[0].ms;
  const end = frames[frames.length - 1].ms;
  const cuts = (analysis.cuts ?? []).filter((c) => c > first && c <= end).sort((a, b) => a - b);

  const takes: Take[] = [];
  [first, ...cuts].forEach((from, k) => {
    const to = cuts[k] ?? Infinity;
    const shot = frames.filter((s) => s.ms >= from && s.ms < to);
    // Right before the next one: two points at the same moment would be told by their order.
    const toMs = Math.min(end, to - 1);
    const spot = (ms: number, box: FaceBox) => ({ ms, ...centerOf(box), w: box.w });
    const crowd = isCrowd(shot, height, crop.w);
    const faces = crowd ? shot.map((s) => ({ box: crowdOf(s, crop.w), shot: 0 })) : followFaces(shot);
    const here: Take[] = [];
    let who = -1;
    shot.forEach((s, i) => {
      const box = faces[i].box ?? (followed === "subject" ? pickBox(s, "subject") : null);
      if (!box) return;
      if (faces[i].shot !== who) here.push({ fromMs: here.length ? s.ms : from, toMs, spots: [] });
      who = faces[i].shot;
      // A crowd is as wide as it is: it doesn't have to fit.
      here[here.length - 1].spots.push(crowd ? { ...spot(s.ms, box), w: 0 } : spot(s.ms, box));
    });
    here.slice(1).forEach((t, i) => (here[i].toMs = t.fromMs - 1));
    // Hands, a landscape: nobody to follow in this shot.
    if (!here.length && cuts.length > 0) {
      const moving = shot.flatMap((s) => (s.motion ? [spot(s.ms, s.motion)] : []));
      here.push({ fromMs: from, toMs, spots: moving.length ? moving : [{ ms: from, x: width / 2, y: height / 2, w: 0 }] });
    }
    takes.push(...here);
  });
  return { followed, points: takes.flatMap((t, shot) => cameraOf(t, crop, smoothingMs).map((p) => ({ ...p, shot }))) };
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
  const plans: ReframeClipPlan[] = [];
  let followed: ReframeMode = "center";
  for (const clip of clips) {
    const analysis = analyses.get(clip.assetId);
    if (!analysis || !analysis.width || !analysis.height) continue;
    const track = trackOf(analysis, options.mode, options.smoothingMs, zoom);
    if (track.followed !== "center") followed = track.followed;
    const last = clipEnd(clip) - 1;
    const keyframeAt = (frame: number) => {
      const assetMs = ((clip.trimStart + (frame - clip.from) * (clip.playbackRate ?? 1)) / comp.fps) * 1000;
      // A hair later: a cut falls on its own frame whatever its decimals round to.
      const center = centerAt(track, assetMs + 0.1) ?? { cx: analysis.width / 2, cy: analysis.height / 2 };
      const crop = cropAt(REFRAME_WIDTH, REFRAME_HEIGHT, analysis.width, analysis.height, center.cx, center.cy, zoom);
      return { frame, x: crop.x, y: crop.y };
    };
    // The ends of the clip and wherever the camera stops, starts or bends.
    const frames = new Set<number>([clip.from, last]);
    track.points.forEach((p, i) => {
      const at = clip.from + ((p.ms / 1000) * comp.fps - clip.trimStart) / (clip.playbackRate ?? 1);
      const cut = i > 0 && p.shot !== track.points[i - 1].shot;
      const frame = cut ? Math.ceil(at - 3e-3) : Math.round(at);
      if (frame > clip.from && frame <= last) frames.add(frame);
      // Where the picture cuts to another place, the frame before too: between two keyframes it would slide.
      if (cut && frame - 1 > clip.from && frame <= last) frames.add(frame - 1);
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

/** The positions of `cropAt` as the point of the picture that each leaves in the middle. Without the file's size
 *  nobody knows where that is, so it is the picture's own middle. */
function focusFrom(keyframes: readonly { frame: number; x: number; y: number }[], box: { width: number; height: number }, source: Pick<Asset, "width" | "height"> | undefined, zoom: number): ClipFocus {
  const own = zoom === 1 ? {} : { zoom };
  if (!keyframes.length || !source?.width || !source.height) return { x: 0.5, y: 0.5, ...own };
  const k = Math.max(box.width / source.width, box.height / source.height) * zoom;
  const share = (center: number, at: number, size: number) => Math.round((0.5 - (at - center) / size) * 1e5) / 1e5;
  const along = (value: (p: (typeof keyframes)[number]) => number) => ({ keyframes: keyframes.map((p) => ({ frame: p.frame, value: value(p) })) });
  return {
    x: along((p) => share(box.width / 2, p.x, (source.width as number) * k)),
    y: along((p) => share(box.height / 2, p.y, (source.height as number) * k)),
    ...own,
  };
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
    const rotation = clip.transform?.rotation ?? 0;
    const keyframes = p.keyframes.map((k) => ({ ...k, frame: k.frame - clip.from }));
    const asset = next.assets.find((a) => "assetId" in clip && a.id === clip.assetId);
    const focus = focusFrom(keyframes, plan, asset, plan.zoom / 100);
    // The clip's box is the frame itself, and the picture moves inside: its own place goes back to the start.
    const transform = rotation ? { ...defaultTransform(plan), rotation } : undefined;
    next = ops.updateClip(next, compId, p.clipId, { fit: "cover", focus, transform } as Partial<VideoClip>);
  }
  return next;
}

/** Fewer than these say nothing of who wrote them. */
const OLD_KEYFRAMES = 3;
const OLD_STEP_SECS = 0.4;

/**
 * Until v0.9.20 the reframe moved the clip's box instead of the picture inside it, which left black at one side
 * or the whole frame black. What it wrote is told by all of its marks at once, which nobody leaves by hand: a
 * horizontal video that covers a 1080x1920 frame, at 100 to 140 % of its size and not turned, with `x` and `y` moving
 * at the same frames, one every 0.4 s and without easing, and never further than its picture reaches.
 */
function oldReframe(comp: Composition, clip: Clip, asset: Asset | undefined): ClipFocus | null {
  if (clip.type !== "video" || clip.fit !== "cover" || clip.focus || !clip.transform || comp.width !== REFRAME_WIDTH || comp.height !== REFRAME_HEIGHT) return null;
  const { x, y, scale, rotation, anchor } = clip.transform;
  if (!asset?.width || !asset.height || asset.width / asset.height <= comp.width / comp.height) return null;
  if (typeof scale !== "number" || scale * 100 < REFRAME_ZOOM.min || scale * 100 > REFRAME_ZOOM.max || rotation !== 0 || anchor === "top-left") return null;
  if (!isKeyframed(x) || !isKeyframed(y) || x.keyframes.length < OLD_KEYFRAMES || x.keyframes.length !== y.keyframes.length) return null;
  const step = Math.max(1, Math.round(comp.fps * OLD_STEP_SECS));
  const k = Math.max(comp.width / asset.width, comp.height / asset.height) * scale;
  const reach = { x: (asset.width * k - comp.width) / 2 + 1, y: (asset.height * k - comp.height) / 2 + 1 };
  let regular = 0;
  for (const [i, a] of x.keyframes.entries()) {
    const b = y.keyframes[i];
    if (a.frame !== b.frame || a.easing || b.easing) return null;
    if (Math.abs(a.value - comp.width / 2) > reach.x || Math.abs(b.value - comp.height / 2) > reach.y) return null;
    if (i === 0) continue;
    const gap = a.frame - x.keyframes[i - 1].frame;
    if (gap > step) return null;
    if (gap === step) regular++;
  }
  // A cut to another person, or a trim, puts a few of them closer together.
  if (regular * 2 < x.keyframes.length - 1) return null;
  return focusFrom(x.keyframes.map((a, i) => ({ frame: a.frame, x: a.value, y: y.keyframes[i].value })), comp, asset, scale);
}

/** The same document with the clips an old reframe left out of the frame put right; the very same one when there
 *  is none. */
export function repairOldReframes(tl: Timeline): Timeline {
  let changed = false;
  const compositions = tl.compositions.map((comp) => ({
    ...comp,
    tracks: comp.tracks.map((track) => ({
      ...track,
      clips: track.clips.map((clip) => {
        const focus = oldReframe(comp, clip, "assetId" in clip ? tl.assets.find((a) => a.id === clip.assetId) : undefined);
        if (!focus) return clip;
        changed = true;
        const { transform: _moved, ...rest } = clip as VideoClip;
        return { ...rest, focus };
      }),
    })),
  }));
  return changed ? { ...tl, compositions } : tl;
}
