// Cutting to the rhythm: the chosen clips of a track end and start on beats of a song. Each one keeps
// where its footage starts and gives or takes at its end; what goes with a clip follows it.

import { isMusic } from "@/components/video/timeline/geometry";
import type { Beat } from "./beats";
import { assetFramesInComp, getComposition, inSync, sliceSpeedCurve } from "./timelineOps";
import { clipEnd, speedCurveFrames, type Clip, type Composition, type Timeline, type Track } from "./timelineSchema";

export interface BeatCut {
  timeline: Timeline;
  /** The clips that were laid out, in order. */
  clipIds: string[];
  /** The ones without footage for the beats asked: they last the beats they can. */
  short: string[];
  /** The ones the song didn't reach: they keep their length. */
  past: string[];
  /** What was over the clips and can't follow them, because it goes over several or there is no room. */
  stays: { id: string; name: string }[];
  /** Where the picture ends when the song or the video goes on after it, in frames; null when none does. */
  ends: { picture: number; video: number } | null;
}

export type BeatCutProblem = "no-clips" | "locked" | "no-beats";

/** The clips a cut lays out: the ones between the first and the last chosen on their track, so nothing
 *  is left in between; with none chosen, the track with the most footage. */
export function clipsToCut(comp: Composition, selected: readonly string[], songId: string): { track: Track; clips: Clip[] } | null {
  const visual = (c: Clip) => c.id !== songId && c.type !== "audio" && c.type !== "captions" && c.type !== "text";
  const best = (list: { track: Track; count: number }[]) => list.filter((x) => x.count > 0).sort((a, b) => b.count - a.count)[0]?.track;
  const chosen = best(comp.tracks.map((track) => ({ track, count: track.clips.filter((c) => visual(c) && selected.includes(c.id)).length })));
  const track = chosen ?? best(comp.tracks.filter((t) => t.kind === "video" && !t.locked).map((t) => ({ track: t, count: t.clips.filter(visual).length })));
  if (!track) return null;
  const list = track.clips.filter(visual);
  if (!chosen) return { track, clips: list };
  const picked = list.map((c) => selected.includes(c.id));
  return { track, clips: list.slice(picked.indexOf(true), picked.lastIndexOf(true) + 1) };
}

/** The beats between cuts to choose from, by the beats of a bar. */
export function beatSteps(meter: number): number[] {
  return meter === 3 ? [1, 3, 6, 12] : [1, 2, 4, 8, 16];
}

/** The one of them closest to what the clips last now, so a montage keeps more or less its length. */
export function nearestStep(clips: readonly Clip[], beats: readonly Beat[], meter: number): number {
  if (!clips.length || beats.length < 2) return meter;
  const gap = (beats[beats.length - 1].frame - beats[0].frame) / (beats.length - 1);
  const now = clips.reduce((sum, c) => sum + c.durationInFrames, 0) / clips.length / gap;
  // By ratio: half as long is as far as twice as long.
  const far = (step: number) => Math.abs(Math.log(step / now));
  return beatSteps(meter).reduce((best, step) => (far(step) < far(best) ? step : best));
}

/** The frames a clip can last from where its footage starts. */
function longest(tl: Timeline, comp: Composition, clip: Clip): number {
  if (clip.type !== "video" && clip.type !== "audio") return Infinity;
  const left = assetFramesInComp(tl.assets.find((a) => a.id === clip.assetId), comp.fps) - clip.trimStart;
  if (!Number.isFinite(left)) return Infinity;
  if (clip.type === "audio") return Math.floor(left);
  if (!clip.speedCurve) return Math.floor(left / (clip.playbackRate ?? 1));
  // Past its end a curve goes on at its last speed.
  const now = speedCurveFrames(clip.speedCurve, clip.durationInFrames);
  const last = clip.speedCurve.points[clip.speedCurve.points.length - 1].speed;
  return clip.durationInFrames + Math.floor(Math.max(0, left - now) / last);
}

/** The clip at another place and length, its footage starting where it did. */
function laid(clip: Clip, from: number, frames: number): Clip {
  const next = { ...clip, from, durationInFrames: frames } as Clip;
  if (next.type === "video" && next.speedCurve && frames < clip.durationInFrames) next.speedCurve = sliceSpeedCurve(next.speedCurve, 0, frames);
  if (next.transitionIn && next.transitionIn.durationInFrames > frames) next.transitionIn = { ...next.transitionIn, durationInFrames: frames };
  if (next.type === "audio") {
    // Fades can't be longer than what is left of the clip.
    if (next.fadeIn) next.fadeIn = Math.min(next.fadeIn, frames);
    if (next.fadeOut) next.fadeOut = Math.min(next.fadeOut, frames - (next.fadeIn ?? 0));
  }
  return next;
}

/** The places of `clips` on the beats: each ends on the next one of every `every`, and the first stays. */
function layOut(tl: Timeline, comp: Composition, clips: Clip[], beats: Beat[], every: number): Pick<BeatCut, "short" | "past"> & { spans: Map<string, [number, number]> } {
  const frames = beats.map((b) => Math.round(b.frame));
  const grid = frames.filter((_, i) => ((beats[i].count % every) + every) % every === 0);
  const usual = grid.length > 1 ? (grid[grid.length - 1] - grid[0]) / (grid.length - 1) : 0;
  const spans = new Map<string, [number, number]>();
  const short: string[] = [];
  const past: string[] = [];
  let at = clips[0].from;
  for (const clip of clips) {
    const most = longest(tl, comp, clip);
    // Half a step at least: a sliver before the next beat isn't a shot.
    const target = grid.find((f) => f - at >= usual * 0.5 && f > at);
    let end: number;
    if (target === undefined) {
      past.push(clip.id);
      end = at + Math.min(most, clip.durationInFrames);
    } else if (target - at <= most) {
      end = target;
    } else {
      short.push(clip.id);
      const fit = frames.filter((f) => f > at && f - at <= most);
      end = fit.length ? fit[fit.length - 1] : at + most;
    }
    spans.set(clip.id, [at, Math.max(at + 1, end)]);
    at = Math.max(at + 1, end);
  }
  return { spans, short, past };
}

