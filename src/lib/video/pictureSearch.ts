import { toolJob } from "./toolJob";
import { findPictures, lookAtFootage, type PictureMoment } from "./videoApi";

/** Searching the footage by what is seen in it, on this computer. */

/** What looks at the pictures isn't on this computer yet. It's only downloaded once the user knows what it weighs. */
export class EyesNeedDownload extends Error {
  readonly mb: number;
  constructor(mb: number) {
    super(`What looks at the pictures isn't on this computer (${mb} MB to download).`);
    this.name = "EyesNeedDownload";
    this.mb = mb;
  }
}

export interface LookOptions {
  /** The user knows what the first download weighs. */
  download?: boolean;
  signal?: AbortSignal;
  onProgress?: (stage: string, progress: number | null) => void;
}

const needsDownload = (e: unknown): never => {
  const mb = /pictures isn't on this computer \((\d+) MB/.exec(e instanceof Error ? e.message : String(e))?.[1];
  throw mb ? new EyesNeedDownload(Number(mb)) : e;
};

/** Looks at the files nobody looked at yet, and answers the ones that couldn't be read. */
export const look = (workspace: string, slug: string, o: LookOptions = {}): Promise<{ id: string; error: string }[]> =>
  toolJob(o.signal, o.onProgress, (jobId) => lookAtFootage(workspace, slug, jobId, o.download ?? false))
    .then((r) => r.failed ?? [])
    .catch(needsDownload);

export const alike = (workspace: string, slug: string, words: string, signal?: AbortSignal): Promise<PictureMoment[]> =>
  toolJob(signal, undefined, (jobId) => findPictures(workspace, slug, words, jobId)).catch(needsDownload);

/** Minutes looking takes, for so many seconds of footage (measured: 1,305 s in 120, with four threads). */
export function lookMinutes(seconds: number, cores = navigator.hardwareConcurrency || 4): number {
  const threads = Math.max(1, Math.min(4, Math.floor(cores / 3)));
  return Math.max(1, Math.round((seconds * 0.092 * (4 / threads)) / 60));
}
