import variant from "@jitl/quickjs-wasmfile-release-sync";
import wasmUrl from "@jitl/quickjs-wasmfile-release-sync/wasm?url";
import { newQuickJSWASMModuleFromVariant, newVariant } from "quickjs-emscripten-core";
import type { FromSandbox, ToSandbox } from "./sandbox";
import { startVm, type RunningVm } from "./vm";

// One script's own thread: a script that computes a lot can't freeze the app, and stopping it is
// ending this Worker. It only passes messages between the VM and sandbox.ts.

const tell = (m: FromSandbox) => self.postMessage(m);
let vm: RunningVm | null = null;

self.onmessage = async (e: MessageEvent<ToSandbox>) => {
  const m = e.data;
  if (m.t === "settle") {
    vm?.settle(m.id, m.ok, m.value);
    return;
  }
  try {
    const quickjs = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmLocation: new URL(wasmUrl, self.location.href).href }));
    vm = startVm(quickjs, m.code, { request: (id, kind, name, args) => tell({ t: "request", id, kind, name, args }) });
    tell({ t: "result", result: await vm.result });
  } catch (err) {
    tell({ t: "result", result: { ok: false, output: "", error: `The script couldn't run: ${err instanceof Error ? err.message : String(err)}` } });
  }
};
