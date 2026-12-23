import type { VmRequestKind, VmResult } from "./vm";

export type ToSandbox = { t: "run"; code: string } | { t: "settle"; id: number; ok: boolean; value: unknown };
export type FromSandbox = { t: "request"; id: number; kind: VmRequestKind; name: string; args: unknown } | { t: "result"; result: VmResult };

/** What a script's requests are answered with; what it throws reaches the script as an error. */
export type ScriptHost = (kind: VmRequestKind, name: string, args: unknown, signal: AbortSignal) => Promise<unknown>;

export interface SandboxWorker {
  postMessage(m: ToSandbox): void;
  terminate(): void;
  onmessage: ((e: MessageEvent<FromSandbox>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
}

/** Requests answered at once: a script over a thousand items doesn't open them all together. */
const MAX_AT_ONCE = 8;
const MAX_REQUESTS = 2000;

const newWorker = (): SandboxWorker => new Worker(new URL("./sandbox.worker.ts", import.meta.url), { type: "module", name: "tool-script" });

/**
 * Runs a script of the model in a Worker of its own (vm.ts) and answers its requests here. Ends
 * with the script, or when `signal` stops the turn; either way the calls it left running are
 * cancelled.
 */
export function runScript(code: string, host: ScriptHost, signal?: AbortSignal, createWorker: () => SandboxWorker = newWorker): Promise<VmResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const worker = createWorker();
    const calls = new AbortController();
    const queue: (() => Promise<void>)[] = [];
    let running = 0;
    let requests = 0;
    let over = false;

    const end = (finish: () => void) => {
      if (over) return;
      over = true;
      signal?.removeEventListener("abort", onAbort);
      worker.terminate();
      calls.abort(new Error("The script ended."));
      finish();
    };
    const onAbort = () => end(() => reject(signal?.reason ?? new Error("Stopped")));
    signal?.addEventListener("abort", onAbort, { once: true });

    const next = () => {
      while (!over && running < MAX_AT_ONCE && queue.length) {
        running++;
        void queue.shift()!().finally(() => {
          running--;
          next();
        });
      }
    };
    const answer = async (id: number, kind: VmRequestKind, name: string, args: unknown) => {
      let reply: ToSandbox;
      try {
        reply = { t: "settle", id, ok: true, value: await host(kind, name, args, calls.signal) };
      } catch (e) {
        reply = { t: "settle", id, ok: false, value: e instanceof Error ? e.message : String(e) };
      }
      if (!over) worker.postMessage(reply);
    };

    worker.onmessage = ({ data }) => {
      if (over) return;
      if (data.t === "result") return end(() => resolve(data.result));
      if (++requests > MAX_REQUESTS) {
        return end(() => resolve({ ok: false, output: "", error: `The script made more than ${MAX_REQUESTS} calls, so it was stopped.` }));
      }
      queue.push(() => answer(data.id, data.kind, data.name, data.args));
      next();
    };
    worker.onerror = (e) => end(() => resolve({ ok: false, output: "", error: `The script couldn't run: ${e.message || "its worker failed to load"}` }));
    worker.postMessage({ t: "run", code });
  });
}
