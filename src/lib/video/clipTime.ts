import { clipEnd, speedAtFrame, type AudioClip, type Caption, type CaptionsClip, type Clip, type Composition, type VideoClip } from "./timelineSchema";

/** What a clip's speed does to time: from a moment of the clip to the moment of its file heard then (from
 *  where the clip starts reading it), and back. Both go on past the clip's end at its last speed. */
export interface ClipTime {
  /** How much of the file the clip plays. */
  sourceMs: number;
  toSourceMs: (clipMs: number) => number;
  toClipMs: (sourceMs: number) => number;
}

export function clipTime(clip: VideoClip | AudioClip, fps: number): ClipTime {
  const perFrame = 1000 / fps;
  const frames = clip.durationInFrames;
  const curve = clip.type === "video" ? clip.speedCurve : undefined;
  if (!curve?.points.length) {
    const rate = clip.type === "video" ? clip.playbackRate ?? 1 : 1;
    return { sourceMs: frames * perFrame * rate, toSourceMs: (ms) => ms * rate, toClipMs: (ms) => ms / rate };
  }
  // played[f]: the file heard before frame f, by the same sum the player seeks with.
  const played = [0];
  for (let f = 0; f < frames; f++) played.push(played[f] + speedAtFrame(curve.points, f) * perFrame);
  const total = played[frames];
  const last = speedAtFrame(curve.points, frames);
  return {
    sourceMs: total,
    toSourceMs: (ms) => {
      const at = ms / perFrame;
      if (at >= frames) return total + (ms - frames * perFrame) * last;
      const f = Math.max(0, Math.floor(at));
      return played[f] + (played[f + 1] - played[f]) * (at - f);
    },
    toClipMs: (ms) => {
      if (ms >= total) return frames * perFrame + (ms - total) / last;
      let lo = 0;
      let hi = frames;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (played[mid] <= ms) lo = mid;
        else hi = mid;
      }
      return (lo + Math.max(0, (ms - played[lo]) / (played[hi] - played[lo] || 1))) * perFrame;
    },
  };
}

const sameSpeed = (a: VideoClip, b: VideoClip) => (a.playbackRate ?? 1) === (b.playbackRate ?? 1) && JSON.stringify(a.speedCurve) === JSON.stringify(b.speedCurve);

/** The captions made over a video clip keep to its words when its speed changes: the ones that cover that
 *  clip exactly, on any unlocked track, in every language. `moved` is how far the clips after it went on
 *  its own track; the ones after its captions go with them. Words pushed past the end stay in the clip,
 *  so going back to the old speed brings them back. */
export function captionsFollowSpeed(comp: Composition, before: Clip, after: Clip, moved = 0): Composition {
  if (before.type !== "video" || after.type !== "video" || sameSpeed(before, after)) return comp;
  const old = clipTime(before, comp.fps);
  const now = clipTime(after, comp.fps);
  const at = (c: Caption): Caption => {
    const to = (ms: number) => Math.max(0, now.toClipMs(old.toSourceMs(ms)));
    const startMs = to(c.startMs);
    return { ...c, startMs, endMs: Math.max(startMs, to(c.endMs)), ...(c.timestampMs !== undefined ? { timestampMs: to(c.timestampMs) } : {}) };
  };
  let changed = false;
  const tracks = comp.tracks.map((track) => {
    if (track.locked) return track;
    const index = track.clips.findIndex((c) => c.type === "captions" && Math.abs(c.from - before.from) <= 1 && Math.abs(clipEnd(c) - clipEnd(before)) <= 1);
    if (index < 0) return track;
    changed = true;
    const own = track.clips[index] as CaptionsClip;
    const rest = moved ? track.clips.map((c, i) => (i > index ? { ...c, from: Math.max(0, c.from + moved) } : c)) : track.clips;
    const room = (rest[index + 1]?.from ?? Infinity) - after.from;
    const captions: CaptionsClip = {
      ...own,
      from: after.from,
      durationInFrames: Math.max(1, Math.min(after.durationInFrames, room)),
      captions: own.captions.map(at),
      ...(own.second ? { second: { ...own.second, captions: own.second.captions.map(at) } } : {}),
    };
    return { ...track, clips: rest.map((c, i) => (i === index ? captions : c)) };
  });
  return changed ? { ...comp, tracks } : comp;
}
