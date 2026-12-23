import variant from "@jitl/quickjs-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { runScript, type FromSandbox, type SandboxWorker, type ScriptHost, type ToSandbox } from "@/lib/codemode/sandbox";
import { startVm, type RunningVm, type VmLimits } from "@/lib/codemode/vm";

let quickjs: Awaited<ReturnType<typeof newQuickJSWASMModuleFromVariant>>;
beforeAll(async () => {
  quickjs = await newQuickJSWASMModuleFromVariant(variant);
});

/** The real VM behind the messages of its Worker, on this thread. */
function vmWorker(limits?: VmLimits): SandboxWorker & { ended: boolean } {
  let vm: RunningVm | null = null;
  const worker: SandboxWorker & { ended: boolean } = {
    ended: false,
    onmessage: null,
    onerror: null,
    terminate: () => {
      worker.ended = true;
    },
    postMessage: (m: ToSandbox) => {
      const tell = (data: FromSandbox) => queueMicrotask(() => worker.onmessage?.({ data } as MessageEvent<FromSandbox>));
      if (m.t === "settle") return vm?.settle(m.id, m.ok, m.value);
      vm = startVm(quickjs, m.code, { request: (id, kind, name, args) => tell({ t: "request", id, kind, name, args }) }, limits);
      void vm.result.then((result) => tell({ t: "result", result }));
    },
  };
  return worker;
}

const echo: ScriptHost = async (_kind, name, args) => ({ name, args });
const run = (code: string, host: ScriptHost = echo, limits?: VmLimits) => runScript(code, host, undefined, () => vmWorker(limits));

describe("a script of the model", () => {
  it("returns what it prints and then its value", async () => {
    expect(await run(`console.log("one", { a: 1 }); text(2); return "three";`)).toEqual({ ok: true, output: 'one {\n "a": 1\n}\n2\nthree' });
    expect(await run(`const x = 1;`)).toEqual({ ok: true, output: "" });
  });

  it("calls tools together, eight at once, and reads their answers", async () => {
    let open = 0;
    let most = 0;
    const host: ScriptHost = async (_k, _n, args) => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 1));
      open--;
      return (args as { n: number }).n * 2;
    };
    const r = await run(`const all = await Promise.all([...Array(30).keys()].map((n) => tools.Double({ n }))); return all.reduce((a, b) => a + b);`, host);
    expect(r).toEqual({ ok: true, output: "870" });
    expect(most).toBe(8);
  });

  it("gets a failed call as an error it can catch, and fails with it otherwise", async () => {
    const host: ScriptHost = async () => {
      throw new Error("Permission denied");
    };
    expect(await run(`try { await tools.Write({}); } catch (e) { return "caught " + e.message; }`, host)).toMatchObject({ ok: true, output: "caught Permission denied" });
    const failed = await run(`console.log("before");\nawait tools.Write({});`, host);
    expect(failed).toMatchObject({ ok: false, output: "before" });
    expect(failed.error).toContain("Permission denied");
  });

  it("says where a script is wrong", async () => {
    expect((await run(`const a = 1;\nreturn a.b.c;`)).error).toMatch(/TypeError.*\(line 2\)/);
    expect((await run(`const a = ;`)).error).toContain("SyntaxError");
    expect((await run(`await new Promise(() => {});`)).error).toContain("never comes");
  });

  it("reaches nothing but its tools", async () => {
    const names = ["fetch", "XMLHttpRequest", "WebSocket", "self", "window", "document", "process", "require", "postMessage", "importScripts", "setTimeout", "localStorage", "__TAURI_INTERNALS__"];
    expect(await run(`return ${JSON.stringify(names)}.filter((n) => typeof globalThis[n] !== "undefined");`)).toEqual({ ok: true, output: "[]" });
    expect((await run(`return (0, eval)("typeof fetch");`)).output).toBe("undefined");
    expect((await run(`return await import("fs");`)).ok).toBe(false);
  });

  it("is stopped when it computes for too long, also after waiting for a tool", async () => {
    expect((await run(`while (true) {}`, echo, { cpuMs: 50 })).error).toContain("without finishing");
    expect((await run(`await tools.A({}); while (true) {}`, echo, { cpuMs: 50 })).error).toContain("without finishing");
    expect((await run(`const spin = async () => { while (true) {} }; await spin().catch(() => 0); return "went on";`, echo, { cpuMs: 50 })).ok).toBe(false);
  });

  it("fails alone when it asks for too much memory", async () => {
    const r = await run(`const a = []; for (let i = 0; i < 1e9; i++) a.push({ i });`, echo, { memoryBytes: 8 * 1024 * 1024 });
    expect(r.error).toContain("out of memory");
    expect(await run(`return 1;`)).toEqual({ ok: true, output: "1" });
  });

  it("ends its worker and cancels the calls it left running", async () => {
    const worker = vmWorker();
    let cancelled = false;
    const host: ScriptHost = (kind, _n, _a, signal) =>
      kind === "api"
        ? Promise.resolve("")
        : new Promise((_, reject) =>
            signal.addEventListener("abort", () => {
              cancelled = true;
              reject(signal.reason as Error);
            }),
          );
    expect(await runScript(`tools.Slow({}); await api("x"); return 1;`, host, undefined, () => worker)).toEqual({ ok: true, output: "1" });
    expect([worker.ended, cancelled]).toEqual([true, true]);
  });

  it("stops with the turn", async () => {
    const worker = vmWorker();
    const turn = new AbortController();
    const host = vi.fn<ScriptHost>(() => new Promise(() => {}));
    const running = runScript(`await tools.Slow({});`, host, turn.signal, () => worker);
    await vi.waitFor(() => expect(host).toHaveBeenCalled());
    turn.abort(new Error("stopped by the user"));
    await expect(running).rejects.toThrow("stopped by the user");
    expect(worker.ended).toBe(true);
  });
});
