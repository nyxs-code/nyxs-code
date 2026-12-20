import { loadAudio, SAMPLE_RATE } from "./captions";
import { clipTime } from "./clipTime";
import { clipEnd, type AudioClip, type Composition, type Timeline, type VideoClip } from "./timelineSchema";
import { pausesOf, type Range } from "./wordAlign";

/** Longer than this, a file's words are timed by their length alone: reading the sound would keep the
 *  user waiting for something most styles don't show. */
const LONGEST_MS = 20 * 60_000;
/** The sound is read in pieces, so a long clip neither fills the memory nor holds the window. */
const PIECE_MS = 2 * 60_000;

/** The clips that carry the speech: the videos with sound or, without them, the audio track that plays
 *  the longest. */
function speechClips(comp: Composition): (VideoClip | AudioClip)[] {
  const heard = comp.tracks.filter((t) => !t.muted && !t.hidden);
  const videos = heard.flatMap((t) => t.clips.filter((c): c is VideoClip => c.type === "video" && c.volume !== 0));
  if (videos.length) return videos;
  const tracks = heard.map((t) => t.clips.filter((c): c is AudioClip => c.type === "audio" && c.volume !== 0));
  const length = (clips: AudioClip[]) => clips.reduce((n, c) => n + c.durationInFrames, 0);
  return tracks.reduce((best, clips) => (length(clips) > length(best) ? clips : best), []);
}

/** The pauses of the composition's speech, in ms of the composition; none when its sound is too long or
 *  can't be read, which only makes the words' times less exact. */
export async function compositionPauses(workspace: string, slug: string, tl: Timeline, comp: Composition, signal?: AbortSignal): Promise<Range[]> {
  const clips = speechClips(comp);
  const ms = (frames: number) => (frames * 1000) / comp.fps;
  if (clips.reduce((n, c) => n + clipTime(c, comp.fps).sourceMs, 0) > LONGEST_MS) return [];
  const out: Range[] = [];
  for (const clip of clips) {
    const asset = tl.assets.find((a) => a.id === clip.assetId);
    if (!asset) continue;
    const time = clipTime(clip, comp.fps);
    const base = ms(clip.from);
    const end = ms(clipEnd(clip));
    for (let at = 0; at < time.sourceMs; at += PIECE_MS) {
      signal?.throwIfAborted();
      const until = Math.min(time.sourceMs, at + PIECE_MS);
      const samples = await loadAudio(workspace, slug, asset.id, asset.src, asset.kind, ms(clip.trimStart) + at, ms(clip.trimStart) + until).catch(() => null);
      // Without sound there is nothing to learn from the rest of this clip.
      if (!samples) break;
      for (const [a, b] of pausesOf(samples, SAMPLE_RATE)) out.push([base + time.toClipMs(at + a), Math.min(end, base + time.toClipMs(at + b))]);
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}
