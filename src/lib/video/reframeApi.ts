import { invoke } from "@/lib/ipc";
import type { ReframeAnalysis } from "./reframe";
import { findShots } from "./videoApi";

/** Where the faces are in an asset, between two times, sampled at `fps`: the detector behind the
 *  editor's 9:16 dialog and the agent's `reframe`. Progress arrives as `video-tool-progress`. */
export interface ReframeDetectRequest {
  assetId: string;
  fromMs: number;
  toMs: number;
  fps: number;
}

export const detectFaces = (workspace: string, slug: string, request: ReframeDetectRequest, jobId: string) =>
  invoke<ReframeAnalysis>("video_reframe_detect", { workspace, slug, request, jobId });

const cutsJob = (jobId: string) => `${jobId}-cuts`;

/** Where the faces are and where the footage changes shot, for the camera to frame each one on its own.
 *  Without the cuts (they couldn't be looked for) it goes by the faces. */
export async function lookForFaces(workspace: string, slug: string, request: ReframeDetectRequest, jobId: string): Promise<ReframeAnalysis> {
  const cuts = findShots(workspace, slug, request.assetId, request.fromMs / 1000, request.toMs / 1000, cutsJob(jobId)).catch(() => null);
  const analysis = await detectFaces(workspace, slug, request, jobId).catch((e: unknown) => {
    void cancelReframe(cutsJob(jobId)).catch(() => undefined);
    throw e;
  });
  const shots = analysis && (await cuts);
  return shots ? { ...analysis, cuts: [...shots.cuts, ...shots.fades].map((secs) => secs * 1000).sort((a, b) => a - b) } : analysis;
}

/** Stops a running detection (and its model download). */
export async function cancelReframe(jobId: string): Promise<void> {
  await Promise.all([jobId, cutsJob(jobId)].map((id) => invoke<void>("video_tool_cancel", { jobId: id })));
}
