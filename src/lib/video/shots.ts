import { clipTime } from "./clipTime";
import { splitClip } from "./timelineOps";
import { clipEnd, type Timeline, type VideoClip } from "./timelineSchema";
import { toolJob } from "./toolJob";
import { findShots, type ShotTimes } from "./videoApi";

/** Separating a clip into the shots of its footage, for the clip's menu and the agent's `split_shots`. */

/** The stretch of its file a clip plays, in seconds. */
export function playedSeconds(clip: VideoClip, fps: number): { from: number; to: number } {
  const from = clip.trimStart / fps;
  return { from, to: from + clipTime(clip, fps).sourceMs / 1000 };
}

/** Looks for the shots of what a clip plays; what was looked at before is answered at once. */
export function shotsOfClip(workspace: string, slug: string, clip: VideoClip, fps: number, opts: { signal?: AbortSignal; onProgress?: (stage: string, progress: number | null) => void } = {}): Promise<ShotTimes> {
  const { from, to } = playedSeconds(clip, fps);
  return toolJob(opts.signal, opts.onProgress, (jobId) => findShots(workspace, slug, clip.assetId, from, to, jobId));
}

/** The frames of the composition where a new shot starts inside the clip. */
export function shotFrames(clip: VideoClip, fps: number, shots: ShotTimes, fades: boolean): number[] {
  const time = clipTime(clip, fps);
  const start = (clip.trimStart * 1000) / fps;
  const frames = [...shots.cuts, ...(fades ? shots.fades : [])].map((secs) => {
    const at = (time.toClipMs(secs * 1000 - start) * fps) / 1000;
    // The first frame that already shows the new shot: one before would leave a flash of the last one.
    return clip.from + Math.ceil(at - 1e-3);
  });
  return [...new Set(frames)].filter((f) => f > clip.from && f < clipEnd(clip)).sort((a, b) => a - b);
}

/** Cuts the clip at those frames. Nothing else moves: its detached sound, the titles and the captions stay
 *  where they are. `clipIds` are the pieces, in order. */
export function splitIntoShots(tl: Timeline, compId: string, clipId: string, frames: readonly number[]): { timeline: Timeline; clipIds: string[] } {
  const clipIds = [clipId];
  let timeline = tl;
  for (const frame of [...frames].sort((a, b) => a - b)) {
    const cut = splitClip(timeline, compId, clipIds[clipIds.length - 1], frame);
    if (!cut.newClipId) continue;
    timeline = cut.timeline;
    clipIds.push(cut.newClipId);
  }
  return { timeline, clipIds };
}
