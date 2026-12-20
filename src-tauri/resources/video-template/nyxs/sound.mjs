// A clip's sound as the editor plays it: the voice without its noise, at a steady volume, moved left or
// right. Two tasks:
//   prepare   writes the sound of some stretches of a file, with those changes, as one .m4a with the
//             file's own times
//   measure   how loud a stretch is, and the gain that takes it to the common volume
//
//   node <runtime>/nyxs/sound.mjs --project <dir> <options.json>
//
// Options are written by the app (src-tauri/src/video/sound.rs). The network only runs once over each
// 30 s of a file: the clean voice is kept, and how much of it is heard is mixed afterwards.
// Events as in render.mjs.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadPackage } from "./bundle.mjs";
import { lowerPriority } from "./encoder.mjs";
import { emit, readRequest, runTask } from "./lib/common.mjs";
import { BANDS, HOP, LEAD, LOW_BINS, TAIL, cleanStretch } from "./lib/denoise.mjs";
import { CEILING_DB, LoudnessMeter, gainFor } from "./lib/loudnessMeter.mjs";
import { PcmReader, SR, interleave, packBlock, readArgs, unpackBlock, writeArgs, writeWhole } from "./lib/pcm.mjs";
import { Bus, limit } from "./lib/synth.mjs";

/** What is cleaned and kept at a time. The app counts in the same blocks (`BLOCK_SECS` in sound.rs). */
export const BLOCK_SECS = 30;
const BLOCK = BLOCK_SECS * SR;
/** Heard at each side of a block by the limiter, so it doesn't start over at every one. */
const AROUND = 1.5 * SR;

/** Consecutive blocks together, each group read in one go. */
export function runsOf(blocks) {
  const runs = [];
  for (const b of [...new Set(blocks)].sort((x, y) => x - y)) {
    const last = runs.at(-1);
    if (last && last.at(-1) === b - 1) last.push(b);
    else runs.push([b]);
  }
  return runs;
}

/** Runs ffmpeg with a pipe at one end. `ended` answers when it finished well. */
function pipeFfmpeg(renderer, args, options) {
  const child = renderer.RenderInternals.callFf({
    bin: "ffmpeg",
    args,
    indent: false,
    logLevel: "error",
    binariesDirectory: null,
    cancelSignal: undefined,
    options: { reject: false, buffer: false, ...options },
  });
  let errors = "";
  child.stderr?.on("data", (d) => {
    errors = (errors + d).slice(-2000);
  });
  return { child, ended: child.then((r) => ({ ok: r.exitCode === 0, errors: errors.trim() })) };
}

/** A file's sound from a sample on, read in order. */
function openSound(renderer, opts, from, to) {
  const { child, ended } = pipeFfmpeg(renderer, readArgs(opts.file, opts.kind, from, to), { stdin: "ignore" });
  const reader = new PcmReader(child.stdout);
  return {
    read: (n) => reader.read(n),
    async close() {
      // What is left isn't wanted; a full pipe would keep ffmpeg waiting for good.
      child.stdout.destroy();
      child.kill();
      const { errors } = await ended;
      if (reader.got === 0 && errors) {
        throw new Error(/matches no streams|does not contain any stream/.test(errors) ? "This file has no sound." : `The sound couldn't be read: ${errors}`);
      }
    },
  };
}

const blockFile = (opts, n) => path.join(opts.cleanDir, `${n}.voice`);

async function loadNetwork(opts) {
  const ort = await import(pathToFileURL(path.join(opts.ortDir, "ort.node.min.mjs")).href);
  const api = ort.InferenceSession ? ort : ort.default;
  // One thread: more didn't make it faster, and the rest of the computer is for the player.
  api.env.wasm.numThreads = 1;
  api.env.wasm.wasmBinary = fs.readFileSync(path.join(opts.ortDir, "ort-wasm-simd-threaded.wasm"));
  const session = await api.InferenceSession.create(fs.readFileSync(opts.model), { executionProviders: ["wasm"] });
  return async (erb, low, frames) => {
    const out = await session.run({
      feat_erb: new api.Tensor("float32", erb, [1, 1, frames, BANDS]),
      feat_spec: new api.Tensor("float32", low, [1, 2, frames, LOW_BINS]),
    });
    return { mask: out.erb_mask.data, coefs: out.df_coefs.data };
  };
}

