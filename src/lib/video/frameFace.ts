import { focusFrom, type FrameFocus } from "./frameEdits";
import { detectFaces } from "./reframeApi";
import type { VideoClip } from "./timelineSchema";

/** How much of a clip is looked at for its face, around the playhead, and how often. */
const LOOK = { secs: 1.5, fps: 4 };

/** The face of a video clip near a frame of the composition, or undefined without one. */
export async function findFace(workspace: string, slug: string, clip: VideoClip, fps: number, playhead: number, jobId: string): Promise<FrameFocus | undefined> {
  const rate = clip.playbackRate ?? 1;
  const at = Math.min(Math.max(playhead - clip.from, 0), clip.durationInFrames - 1);
  const start = (clip.trimStart / fps) * 1000;
  const end = start + ((clip.durationInFrames * rate) / fps) * 1000;
  const here = start + ((at * rate) / fps) * 1000;
  const fromMs = Math.max(start, Math.min(here - (LOOK.secs * 1000) / 2, end - LOOK.secs * 1000));
  return focusFrom(await detectFaces(workspace, slug, { assetId: clip.assetId, fromMs, toMs: Math.min(end, fromMs + LOOK.secs * 1000), fps: LOOK.fps }, jobId));
}
