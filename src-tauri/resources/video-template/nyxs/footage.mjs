// Looks inside the project's footage, on this computer. Three tasks:
//   shots   where each shot of a stretch of a file starts
//   look    what is seen every couple of seconds of a file, kept as numbers (CLIP ViT-B/32)
//   find    the moments most like some words, among the files already looked at
//
//   node <runtime>/nyxs/footage.mjs --project <dir> <options.json>
//
// Options are written by the app (src-tauri/src/video/footage.rs). Events as in render.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadPackage } from "./bundle.mjs";
import { lowerPriority } from "./encoder.mjs";
import { emit, ff, readRequest, runTask, runtimeDir } from "./lib/common.mjs";
import { waitForMemory } from "./lib/heavyLock.mjs";
import { sharedRoot } from "./lib/marks.mjs";
import { bestMoments, change, LOOK_SIDE, networkInput, NUMBERS, pack, scores, spaced, unit } from "./lib/pictureMath.mjs";
import { playerPriority } from "./lib/playerPriority.mjs";
import { PICTURE_BYTES, shotFinder, SIDE } from "./lib/shotCuts.mjs";
import { encode, readVocabulary } from "./lib/wordpiece.mjs";

const TELL_MS = 300;
/** What looking takes at its most, with room. */
const LOOK_MEMORY = 0.9 * 1024 ** 3;
const FIND_MEMORY = 0.7 * 1024 ** 3;
/** Seconds between two moments looked at. */
const STEP = 2;
/** A file with whole pictures at least this often (phones, cameras, light copies) is read by them alone. */
const DENSE_GAP = 3;
/** Pictures this alike are the same thing on screen: the numbers of the first one serve. */
const SAME = 3.5;
/** What was looked at is put on disk this often, so a stop loses little. */
const SAVE_EVERY = 30;
const threads = () => Math.max(1, Math.min(4, Math.floor(os.cpus().length / 3)));

const teller = (stage) => {
  let told = 0;
  return (progress) => {
    if (Date.now() - told < TELL_MS && progress < 1) return;
    told = Date.now();
    emit({ type: "progress", stage, progress: Math.min(1, progress) });
  };
};

/** Small pictures of a file, one after another. Who reads sets the pace: ffmpeg waits for it. */
async function* pictures(renderer, args, bytes) {
  const child = renderer.RenderInternals.callFf({ bin: "ffmpeg", args, indent: false, logLevel: "error", binariesDirectory: null, cancelSignal: undefined, options: { reject: false, buffer: false } });
  let errors = "";
  child.stderr?.on("data", (d) => {
    errors = (errors + d).slice(-2000);
  });
  let rest = [];
  let have = 0;
  let count = 0;
  try {
    for await (const piece of child.stdout) {
      rest.push(piece);
      have += piece.length;
      if (have < bytes) continue;
      const all = rest.length === 1 ? rest[0] : Buffer.concat(rest, have);
      let at = 0;
      for (; at + bytes <= all.length; at += bytes) {
        count++;
        yield all.subarray(at, at + bytes);
      }
      rest = at < all.length ? [all.subarray(at)] : [];
      have = all.length - at;
    }
    await child;
    if (!count && errors.trim()) throw new Error(`The video couldn't be read: ${errors.trim()}`);
  } finally {
    child.stdout.destroy();
    child.kill();
  }
}

const raw = (side, { hdr }) => ["-an", "-sn", "-vf", `scale=${side}:${side}:flags=area${hdr ? `,${hdr}` : ""},format=rgb24`];
const toPipe = ["-c:v", "rawvideo", "-f", "image2pipe", "pipe:1"];

async function shots(renderer, opts) {
  const { fps } = opts;
  const first = Math.max(0, Math.round(opts.fromSecs * fps));
  const frames = Math.max(1, Math.round(opts.toSecs * fps) - first);
  // A little before the frame, so rounding never starts on the next one.
  const seek = first > 0 ? (first - 0.25) / fps : 0;
  const between = playerPriority({ root: sharedRoot(runtimeDir), onWait: (stage) => emit({ type: "progress", stage }) });
  const tell = teller("shots");
  const finder = shotFinder(fps);
  let read = 0;
  tell(0);
  for await (const picture of pictures(renderer, ["-v", "error", ...(opts.hdr ? [] : ["-hwaccel", "auto"]), "-threads", String(threads()), ...(seek ? ["-ss", seek.toFixed(6)] : []), "-i", opts.file, ...raw(SIDE, opts), "-fps_mode", "cfr", "-r", String(fps), "-frames:v", String(frames), ...toPipe], PICTURE_BYTES)) {
    finder.push(picture);
    if (++read % 30 === 0) {
      await between();
      tell(read / frames);
    }
  }
  const found = finder.end();
  const secs = (i) => (first + i) / fps;
  return { cuts: found.cuts.map(secs), fades: found.fades.map(secs) };
}