/** Cleans the blocks that aren't kept yet. */
async function cleanBlocks(renderer, opts, blocks, report) {
  const missing = blocks.filter((n) => !fs.existsSync(blockFile(opts, n)));
  if (!missing.length) return 0;
  fs.mkdirSync(opts.cleanDir, { recursive: true });
  report(0);
  const run = await loadNetwork(opts);
  const lead = Math.ceil(LEAD / HOP) * HOP;
  let done = 0;
  for (const group of runsOf(missing)) {
    const first = group[0] * BLOCK;
    const from = Math.max(0, first - lead);
    const to = (group.at(-1) + 1) * BLOCK + TAIL;
    const sound = openSound(renderer, opts, from, to);
    try {
      let before = await sound.read(first - from);
      let ahead = await sound.read(TAIL);
      for (const n of group) {
        const fresh = await sound.read(BLOCK);
        const channels = before.map((x, c) => joined(x, ahead[c], fresh[c]));
        const at = before[0].length;
        // The same at both sides, as most voices are, is done once.
        const same = channels[0].every((v, i) => v === channels[1][i]);
        const clean = await cleanStretch(run, same ? [channels[0]] : channels, at, at + BLOCK);
        writeWhole(blockFile(opts, n), packBlock(clean));
        const end = at + BLOCK;
        before = channels.map((x) => x.slice(Math.max(0, end - lead), end));
        ahead = channels.map((x) => x.slice(end, end + TAIL));
        report(++done / missing.length);
      }
    } finally {
      await sound.close();
    }
  }
  return done;
}

