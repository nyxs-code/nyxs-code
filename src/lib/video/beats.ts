// The beats of a song on the timeline. They are found once per file, in seconds of it
// (src-tauri/src/video/beats.rs); where they fall is worked out from the clip, so they stay right when
// it moves, is trimmed or plays at another speed.

import { isMusic } from "@/components/video/timeline/geometry";
import { clipTime } from "./clipTime";
import { clipEnd, type AudioClip, type Clip, type ClipBeats, type Composition, type VideoClip } from "./timelineSchema";

export type SongClip = AudioClip | VideoClip;

/** What was heard in a file. */
export interface SongBeats {
  bpm: number;
  /** Beats in each bar. */
  meter: number;
  /** Seconds of the file. */
  beats: number[];
  /** Each beat's place in its bar; 0 is the strong one. */
  places: number[];
  /** Whether there is a rhythm to cut to. */
  clear: boolean;
  /** Found by the downloaded network, or by the app's own ear. */
  by: "network" | "ear";
}

export interface Beat {
  /** Of the composition, not whole. */
  frame: number;
  strong: boolean;
  /** Counted from a strong beat, so `count % 4 === 0` is one of every four. */
  count: number;
}

interface Counted {
  times: number[];
  counts: number[];
  meter: number;
}

const counted = new WeakMap<SongBeats, Map<string, Counted>>();

/** The song's beats as the user counts them: at half or twice the tempo, and with another strong one. */
function countBeats(song: SongBeats, how: ClipBeats): Counted {
  const key = `${how.tempo ?? 1} ${how.strong ?? 0}`;
  const known = counted.get(song) ?? new Map<string, Counted>();
  counted.set(song, known);
  const hit = known.get(key);
  if (hit) return hit;
  const { meter } = song;
  let times = song.beats;
  let counts: number[] = [];
  song.places.forEach((place, i) => {
    const before = counts[i - 1];
    // A bar cut short starts the next one anyway: the strong beats stay strong.
    counts.push(before === undefined ? place : place === 0 && before % meter !== meter - 1 ? (Math.floor(before / meter) + 1) * meter : before + 1);
  });
  if (how.tempo === 0.5) {
    const kept = times.map((_, i) => i).filter((i) => counts[i] % 2 === 0);
    times = kept.map((i) => times[i]);
    counts = kept.map((i) => counts[i] / 2);
  } else if (how.tempo === 2) {
    const twice: number[] = [];
    const twiceCounts: number[] = [];
    times.forEach((t, i) => {
      twice.push(t);
      twiceCounts.push(counts[i] * 2);
      const next = times[i + 1];
      if (next === undefined) return;
      twice.push((t + next) / 2);
      twiceCounts.push(counts[i] * 2 + 1);
    });
    times = twice;
    counts = twiceCounts;
  }
  const out = { times, counts: counts.map((c) => c - (how.strong ?? 0)), meter };
  known.set(key, out);
  return out;
}

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** The beats heard while a clip plays, in the frames of its composition. */
export function beatsOfClip(clip: SongClip, song: SongBeats, fps: number): Beat[] {
  const { times, counts, meter } = countBeats(song, clip.beats ?? {});
  const time = clipTime(clip, fps);
  const from = (clip.trimStart / fps) * 1000;
  const end = clipEnd(clip);
  const out: Beat[] = [];
  for (let i = 0; i < times.length; i++) {
    const ms = times[i] * 1000 - from;
    if (ms < -1) continue;
    const frame = clip.from + (time.toClipMs(Math.max(0, ms)) * fps) / 1000;
    if (frame > end) break;
    out.push({ frame, strong: mod(counts[i], meter) === 0, count: counts[i] });
  }
  return out;
}

export function tempoOf(song: SongBeats, how: ClipBeats | undefined): number {
  return Math.round(song.bpm * (how?.tempo ?? 1));
}

/** Marks closer than this are a smudge. */
const MIN_GAP_PX = 7;

/** The beats that can be told apart at a zoom: all of them, then only the strong ones, then none. */
export function beatsThatFit(beats: Beat[], zoom: number): Beat[] {
  const fit = (list: Beat[]) => list.length < 2 || ((list[list.length - 1].frame - list[0].frame) / (list.length - 1)) * zoom >= MIN_GAP_PX;
  if (fit(beats)) return beats;
  const strong = beats.filter((b) => b.strong);
  return fit(strong) ? strong : [];
}

export function isSongClip(clip: Clip): clip is SongClip {
  return clip.type === "audio" || clip.type === "video";
}

/** The song a cut goes by: the chosen sound, else the one already with its beats, else the music bed,
 *  else the longest sound. Null without any. */
export function songOf(comp: Composition, selected: readonly string[]): SongClip | null {
  const all = comp.tracks.flatMap((t) => t.clips);
  const sounds = all.filter((c): c is AudioClip => c.type === "audio" && c.volume !== 0);
  const longest = [...sounds].sort((a, b) => b.durationInFrames - a.durationInFrames)[0];
  return sounds.find((c) => selected.includes(c.id)) ?? all.filter(isSongClip).find((c) => c.beats) ?? sounds.find(isMusic) ?? longest ?? null;
}
