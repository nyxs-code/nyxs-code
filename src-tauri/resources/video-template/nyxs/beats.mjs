// The beats of a song, for the marks over its clip and to cut a video to its rhythm.
//
//   node <runtime>/nyxs/beats.mjs --project <dir> <options.json>
//
// Options are written by the app (src-tauri/src/video/beats.rs): {file, model?, ortDir?}; without a model
// it's found by our own ear. Events as in render.mjs.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadPackage } from "./bundle.mjs";
import { lowerPriority } from "./encoder.mjs";
import { beatsByEar, beatsByNetwork, describeBeats } from "./lib/beatTrack.mjs";
import { emit, readRequest, runTask } from "./lib/common.mjs";
import { BANDS, RATE, melSpectrum } from "./lib/melSpectrum.mjs";
import { wavStart } from "./lib/pcm.mjs";

/** A mix of an hour and a half: past this nobody cuts to it, and the memory grows with it. */
const MAX_SECS = 90 * 60;

/** The whole sound, in mono. A late start or a hole stays in its place, as in `readArgs` (pcm.mjs). */
async function listen(renderer, file) {
  const child = renderer.RenderInternals.callFf({
    bin: "ffmpeg",
    args: ["-v", "error", "-nostdin", "-i", file, "-vn", "-t", String(MAX_SECS), "-af", `aresample=${RATE}:async=1:first_pts=0`, "-ac", "1", "-c:a", "pcm_s16le", "-f", "wav", "pipe:1"],
    indent: false,
    logLevel: "error",
    binariesDirectory: null,
    cancelSignal: undefined,
    options: { reject: false, buffer: false, stdin: "ignore" },
  });
  let errors = "";
  child.stderr.on("data", (d) => (errors = (errors + d).slice(-2000)));
  const chunks = [];
  for await (const c of child.stdout) chunks.push(c);
  await child;
  const wav = Buffer.concat(chunks);
  const from = wav.length ? wavStart(wav) : null;
  if (from === null || wav.length - from < 2) {
    throw new Error(!errors || /matches no streams|does not contain any stream/.test(errors) ? "This file has no sound." : `The sound couldn't be read: ${errors.trim()}`);
  }
  const samples = new Float32Array(Math.floor((wav.length - from) / 2));
  for (let i = 0; i < samples.length; i++) samples[i] = wav.readInt16LE(from + i * 2) / 32768;
  return samples;
}

async function loadNetwork(opts) {
  const ort = await import(pathToFileURL(path.join(opts.ortDir, "ort.node.min.mjs")).href);
  const api = ort.InferenceSession ? ort : ort.default;
  api.env.wasm.numThreads = 2;
  api.env.wasm.wasmBinary = fs.readFileSync(path.join(opts.ortDir, "ort-wasm-simd-threaded.wasm"));
  const session = await api.InferenceSession.create(fs.readFileSync(opts.model), { executionProviders: ["wasm"] });
  return async (mel, frames) => {
    const out = await session.run({ spectrogram: new api.Tensor("float32", mel, [1, frames, BANDS]) });
    return { beat: out.beat.data, downbeat: out.downbeat.data };
  };
}

async function main() {
  lowerPriority();
  const { projectDir, opts } = readRequest();
  const started = Date.now();
  const tell = (progress) => emit({ type: "progress", stage: "beats", progress });
  tell(0);
  const renderer = await loadPackage("@remotion/renderer", projectDir, true);
  const sound = await listen(renderer, opts.file);
  tell(0.1);
  const { frames, mel } = melSpectrum(sound, (p) => tell(0.1 + p * (opts.model ? 0.15 : 0.7)));
  const heard = opts.model ? await beatsByNetwork(await loadNetwork(opts), mel, frames, (p) => tell(0.25 + p * 0.75)) : beatsByEar(mel, frames);
  emit({ type: "done", ...describeBeats(heard, sound.length / RATE), elapsedMs: Date.now() - started });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) runTask(main);
