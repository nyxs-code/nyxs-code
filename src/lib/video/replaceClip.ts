/**
 * Replacing the file of a clip: the clip keeps its place, length, framing, effects, keyframes and
 * transitions, and plays another video, picture or sound. The clip's menu, the inspector, a file
 * dropped on the clip and the agent's `replace_media` all go through here.
 */
import { contentFields } from "./frameFields";
import { fitsInTrack, getComposition, locateClip, sliceSpeedCurve, assetFramesInComp, inSync, trackAccepts } from "./timelineOps";
import { clipEnd, speedCurveFrames, type Asset, type AudioClip, type Clip, type Composition, type ImageClip, type Timeline, type Track, type VideoClip } from "./timelineSchema";

export type MediaClip = VideoClip | ImageClip | AudioClip;

/** Slower than this a filmed clip looks broken, so it isn't offered as a way to fill a gap. */
export const SLOWEST_FILL = 0.5;

/** Below this, two shapes are different enough to tell: a vertical file in a horizontal video is 0.32,
 *  and 4:3 in 16:9, 0.75. */
const SAME_SHAPE = 0.6;

export function isMediaClip(clip: Clip): clip is MediaClip {
  return clip.type === "video" || clip.type === "image" || clip.type === "audio";
}

/** What a clip would be with a file of this kind, or null when it can't play it. A video's sound
 *  goes on an audio clip, as when its sound is detached. */
export function typeWith(clip: Clip, kind: Asset["kind"]): MediaClip["type"] | null {
  if (clip.type === "audio") return kind === "audio" || kind === "video" ? "audio" : null;
  if (clip.type === "video" || clip.type === "image") return kind === "video" || kind === "image" ? kind : null;
  return null;
}

/** Whether a file of this kind can take the place of the clip's. */
export function canReplace(track: Pick<Track, "kind" | "locked">, clip: Clip, kind: Asset["kind"]): boolean {
  const type = typeWith(clip, kind);
  return !!type && !track.locked && trackAccepts(track.kind, type);
}

/** What the user should know about one replaced clip. */
export interface ReplaceNote {
  clipId: string;
  /** The length it had, which its place on the track still has. */
  wantedFrames: number;
  /** How many frames it lost because the new file is shorter. */
  missingFrames: number;
  /** The speed that fills the place with what the file has, when it's one that looks fine. */
  fillRate: number | null;
  /** Whether later clips on the track can move left to close the gap. */
  canClose: boolean;
  /** The file has another shape: it fills the frame and loses its `at`, or shows whole with empty
   *  bands there. */
  shape: { fills: boolean; at: "top-bottom" | "sides" } | null;
  /** The clip had a speed curve, and its end went with the missing frames. */
  curveCut: boolean;
  /** What a picture can't have, or a video: gone with the old file. */
  lost: ("sound" | "speed" | "zoom")[];
  /** The clips with its detached sound, which is still the old file's. */
  oldSound: string[];
  /** Areas covered on it (a face, a number plate): they stay where they were, and what they hid may
   *  be somewhere else in the new file. */
  covers: number;
  /** The captions over it were written from the old file. */
  oldCaptions: boolean;
  /** Its volume was matched to the other clips' by measuring the old file: the new one has to be
   *  measured too, and until then it plays at its own. */
  leveled: boolean;
}

export interface ReplaceOptions {
  /** Frame (at the composition's rate) of the new file to start at. */
  start?: number;
}

export interface ReplaceResult {
  timeline: Timeline;
  notes: ReplaceNote[];
}

const rateOf = (clip: Clip) => (clip.type === "video" ? clip.playbackRate ?? 1 : 1);
const curveOf = (clip: Clip) => (clip.type === "video" ? clip.speedCurve : undefined);

/** How a clip's picture fills the frame. Left out, a video shows whole and an image fills it, as the
 *  engine draws them. */
export const fitOf = (clip: VideoClip | ImageClip) => clip.fit ?? (clip.type === "video" ? "contain" : "cover");

/** How alike the file's shape and the frame's are, 0 to 1, and whether the file is the narrower one. */
function shapeOf(asset: Asset | undefined, comp: Composition): { alike: number; narrower: boolean } | null {
  if (!asset?.width || !asset.height) return null;
  const file = asset.width / asset.height;
  const frame = comp.width / comp.height;
  return { alike: Math.min(file / frame, frame / file), narrower: file < frame };
}