async function runtime(opts) {
  const ort = await import(pathToFileURL(path.join(opts.ortDir, "ort.node.min.mjs")).href);
  const api = ort.InferenceSession ? ort : ort.default;
  api.env.wasm.numThreads = opts.threads ?? threads();
  api.env.wasm.wasmBinary = fs.readFileSync(path.join(opts.ortDir, "ort-wasm-simd-threaded.wasm"));
  return api;
}

const session = (api, file) => api.InferenceSession.create(fs.readFileSync(file), { executionProviders: ["wasm"] });

/** When the whole pictures of a file are, in seconds from its start. */
async function wholePictures(renderer, file) {
  const res = await ff(renderer, "ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "format=start_time,duration:packet=pts_time,flags", "-of", "json=c=1", "-skip_frame", "nokey", file]).catch(() => null);
  if (!res) return null;
  const { packets = [], format = {} } = JSON.parse(String(res.stdout));
  const start = Number(format.start_time) || 0;
  const times = packets.filter((p) => String(p.flags).startsWith("K") && Number.isFinite(Number(p.pts_time))).map((p) => Number(p.pts_time) - start).sort((a, b) => a - b);
  return { times, end: Number(format.duration) || times.at(-1) || 0 };
}

/** The numbers kept of a file: `{step, done, times}` beside the vectors, which grow while it's looked at. */
const kept = (file) => {
  try {
    return JSON.parse(fs.readFileSync(`${file}.json`, "utf8"));
  } catch {
    return { done: false, times: [] };
  }
};

async function lookAt(renderer, see, item, between, tell) {
  fs.mkdirSync(path.dirname(item.out), { recursive: true });
  const was = kept(item.out);
  if (was.done) return 0;
  // Both are written together, so one that was cut halfway is cut to what both have.
  const have = fs.existsSync(item.out) ? Math.floor(fs.statSync(item.out).size / NUMBERS) : 0;
  const times = was.times.slice(0, have);
  if (have) fs.truncateSync(item.out, times.length * NUMBERS);
  let fresh = [];
  let freshTimes = [];
  const save = (done) => {
    if (fresh.length) fs.appendFileSync(item.out, Buffer.concat(fresh.map((v) => Buffer.from(v.buffer))));
    times.push(...freshTimes);
    fresh = [];
    freshTimes = [];
    fs.writeFileSync(`${item.out}.json.partial`, JSON.stringify({ done, times }));
    fs.renameSync(`${item.out}.json.partial`, `${item.out}.json`);
  };
  let before = null;
  let numbers = null;
  let looked = 0;
  const look = async (picture, secs) => {
    if (secs <= (times.at(-1) ?? -1) + 1e-3) return;
    if (!before || change(picture, before) > SAME) {
      await between();
      numbers = pack(await see(picture));
      before = Buffer.from(picture);
      looked++;
    }
    fresh.push(numbers);
    freshTimes.push(Math.round(secs * 100) / 100);
    if (fresh.length >= SAVE_EVERY) save(false);
    if (item.secs) tell(Math.min(1, secs / item.secs));
  };

  const bytes = LOOK_SIDE * LOOK_SIDE * 3;
  const input = ["-v", "error", "-threads", String(threads())];
  if (item.photo) {
    for await (const p of pictures(renderer, [...input, "-i", item.file, ...raw(LOOK_SIDE, item), "-frames:v", "1", ...toPipe], bytes)) await look(p, 0);
  } else {
    const whole = await wholePictures(renderer, item.file);
    const gaps = whole?.times.length ? [...whole.times, whole.end].map((t, i, all) => t - (all[i - 1] ?? 0)) : [Infinity];
    if (Math.max(...gaps) <= DENSE_GAP) {
      const wanted = new Set(spaced(whole.times, STEP - 0.5));
      let i = 0;
      for await (const p of pictures(renderer, [...input, "-skip_frame", "nokey", "-i", item.file, ...raw(LOOK_SIDE, item), "-fps_mode", "passthrough", ...toPipe], bytes)) {
        if (wanted.has(i) && i < whole.times.length) await look(p, whole.times[i]);
        i++;
      }
    } else {
      // Every picture has to be decoded. At an output rate, ffmpeg gives each picture two turns early.
      const rate = 2;
      let i = 0;
      for await (const p of pictures(renderer, [...input, ...(item.hdr ? [] : ["-hwaccel", "auto"]), "-i", item.file, ...raw(LOOK_SIDE, item), "-fps_mode", "cfr", "-r", String(rate), ...toPipe], bytes)) {
        if (i % (STEP * rate) === 0) await look(p, Math.max(0, (i - 2) / rate));
        i++;
      }
    }
  }
  save(true);
  return looked;
}

async function look(renderer, opts) {
  const onWait = (stage) => emit({ type: "progress", stage });
  await waitForMemory(LOOK_MEMORY, { onWait });
  const between = playerPriority({ root: sharedRoot(runtimeDir), patient: true, onWait });
  const total = opts.items.reduce((n, i) => n + (i.secs || STEP), 0) || 1;
  const api = await runtime(opts);
  const net = await session(api, opts.vision);
  const input = new Float32Array(LOOK_SIDE * LOOK_SIDE * 3);
  const see = async (rgb) => {
    const out = await net.run({ [net.inputNames[0]]: new api.Tensor("float32", networkInput(rgb, input), [1, 3, LOOK_SIDE, LOOK_SIDE]) });
    return unit((out.image_embeds ?? out[net.outputNames.at(-1)]).data);
  };
  let before = 0;
  let looked = 0;
  const failed = [];
  for (const [i, item] of opts.items.entries()) {
    const share = (item.secs || STEP) / total;
    const tell = teller("look");
    const at = (p) => tell(Math.min(0.999, before + p * share));
    emit({ type: "progress", stage: "look", progress: before, renderedFrames: i, totalFrames: opts.items.length });
    try {
      looked += await lookAt(renderer, see, item, between, at);
    } catch (e) {
      // One broken file doesn't keep the rest from being found.
      failed.push({ id: item.id, error: e instanceof Error ? e.message : String(e) });
    }
    before += share;
  }
  return { looked, failed, peakMb: Math.round(process.resourceUsage().maxRSS / 1024) };
}

/** The layer between the text network and the pictures' numbers, from its safetensors file. */
function denseLayer(file) {
  const bytes = fs.readFileSync(file);
  const head = Number(bytes.readBigUInt64LE(0));
  const [, { shape, data_offsets: [from, to] }] = Object.entries(JSON.parse(bytes.subarray(8, 8 + head).toString())).find(([k]) => k.includes("weight"));
  const weights = new Float32Array(new Uint8Array(bytes.subarray(8 + head + from, 8 + head + to)).buffer);
  return (mean) => {
    const [rows, columns] = shape;
    return unit(Float32Array.from({ length: rows }, (_, r) => {
      let sum = 0;
      for (let c = 0; c < columns; c++) sum += weights[r * columns + c] * mean[c];
      return sum;
    }));
  };
}

async function find(opts) {
  await waitForMemory(FIND_MEMORY, { onWait: (stage) => emit({ type: "progress", stage }) });
  const api = await runtime(opts);
  const net = await session(api, opts.text);
  const ids = encode(opts.words, readVocabulary(fs.readFileSync(opts.vocabulary, "utf8")));
  const longs = (values) => new api.Tensor("int64", BigInt64Array.from(values, BigInt), [1, ids.length]);
  const feeds = { [net.inputNames[0]]: longs(ids) };
  if (net.inputNames.includes("attention_mask")) feeds.attention_mask = longs(ids.map(() => 1));
  const out = (await net.run(feeds))[net.outputNames[0]];
  const [, rows, columns] = out.dims;
  const mean = new Float32Array(columns);
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) mean[c] += out.data[r * columns + c] / rows;
  const text = denseLayer(opts.dense)(mean);
  const files = opts.items.flatMap(({ id, out: file }) => {
    const { times } = kept(file);
    if (!times.length) return [];
    const bytes = fs.readFileSync(file);
    return [{ id, times, scores: scores(text, new Int8Array(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, times.length * NUMBERS))) }];
  });
  return { moments: bestMoments(files, opts.most ?? 12).map((m) => ({ ...m, score: Math.round(m.score * 1000) / 1000 })) };
}

async function main() {
  lowerPriority();
  const { projectDir, opts } = readRequest();
  if (opts.task === "find") return emit({ type: "done", ...(await find(opts)) });
  const renderer = await loadPackage("@remotion/renderer", projectDir, true);
  emit({ type: "done", ...(opts.task === "shots" ? await shots(renderer, opts) : await look(renderer, opts)) });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) runTask(main);
