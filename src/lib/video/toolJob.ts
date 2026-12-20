// A slow job of the backend, from the editor: one id for all its calls, its progress, and a signal that
// stops it.

import { cancelTool, onToolProgress } from "./videoApi";

export class JobCancelled extends Error {
  constructor() {
    super("Cancelled.");
    this.name = "JobCancelled";
  }
}

/** The stage of a job that waits for another one's turn to end (`STAGE` in src-tauri/src/video/turns.rs). */
export const IN_LINE = "waiting in line";

let seq = 0;

/** Runs `run` under one job id. `check` throws once the signal stopped it, to call between two steps. */
export async function toolJob<T>(signal: AbortSignal | undefined, tell: ((stage: string, progress: number | null) => void) | undefined, run: (jobId: string, check: () => void) => Promise<T>): Promise<T> {
  const jobId = `job-${Date.now().toString(36)}-${++seq}`;
  const check = () => {
    if (signal?.aborted) throw new JobCancelled();
  };
  check();
  const off = tell
    ? await onToolProgress((p) => {
        if (p.jobId === jobId) tell(p.stage, p.progress ?? null);
      }).catch(() => () => undefined)
    : () => undefined;
  const stop = () => void cancelTool(jobId).catch(() => undefined);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const done = await run(jobId, check);
    check();
    return done;
  } catch (e) {
    check();
    throw e;
  } finally {
    signal?.removeEventListener("abort", stop);
    off();
  }
}