/** The most frames of a clip with this curve that `available` frames of the file can feed. */
function framesWithCurve(curve: NonNullable<VideoClip["speedCurve"]>, frames: number, available: number): number {
  let lo = 1;
  let hi = frames;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (speedCurveFrames(curve, mid) <= available) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Where in the new file the clip starts. One with the old one's length is another version of it,
 *  so the cut stays where it was; several clips cut from one file keep their own places in it. */
function startIn(clip: MediaClip, old: Asset | undefined, total: number, used: number, fps: number, together: boolean, asked?: number): number {
  const last = Number.isFinite(total) ? Math.max(0, total - 1) : Number.MAX_SAFE_INTEGER;
  if (asked !== undefined) return Math.min(last, Math.max(0, Math.round(asked)));
  if (clip.type === "image" || !Number.isFinite(total)) return 0;
  const before = assetFramesInComp(old, fps);
  if (Math.abs(before - total) <= 1) return Math.min(last, clip.trimStart);
  if (!together) return 0;
  return Math.max(0, Math.min(clip.trimStart, Math.floor(total - used)));
}

/** A transition or fades longer than the shorter clip would break the document. */
function capTimes<T extends MediaClip>(clip: T): T {
  let next = clip;
  const d = clip.durationInFrames;
  if (next.transitionIn && next.transitionIn.durationInFrames > d) next = { ...next, transitionIn: { ...next.transitionIn, durationInFrames: d } };
  if (next.type === "audio") {
    const sum = (next.fadeIn ?? 0) + (next.fadeOut ?? 0);
    if (sum > d) {
      const fadeIn = Math.floor(((next.fadeIn ?? 0) * d) / sum);
      next = { ...next, fadeIn, fadeOut: Math.min(next.fadeOut ?? 0, d - fadeIn) };
    }
  }
  return next;
}

function withAsset(clip: MediaClip, old: Asset | undefined, asset: Asset, comp: Composition, together: boolean, start?: number): { clip: MediaClip; curveCut: boolean } {
  const type = typeWith(clip, asset.kind) as MediaClip["type"];
  // A name the user gave stays; one that was only the old file's follows the new one.
  const name = clip.name !== undefined && clip.name === old?.name ? asset.name : clip.name;
  const base = { ...clip, assetId: asset.id, ...(name === undefined ? {} : { name }) };
  // A video and an image fill the frame differently when nothing says how: what it did stays.
  if (type !== clip.type && clip.type !== "audio") (base as ImageClip).fit = fitOf(clip);
  if (type === "image") {
    const { trimStart: _t, playbackRate: _r, speedCurve: _c, volume: _v, pan: _p, sound: _s, ...rest } = base as VideoClip;
    return { clip: { ...rest, type: "image" } as ImageClip, curveCut: false };
  }
  const { kenBurns: _k, ...rest } = base as ImageClip & { assetId: string };
  const curve = curveOf(clip);
  const rate = rateOf(clip);
  const wanted = clip.durationInFrames;
  const used = curve ? speedCurveFrames(curve, wanted) : wanted * rate;
  const total = assetFramesInComp(asset, comp.fps);
  const trimStart = startIn(clip, old, total, used, comp.fps, together, start);
  let next = { ...rest, type, trimStart } as VideoClip | AudioClip;
  if (next.sound?.gainDb !== undefined) {
    const { sound, ...plain } = next;
    next = { ...plain, ...(sound.clean ? { sound: { clean: sound.clean } } : {}) } as VideoClip | AudioClip;
  }
  let curveCut = false;
  const available = total - trimStart;
  if (used > available) {
    const durationInFrames = Math.max(1, curve ? framesWithCurve(curve, wanted, available) : Math.floor(available / rate));
    next = { ...next, durationInFrames };
    if (curve && next.type === "video") {
      // Cut at its end, like a trim: the speeds that are left stay where they were.
      curveCut = true;
      if (durationInFrames > 1) next = { ...next, speedCurve: sliceSpeedCurve(curve, 0, durationInFrames) };
      else {
        const { speedCurve: _s, ...plain } = next;
        next = plain;
      }
    }
  }
  return { clip: capTimes(next), curveCut };
}

/** The speed, to two decimals, at which what the file has left fills `frames`. */
function rateToFill(clip: Clip, asset: Asset | undefined, frames: number, fps: number): number | null {
  if (clip.type !== "video" || clip.speedCurve) return null;
  const total = assetFramesInComp(asset, fps);
  if (!Number.isFinite(total)) return null;
  // Rounded down: a hair faster and the clip would read past the end of the file.
  const rate = Math.floor(((total - clip.trimStart) / frames) * 100 + 1e-6) / 100;
  return rate >= SLOWEST_FILL ? rate : null;
}

function noteOf(before: MediaClip, after: MediaClip, old: Asset | undefined, asset: Asset, comp: Composition, track: Track, curveCut: boolean, together: ReadonlySet<string>): ReplaceNote {
  const missingFrames = before.durationInFrames - after.durationInFrames;
  const fit = after.type === "audio" ? "fill" : fitOf(after);
  const now = fit === "fill" ? null : shapeOf(asset, comp);
  const had = shapeOf(old, comp);
  const sound = before.type === "video" && before.volume !== 0;
  const lost: ReplaceNote["lost"] = [];
  if (after.type === "image" && before.type === "video") {
    if (sound) lost.push("sound");
    if (before.speedCurve || rateOf(before) !== 1) lost.push("speed");
  }
  if (after.type === "video" && before.type === "image" && before.kenBurns) lost.push("zoom");
  const others = comp.tracks.flatMap((t) => t.clips).filter((c) => c.id !== before.id);
  return {
    clipId: before.id,
    wantedFrames: before.durationInFrames,
    missingFrames,
    fillRate: missingFrames > 0 ? rateToFill(after, asset, before.durationInFrames, comp.fps) : null,
    canClose: missingFrames > 0 && track.clips.some((c) => c.from >= clipEnd(before)),
    // Only when this change did it: a file that already had another shape is how the user wants it.
    shape: now && now.alike < SAME_SHAPE && !(had && had.alike < SAME_SHAPE) ? { fills: fit === "cover", at: now.narrower === (fit === "cover") ? "top-bottom" : "sides" } : null,
    curveCut,
    lost,
    oldSound: others.filter((c) => c.type === "audio" && inSync(before, c) && !together.has(c.id)).map((c) => c.id),
    covers: contentFields(after).covers,
    leveled: after.type !== "image" && before.type !== "image" && before.sound?.gainDb !== undefined,
    oldCaptions: before.type !== "image" && others.some((c) => c.type === "captions" && c.from === before.from && c.durationInFrames === before.durationInFrames),
  };
}

/**
 * Puts `asset` (already among the timeline's) in the place of these clips' files. Clips that can't
 * take it (locked, another kind of clip) are left as they are and have no note.
 */
export function replaceClips(tl: Timeline, compId: string, clipIds: Iterable<string>, assetId: string, opts: ReplaceOptions = {}): ReplaceResult {
  const comp = getComposition(tl, compId);
  const asset = tl.assets.find((a) => a.id === assetId);
  if (!comp || !asset) return { timeline: tl, notes: [] };
  const wanted = new Set(clipIds);
  const notes: ReplaceNote[] = [];
  const tracks = comp.tracks.map((track) => {
    let changed = false;
    const clips = track.clips.map((clip) => {
      if (!wanted.has(clip.id) || !isMediaClip(clip) || !canReplace(track, clip, asset.kind) || (clip.assetId === assetId && opts.start === undefined)) return clip;
      const old = tl.assets.find((a) => a.id === clip.assetId);
      const done = withAsset(clip, old, asset, comp, wanted.size > 1, opts.start);
      notes.push(noteOf(clip, done.clip, old, asset, comp, track, done.curveCut, wanted));
      changed = true;
      return done.clip;
    });
    return changed ? { ...track, clips } : track;
  });
  if (notes.length === 0) return { timeline: tl, notes };
  return { timeline: withTracks(tl, comp, tracks), notes };
}

function withTracks(tl: Timeline, comp: Composition, tracks: Track[]): Timeline {
  return { ...tl, compositions: tl.compositions.map((c) => (c === comp ? { ...c, tracks } : c)) };
}

/** The other clips of the composition with the same file that could change with this one. */
export function clipsWithSameFile(comp: Composition, clipId: string): string[] {
  const loc = locateClip(comp, clipId);
  if (!loc || !isMediaClip(loc.clip)) return [];
  const { assetId } = loc.clip;
  return comp.tracks.flatMap((t) => (t.locked ? [] : t.clips.filter((c) => c.id !== clipId && isMediaClip(c) && c.assetId === assetId).map((c) => c.id)));
}

/** Slows the clip down so it fills `frames` again. The same document when it can't: it has a
 *  curve, it would be too slow, or something took the place. */
export function slowToFill(tl: Timeline, compId: string, clipId: string, frames: number): Timeline {
  const comp = getComposition(tl, compId);
  const loc = comp && locateClip(comp, clipId);
  if (!comp || !loc || loc.track.locked || loc.clip.type !== "video" || frames <= loc.clip.durationInFrames) return tl;
  const { clip, track } = loc;
  const rate = rateToFill(clip, tl.assets.find((a) => a.id === (clip as VideoClip).assetId), frames, comp.fps);
  if (rate === null || !fitsInTrack(track, clip.from, frames, new Set([clipId]))) return tl;
  const { playbackRate: _r, ...rest } = clip as VideoClip;
  const slowed: Clip = { ...rest, durationInFrames: frames, ...(rate === 1 ? {} : { playbackRate: rate }) };
  return withTracks(tl, comp, comp.tracks.map((t) => (t === track ? { ...t, clips: t.clips.map((c) => (c.id === clipId ? slowed : c)) } : t)));
}

/** Moves the later clips of the track left over the `missing` frames the clip lost, as deleting
 *  with "close the gap" does: only that track, never more than the gap there is. */
export function closeGapAfter(tl: Timeline, compId: string, clipId: string, missing: number): Timeline {
  const comp = getComposition(tl, compId);
  const loc = comp && locateClip(comp, clipId);
  if (!comp || !loc || loc.track.locked) return tl;
  const end = clipEnd(loc.clip);
  const next = loc.track.clips[loc.clipIndex + 1];
  const by = next ? Math.min(Math.round(missing), next.from - end) : 0;
  if (by <= 0) return tl;
  return withTracks(tl, comp, comp.tracks.map((t) => (t === loc.track ? { ...t, clips: t.clips.map((c) => (c.from >= end ? { ...c, from: c.from - by } : c)) } : t)));
}