const NEAR = 1;

/**
 * `clipIds` (clips that follow one another on a track) laid out on the beats of a song. What lies over one
 * of them moves with it: its detached sound, the titles and captions that start and end with it or
 * inside it. The rest of the track keeps its distance, and takes along what is over it. The song and
 * whatever goes over several clips stay.
 */
export function cutToBeats(tl: Timeline, compId: string, opts: { clipIds: readonly string[]; songId: string; beats: Beat[]; every: number }): BeatCut | BeatCutProblem {
  const comp = getComposition(tl, compId);
  const track = comp?.tracks.find((t) => t.clips.some((c) => opts.clipIds.includes(c.id)));
  const clips = track?.clips.filter((c) => opts.clipIds.includes(c.id)) ?? [];
  if (!comp || !track || !clips.length) return "no-clips";
  if (track.locked) return "locked";
  if (opts.beats.length < 2) return "no-beats";
  const { spans, short, past } = layOut(tl, comp, clips, opts.beats, opts.every);

  // Where every clip of the track goes, the ones after the last keeping their distance.
  const lastId = clips[clips.length - 1].id;
  const oldEnd = clipEnd(clips[clips.length - 1]);
  const moved = spans.get(lastId)![1] - oldEnd;
  const place = new Map<string, [number, number]>(spans);
  for (const c of track.clips) if (!spans.has(c.id) && c.from >= oldEnd) place.set(c.id, [c.from + moved, clipEnd(c) + moved]);

  const changed = [...place].filter(([id, [a, z]]) => {
    const c = track.clips.find((x) => x.id === id)!;
    return c.from !== a || clipEnd(c) !== z;
  });
  const owners = changed.map(([id, span]) => ({ clip: track.clips.find((c) => c.id === id)!, span }));
  const over = (x: Clip) => owners.filter(({ clip }) => x.from < clipEnd(clip) && clipEnd(x) > clip.from);

  const stays: BeatCut["stays"] = [];
  const stay = (x: Clip, from: Composition) => {
    const asset = "assetId" in x ? tl.assets.find((a) => a.id === x.assetId)?.name : undefined;
    const text = x.type === "text" ? x.text.replace(/\s+/g, " ").slice(0, 40) : undefined;
    const name = x.name ?? text ?? asset ?? from.tracks.find((t) => t.clips.includes(x))?.name ?? x.id;
    stays.push({ id: x.id, name });
  };

  /** Where something over the clips goes with its own; null when it has none to go with. */
  const follow = (x: Clip): Clip | null => {
    const owner = owners.find(({ clip }) => x.from >= clip.from - NEAR && clipEnd(x) <= clipEnd(clip) + NEAR);
    if (!owner) return null;
    const { clip, span: [a, z] } = owner;
    const whole = Math.abs(x.from - clip.from) <= NEAR && Math.abs(clipEnd(x) - clipEnd(clip)) <= NEAR;
    const from = a + (whole ? 0 : Math.max(0, x.from - clip.from));
    // A sound of its own rings to its end; a picture or a title ends with its clip.
    const own = x.type === "audio" && !inSync(x, clip);
    const wanted = own ? x.durationInFrames : whole || inSync(x, clip) ? z - from : Math.min(z - from, x.durationInFrames);
    const end = from + Math.min(wanted, longest(tl, comp, x));
    return end > from ? laid(x, from, end - from) : null;
  };

  const tracks = comp.tracks.map((t): Track => {
    if (t === track) {
      return { ...t, clips: t.clips.map((c) => (place.has(c.id) ? laid(c, place.get(c.id)![0], place.get(c.id)![1] - place.get(c.id)![0]) : c)) };
    }
    const touched = t.clips.filter((x) => x.id !== opts.songId && !isMusic(x) && over(x).length > 0);
    if (!touched.length) return t;
    if (t.locked) {
      touched.forEach((x) => stay(x, comp));
      return t;
    }
    const gone = new Map(touched.map((x) => [x.id, follow(x)]));
    const next = t.clips.map((x) => gone.get(x.id) ?? x).sort((a, b) => a.from - b.from);
    // No room for all of them where they'd go: the track stays as it was, whole.
    const fits = next.every((x, i) => i === 0 || clipEnd(next[i - 1]) <= x.from);
    for (const x of touched) if (!fits || !gone.get(x.id)) stay(x, comp);
    return fits ? { ...t, clips: next } : t;
  });
  const end = Math.max(...tracks.flatMap((t) => t.clips.map(clipEnd)));
  const next: Composition = { ...comp, tracks, durationInFrames: Math.max(comp.durationInFrames, end) };
  const pictures = tracks.filter((t) => !t.hidden).flatMap((t) => t.clips.filter((c) => c.type !== "audio" && c.type !== "captions" && c.type !== "text"));
  const picture = Math.max(0, ...pictures.map(clipEnd));
  const song = comp.tracks.flatMap((t) => t.clips).find((c) => c.id === opts.songId);
  const video = Math.max(next.durationInFrames, song ? clipEnd(song) : 0);
  // Less than a second can't be told from how a video fades out.
  const ends = video - picture >= comp.fps ? { picture, video } : null;
  return { timeline: { ...tl, compositions: tl.compositions.map((c) => (c === comp ? next : c)) }, clipIds: clips.map((c) => c.id), short, past, stays, ends };
}