function joined(...parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function cleanBlock(opts, n) {
  const file = blockFile(opts, n);
  const block = unpackBlock(fs.readFileSync(file));
  if (block) return block;
  fs.rmSync(file, { force: true });
  throw new Error("The clean voice kept for this clip was damaged. Try again: it will be made again.");
}

/** The blocks of a run, one after another: the original, and the clean voice over it as much as asked. */
async function* mixedBlocks(renderer, opts, group) {
  const clean = opts.clean ?? 0;
  const sound = clean >= 1 ? null : openSound(renderer, opts, group[0] * BLOCK, (group.at(-1) + 1) * BLOCK);
  try {
    for (const n of group) {
      const voice = clean > 0 ? cleanBlock(opts, n) : null;
      if (!sound) {
        yield voice;
        continue;
      }
      const raw = await sound.read(BLOCK);
      if (voice) {
        raw.forEach((x, c) => {
          for (let i = 0; i < x.length; i++) x[i] = x[i] * (1 - clean) + voice[c][i] * clean;
        });
      }
      yield raw;
    }
  } finally {
    await sound?.close();
  }
}

/** A stretch of sound louder by `gain`, its peaks held under the ceiling. The neighbours are heard too. */
export function louder(before, here, after, gain) {
  const head = before ? Math.min(AROUND, before[0].length) : 0;
  const tail = after ? Math.min(AROUND, after[0].length) : 0;
  const n = here[0].length;
  const bus = new Bus(head + n + tail);
  let peak = 0;
  [bus.l, bus.r].forEach((out, c) => {
    if (head) out.set(before[c].subarray(before[c].length - head), 0);
    out.set(here[c], head);
    if (tail) out.set(after[c].subarray(0, tail), head + n);
    for (let i = 0; i < out.length; i++) {
      out[i] *= gain;
      peak = Math.max(peak, Math.abs(out[i]));
    }
  });
  const ceiling = 10 ** (CEILING_DB / 20);
  if (gain > 1 && peak > ceiling) limit(bus, ceiling);
  return [bus.l.slice(head, head + n), bus.r.slice(head, head + n)];
}

/** Same gain at the side it goes to and less at the other, so no pan sounds exactly like the original. */
export function panned([l, r], pan) {
  if (!pan) return [l, r];
  const gl = 1 - Math.max(0, pan);
  const gr = 1 + Math.min(0, pan);
  return [l.map((v) => v * gl), r.map((v) => v * gr)];
}

async function prepare(renderer, opts) {
  const runs = runsOf(opts.blocks);
  const count = runs.reduce((n, g) => n + g.length, 0);
  if (!count) throw new Error("There is nothing to prepare.");
  const cleaned = opts.clean > 0 ? await cleanBlocks(renderer, opts, runs.flat(), (p) => emit({ type: "progress", stage: "clean", progress: p })) : 0;
  emit({ type: "progress", stage: "mix", progress: 0 });
  const gain = 10 ** ((opts.gainDb ?? 0) / 20);
  const partial = `${opts.output}.partial`;
  const { child, ended } = pipeFfmpeg(renderer, writeArgs(partial), {});
  let failed = false;
  child.stdin.on("error", () => {
    failed = true;
  });
  const write = async (buf) => {
    if (failed) return;
    if (!child.stdin.write(buf)) await new Promise((r) => {
      const go = () => {
        child.stdin.off("drain", go);
        child.stdin.off("error", go);
        child.stdin.off("close", go);
        r();
      };
      child.stdin.once("drain", go);
      child.stdin.once("error", go);
      child.stdin.once("close", go);
    });
  };
  const silence = Buffer.alloc(SR * 4);
  let second = 0;
  let done = 0;
  for (const group of runs) {
    for (; second < group[0] * BLOCK_SECS; second++) await write(silence);
    let before = null;
    let here = null;
    const put = async (after) => {
      const [l, r] = panned(louder(before, here, after, gain), opts.pan);
      await write(interleave(l, r));
      second += BLOCK_SECS;
      emit({ type: "progress", stage: "mix", progress: ++done / count });
    };
    for await (const next of mixedBlocks(renderer, opts, group)) {
      if (here) await put(next);
      before = here;
      here = next;
    }
    await put(null);
  }
  child.stdin.end();
  const { ok, errors } = await ended;
  if (!ok) {
    fs.rmSync(partial, { force: true });
    throw new Error(`The clip's sound couldn't be written: ${errors}`);
  }
  fs.renameSync(partial, opts.output);
  return { output: opts.output, cleaned };
}

/** Pieces of a long clip that stand for all of it when the gain is tried. */
const TRIED_BLOCKS = 6;

/**
 * The gain that leaves a clip at the common volume once its peaks are held: what the limiter takes from
 * the loudness is measured on `pieces` of it and made up for.
 */
export function gainThatArrives(heard, pieces) {
  const loudness = (gain) => {
    const meter = new LoudnessMeter();
    for (const p of pieces) meter.add(louder(null, p, null, gain));
    return meter.result().lufs;
  };
  let db = gainFor(heard);
  if (db === null || heard.peakDb + db <= CEILING_DB) return db;
  const plain = loudness(1);
  for (let i = 0; i < 4; i++) {
    const lost = plain + db - loudness(10 ** (db / 20));
    const next = gainFor(heard, Math.max(0, lost));
    if (Math.abs(next - db) < 0.2) break;
    db = next;
  }
  return db;
}

/** How loud the samples `from` to `to` are, with the noise gone when the clip has it off. */
async function measure(renderer, opts) {
  const from = Math.max(0, Math.round(opts.fromSecs * SR));
  const to = Math.max(from + 1, Math.round(opts.toSecs * SR));
  const meter = new LoudnessMeter();
  // Spread over the clip, and all of it when it's short.
  const every = Math.max(1, Math.ceil((to - from) / BLOCK / TRIED_BLOCKS));
  const pieces = [];
  let heardBlocks = 0;
  const hear = (block) => {
    meter.add(block);
    if (heardBlocks++ % every === 0) pieces.push(block);
  };
  if (opts.clean > 0) {
    const blocks = [];
    for (let n = Math.floor(from / BLOCK); n * BLOCK < to; n++) blocks.push(n);
    await cleanBlocks(renderer, opts, blocks, (p) => emit({ type: "progress", stage: "clean", progress: p }));
    emit({ type: "progress", stage: "measure", progress: 0 });
    for (const n of blocks) hear(cleanBlock(opts, n).map((x) => x.subarray(Math.max(0, from - n * BLOCK), Math.min(BLOCK, to - n * BLOCK))));
  } else {
    emit({ type: "progress", stage: "measure", progress: 0 });
    const sound = openSound(renderer, opts, from, to);
    try {
      for (let at = from; at < to; at += BLOCK) hear(await sound.read(Math.min(BLOCK, to - at)));
    } finally {
      await sound.close();
    }
  }
  const heard = meter.result();
  return { lufs: Math.round(heard.lufs * 10) / 10, peakDb: Math.round(heard.peakDb * 10) / 10, gainDb: gainThatArrives(heard, pieces) };
}

async function main() {
  lowerPriority();
  const { projectDir, opts } = readRequest();
  const renderer = await loadPackage("@remotion/renderer", projectDir, true);
  const started = Date.now();
  const result = opts.task === "measure" ? await measure(renderer, opts) : await prepare(renderer, opts);
  emit({ type: "done", ...result, elapsedMs: Date.now() - started });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) runTask(main);
