import { shouldInterruptAfterDeadline, type QuickJSContext, type QuickJSHandle, type QuickJSWASMModule } from "quickjs-emscripten-core";

/**
 * The virtual machine a script of the model runs in: QuickJS compiled to WebAssembly. It has no
 * network, files, timers or page: everything outside goes through `host.request`, which the app
 * answers with its own tools and their permissions. The Worker (sandbox.worker.ts) runs it in the
 * app and the tests run it as it is.
 */

export type VmRequestKind = "call" | "api";

export interface VmHost {
  /** The script called a tool or asked for its API; answered with `settle(id, …)`. */
  request: (id: number, kind: VmRequestKind, name: string, args: unknown) => void;
}

export interface VmResult {
  ok: boolean;
  /** What the script printed and returned, in order. */
  output: string;
  error?: string;
}

export interface VmLimits {
  memoryBytes?: number;
  /** The most the script may compute without waiting for a tool. */
  cpuMs?: number;
  maxOutputChars?: number;
}

export interface RunningVm {
  result: Promise<VmResult>;
  settle: (id: number, ok: boolean, value: unknown) => void;
}

const DEFAULT_LIMITS: Required<VmLimits> = { memoryBytes: 256 * 1024 * 1024, cpuMs: 20_000, maxOutputChars: 2_000_000 };
const SCRIPT_FILE = "script.js";

/** Runs in the VM before the script. `send` and `print` are the only ways out of it. */
const PRELUDE = `(function (send, print) {
  const waiting = new Map();
  let seq = 0;
  const request = (kind, name, args) => new Promise((resolve, reject) => {
    const json = JSON.stringify(args === undefined ? {} : args);
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    send(id, kind, String(name), json === undefined ? "{}" : json);
  });
  const show = (v) => {
    if (typeof v === "string") return v;
    if (v instanceof Error) return v.name + ": " + v.message;
    if (v === undefined) return "undefined";
    try { const s = JSON.stringify(v, null, 1); return s === undefined ? String(v) : s; } catch (e) { return String(v); }
  };
  const log = (...args) => print(args.map(show).join(" "));
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, writable: false, configurable: false });
  // Any name is a function: one that isn't a tool fails when called, with the names like it.
  define("tools", new Proxy(Object.create(null), { get: (_, name) => typeof name !== "string" || name === "then" ? undefined : (args) => request("call", name, args) }));
  define("api", (query) => request("api", "api", query === undefined ? "" : query));
  define("text", (v) => print(show(v)));
  define("console", Object.freeze({ log, info: log, warn: log, error: log, debug: log }));
  return {
    settle(id, ok, json) {
      const w = waiting.get(id);
      if (!w) return;
      waiting.delete(id);
      const value = JSON.parse(json);
      if (ok) w.resolve(value); else w.reject(new Error(value));
    },
    show: (v) => v === undefined ? "" : show(v),
  };
})`;

function errorText(raw: unknown): string {
  if (!raw || typeof raw !== "object") return String(raw);
  const { name, message, stack } = raw as { name?: unknown; message?: unknown; stack?: unknown };
  const line = new RegExp(`${SCRIPT_FILE.replace(".", "\\.")}:(\\d+)`).exec(String(stack ?? ""))?.[1];
  const said = message === undefined ? JSON.stringify(raw) : `${name ? `${String(name)}: ` : ""}${String(message)}`;
  return line ? `${said} (line ${line})` : said;
}

/** Starts `code`, the body of an async function. */
export function startVm(quickjs: QuickJSWASMModule, code: string, host: VmHost, limits: VmLimits = {}): RunningVm {
  const { memoryBytes, cpuMs, maxOutputChars } = { ...DEFAULT_LIMITS, ...limits };
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(memoryBytes);
  runtime.setMaxStackSize(512 * 1024);
  const vm: QuickJSContext = runtime.newContext();

  const output: string[] = [];
  let size = 0;
  let clipped = false;
  let pending = 0;
  let finished = false;
  let interrupted = false;
  let resolve!: (r: VmResult) => void;
  const result = new Promise<VmResult>((r) => (resolve = r));

  const print = (s: string) => {
    if (!s || clipped) return;
    const room = maxOutputChars - size;
    clipped = s.length > room;
    output.push(clipped ? `${s.slice(0, room)}\n… [the script printed too much: the rest was dropped]` : s);
    size += s.length;
  };
  // The VM itself isn't freed: its Worker ends with the script, and freeing one that ran out of
  // memory or was interrupted aborts QuickJS.
  const finish = (ok: boolean, error?: string) => {
    if (finished) return;
    finished = true;
    resolve({ ok, output: output.join("\n"), ...(error ? { error } : {}) });
  };
  /** Code of the VM runs only inside this: each entry gets its own time to compute. */
  const enter = <T>(run: () => T): T => {
    const late = shouldInterruptAfterDeadline(Date.now() + cpuMs);
    runtime.setInterruptHandler((r) => (interrupted ||= Boolean(late(r))));
    return run();
  };
  const stopped = (raw: unknown) =>
    interrupted ? `The script computed for ${Math.round(cpuMs / 1000)} s without finishing or waiting for a tool, so it was stopped. Look for a loop that never ends.` : errorText(raw);

  /** Runs what is ready in the VM until it waits for a tool or ends. */
  const advance = () => {
    if (finished) return;
    // A script can catch the error that cuts it, so it ends here whatever it does with it.
    if (interrupted) return finish(false, stopped(null));
    const jobs = enter(() => runtime.executePendingJobs());
    if (jobs.error) {
      const raw = vm.dump(jobs.error);
      jobs.error.dispose();
      return finish(false, stopped(raw));
    }
    if (!finished && pending === 0) finish(false, "The script waits for something that never comes: there are no timers, and no tool call is running.");
  };

  const send = vm.newFunction("send", (id, kind, name, args) => {
    pending++;
    host.request(vm.getNumber(id), vm.getString(kind) as VmRequestKind, vm.getString(name), JSON.parse(vm.getString(args)));
  });
  const printer = vm.newFunction("print", (s) => print(vm.getString(s)));
  const done = vm.newFunction("done", (value) => {
    print(vm.getString(value));
    finish(true);
  });
  const failed = vm.newFunction("failed", (error) => finish(false, stopped(vm.dump(error))));

  const kit = vm.unwrapResult(vm.callFunction(vm.unwrapResult(vm.evalCode(PRELUDE, "prelude.js")), vm.undefined, send, printer));
  const settleInVm = vm.getProp(kit, "settle");
  const show = vm.getProp(kit, "show");

  const settle = (id: number, ok: boolean, value: unknown) => {
    if (finished) return;
    pending--;
    const json = vm.newString(JSON.stringify(value === undefined ? null : value));
    const called = enter(() => vm.callFunction(settleInVm, vm.undefined, vm.newNumber(id), ok ? vm.true : vm.false, json));
    json.dispose();
    if (called.error) return finish(false, stopped(vm.dump(called.error)));
    advance();
  };

  // On one line with the script's first, so an error's line is the script's own.
  const started = enter(() => vm.evalCode(`(async () => {${code}\n})`, SCRIPT_FILE));
  if (started.error) {
    finish(false, stopped(vm.dump(started.error)));
    return { result, settle };
  }
  const run = vm.unwrapResult(vm.evalCode("(script, done, failed, show) => { script().then((v) => done(show(v)), (e) => failed(e)); }", "run.js"));
  const ran = enter(() => vm.callFunction(run, vm.undefined, started.value as QuickJSHandle, done, failed, show));
  if (ran.error) finish(false, stopped(vm.dump(ran.error)));
  else advance();
  return { result, settle };
}
