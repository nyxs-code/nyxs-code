import { useEffect } from "react";
import { isRenderActive, useRenderJobs, type RenderJob } from "@/components/video/render/renderJobs";
import { isRecording, useRecorder } from "@/lib/video/recorder";
import { setJobCount } from "@/lib/workGuard";

/** Until its file is leveled and where Settings sends it, an export isn't over. */
const unfinished = (job: RenderJob) => isRenderActive(job) || !!job.leveling || (!!job.delivered && !job.arrived);

/** Tells what closing or updating the app asks about first (WorkGuard) how many videos are being
 *  exported, in whichever project, or recorded. Mount it once. */
export function useVideoJobs(): void {
  const exporting = useRenderJobs().filter(unfinished).length;
  const recording = isRecording(useRecorder());
  const jobs = exporting + (recording ? 1 : 0);
  useEffect(() => setJobCount(jobs), [jobs]);
}
