import { invoke } from "@/lib/ipc";

// What the start-up waits for before the window is drawn, each with when it began and ended. The
// `[startup]` line (perfWatch.ts) says how long it all took; this one, what it was waiting for.

export interface StartupStep {
  name: string;
  from: number;
  to: number;
}

const steps: StartupStep[] = [];

/** Notes how long `work` takes and hands back that same promise: what waits for it isn't changed. */
export function startupStep<T>(name: string, work: Promise<T>): Promise<T> {
  const from = performance.now();
  const done = () => void steps.push({ name, from, to: performance.now() });
  work.then(done, done);
  return work;
}

/** The line for the log, in the order they began. On the page's clock, in ms. */
export const describeSteps = (list: readonly StartupStep[]): string =>
  `[startup] before drawing: ${[...list].sort((a, b) => a.from - b.from).map((s) => `${s.name} ${Math.round(s.from)}-${Math.round(s.to)}`).join(", ")} (ms since the page opened)`;

/** Writes it once, when everything the first drawing waits for is there. */
export function logStartupSteps(): void {
  if (!steps.length) return;
  void invoke("nyxs_log_frontend", { level: "info", message: describeSteps(steps) }).catch(() => undefined);
}
