import { clipTime } from "./clipTime";
import type { Asset, Composition, VideoClip } from "./timelineSchema";
import { assetFrame, importMedia, still } from "./videoApi";

/**
 * The picture a video clip shows at `frame`, as a file of the project, for `timelineOps.freezeFrame` to
 * hold: the clip menu, the inspector and the agent's `freeze_frame` all take it here. It's the frame of
 * the clip's own file: one of the composition would have the titles and the captions painted in, and the
 * clip's crop and effects put on twice. Only a file no frame can be read from falls back to it.
 */
export async function heldPicture(workspace: string, slug: string, comp: Composition, clip: VideoClip, frame: number, beforeStill?: () => Promise<void>): Promise<Asset | null> {
  const fromStart = clipTime(clip, comp.fps).toSourceMs(((frame - clip.from) * 1000) / comp.fps);
  const secs = clip.trimStart / comp.fps + fromStart / 1000;
  const path = await assetFrame(workspace, slug, clip.assetId, secs).catch(async () => {
    await beforeStill?.();
    return still(workspace, slug, comp.id, frame, `${clip.id}-hold-${frame}`);
  });
  const [image] = await importMedia(workspace, slug, [path]);
  return image ?? null;
}
