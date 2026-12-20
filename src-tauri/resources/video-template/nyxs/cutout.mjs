// The people of a clip without what is behind them. Two tasks:
//   prepare   looks at some stretches of a file and writes one video with the file's own times: the
//             picture above, and under it how much of each point is a person
//   try       one frame, with how long this computer takes
//
//   node <runtime>/nyxs/cutout.mjs --project <dir> <options.json>
//
// Options are written by the app (src-tauri/src/video/cutout.rs). Both pictures go in the same frame of
// the same video, so they can't be out of step. The network (PP-MattingV2) only looks once at each
// `BLOCK_SECS` of a file: a block is kept on its own and the video is put together from them.
// Events as in render.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadPackage } from "./bundle.mjs";
import { lowerPriority } from "./encoder.mjs";
import { emit, ff, readRequest, runTask, runtimeDir } from "./lib/common.mjs";
import { waitForMemory } from "./lib/heavyLock.mjs";
import { sharedRoot } from "./lib/marks.mjs";
import { alike, enlarge, looksFor, fillBetween, matteOf, median, netInput, netInputRgba, netSize, packSize, share, stack, steady, strideOf, withoutSpecks } from "./lib/matte.mjs";
import { playerPriority } from "./lib/playerPriority.mjs";
import { rawHeader, rawPictures } from "./lib/rawVideo.mjs";

/** What is looked at and kept at a time. The app counts in the same blocks (`BLOCK_SECS` in cutout.rs). */
export const BLOCK_SECS = 4;
/** What the job takes at its most, with room: it waits for it instead of making the computer swap. */
const MEMORY = 1.2 * 1024 ** 3;
const TELL_MS = 400;
/** Half the computer at most, and the rest for the window and the player. */
const threads = () => Math.max(1, Math.min(4, Math.floor(os.cpus().length / 3)));

/** Runs ffmpeg with pipes; `ended` answers how it went. */
function pipe(renderer, args) {
  const child = renderer.RenderInternals.callFf({ bin: "ffmpeg", args, indent: false, logLevel: "error", binariesDirectory: null, cancelSignal: undefined, options: { reject: false, buffer: false } });
  let errors = "";
  child.stderr?.on("data", (d) => {
    errors = (errors + d).slice(-2000);
  });
  return { child, ended: child.then((r) => ({ ok: r.exitCode === 0, errors: errors.trim() })) };
}

/** Pieces of a fixed size from a stream, in order; null at its end. */
function pieces(stream, bytes) {
  const it = stream[Symbol.asyncIterator]();
  let rest = [];
  let have = 0;
  return async () => {
    while (have < bytes) {
      const { value, done } = await it.next();
      if (done) return null;
      rest.push(value);
      have += value.length;
    }
    const all = rest.length === 1 ? rest[0] : Buffer.concat(rest, have);
    rest = have > bytes ? [all.subarray(bytes)] : [];
    have -= bytes;
    return all.subarray(0, bytes);
  };
}

/** Waits for room when the pipe is full, and not for good when what reads it is gone. */
async function write(stream, buf) {
  if (stream.write(buf) || stream.destroyed) return;
  await new Promise((go) => {
    const on = () => {
      for (const e of ["drain", "close", "error"]) stream.off(e, on);
      go();
    };
    for (const e of ["drain", "close", "error"]) stream.on(e, on);
  });
}

/** The size, the rate and the start of a file's picture. */
async function look(renderer, file) {
  const res = await ff(renderer, "ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate:stream_side_data=rotation:format=start_time,duration", "-of", "json", file]);
  const json = JSON.parse(String(res.stdout));
  const s = json.streams?.[0];
  if (!s) throw new Error("This file has no picture.");
  const turned = (s.side_data_list ?? []).some((d) => Math.abs(Number(d.rotation) % 180) === 90);
  const [n, d] = String(s.avg_frame_rate).split("/").map(Number);
  return { width: turned ? s.height : s.width, height: turned ? s.width : s.height, fps: n > 0 && d > 0 ? n / d : 30, start: Number(json.format?.start_time) || 0, end: Number(json.format?.duration) || Infinity };
}

/** When each frame between two moments shows, in seconds from the start of the file, and the two before. */
async function times(renderer, file, start, from, to, end = to + 1) {
  const res = await ff(renderer, "ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,flags", "-read_intervals", `${Math.max(0, from - 1 + start)}%${end + start}`, "-of", "csv=p=0", file]);
  const all = String(res.stdout)
    .split("\n")
    .map((l) => l.split(","))
    // "D": decoded but never shown.
    .filter(([t, flags]) => t && !String(flags).includes("D") && Number.isFinite(Number(t)))
    .map(([t]) => Number(t) - start)
    .sort((a, b) => a - b);
  const inside = all.filter((t) => t >= from - 1e-4 && t < to - 1e-4);
  const gone = all.filter((t) => t < from - 1e-4);
  // Frames are kept in another order than they show in: after a pause, the last one before it can come
  // behind the one that ended the reading, which isn't told.
  const last = inside.at(-1) ?? gone.at(-1) ?? from;
  if (all.at(-1) < to && to - last > 0.5 && end - to < 60) return times(renderer, file, start, from, to, to + (end - to) * 4);
  return { inside, before: gone.at(-1) ?? null, earlier: gone.at(-2) ?? null };
}

async function network(opts) {
  if (opts.testMatte) return null;
  const ort = await import(pathToFileURL(path.join(opts.ortDir, "ort.node.min.mjs")).href);
  const api = ort.InferenceSession ? ort : ort.default;
  api.env.wasm.numThreads = opts.threads ?? threads();
  api.env.wasm.wasmBinary = fs.readFileSync(path.join(opts.ortDir, "ort-wasm-simd-threaded.wasm"));
  const session = await api.InferenceSession.create(fs.readFileSync(opts.model), { executionProviders: ["wasm"] });
  return async (input, net) => {
    const out = await session.run({ [session.inputNames[0]]: new api.Tensor("float32", input, [1, 3, net.height, net.width]) });
    return withoutSpecks(matteOf(out[session.outputNames[0]].data), net);
  };
}

/** For the tests: what is bright is a person, so a matte out of step with its picture shows; or all of it is. */
function brightAsPerson(yuv, width, height, net, all) {
  const out = new Uint8Array(net.width * net.height);
  if (all) return out.fill(255);
  for (let y = 0; y < net.height; y++) for (let x = 0; x < net.width; x++) out[y * net.width + x] = yuv[Math.floor(((y + 0.5) * height) / net.height) * width + Math.floor(((x + 0.5) * width) / net.width)] > 140 ? 255 : 0;
  return out;
}

const blockFile = (opts, n) => path.join(opts.blocksDir, `${n}.mp4`);
/** A block where no frame starts: past the end, or a screen recording in which nothing moved. */
const noneFile = (opts, n) => path.join(opts.blocksDir, `${n}.none`);
const known = (opts, n) => fs.existsSync(blockFile(opts, n)) || fs.existsSync(noneFile(opts, n));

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

const ENCODE = ["-c:v", "libx264", "-preset", "veryfast", "-tune", "fastdecode", "-crf", "20", "-pix_fmt", "yuv420p", "-bf", "0", "-g", "60", "-force_key_frames", "expr:gte(t,n_forced*0.5)"];
const COLORS = ["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"];
// Each frame at its own time: without the source's time base they are rounded to an even rate, and two
// that fall together lose one.
const OWN_TIMES = ["-fps_mode", "passthrough", "-enc_time_base", "-1"];
const TIMES = [...OWN_TIMES, "-video_track_timescale", "90000"];

/** Takes one block's frames and writes them as a video that starts at 0. */
function openBlock(renderer, opts, n, size) {
  const partial = `${blockFile(opts, n)}.partial`;
  const { child, ended } = pipe(renderer, ["-y", "-f", "matroska", "-i", "pipe:0", ...ENCODE, "-threads", String(threads()), ...COLORS, ...TIMES, "-f", "mp4", partial]);
  child.stdin.on("error", () => undefined);
  const before = rawPictures();
  const head = rawHeader(size.width, size.height * 2);
  let first = true;
  return {
    async put(secs, picture) {
      if (first) await write(child.stdin, head);
      first = false;
      await write(child.stdin, before(Math.max(0, secs - n * BLOCK_SECS), picture.length));
      await write(child.stdin, Buffer.from(picture));
    },
    async close() {
      child.stdin.end();
      const { ok, errors } = await ended;
      if (!ok) {
        fs.rmSync(partial, { force: true });
        throw new Error(`The cutout couldn't be written: ${errors}`);
      }
      fs.renameSync(partial, blockFile(opts, n));
    },
  };
}

/** Looks at a group of blocks that follow one another and writes each. */
async function cutRun(renderer, opts, group, size, info, run, pace) {
  const from = group[0] * BLOCK_SECS;
  const to = (group.at(-1) + 1) * BLOCK_SECS;
  const { inside, before, earlier } = await times(renderer, opts.file, info.start, from, to);
  const none = () => {
    for (const n of group) if (!fs.existsSync(blockFile(opts, n))) fs.writeFileSync(noneFile(opts, n), "");
  };
  // What is on screen as it starts is a frame from before: it goes first, at the start.
  const late = before !== null && (inside[0] ?? to) > from + 1e-3 && from < info.end;
  if (!inside.length && !late) {
    none();
    return {};
  }
  const shown = late ? [from, ...inside] : inside;
  const net = netSize(size.width, size.height);
  // Between the frame before and the first one: exactly that one comes out first, whatever its time rounds to.
  const first = late ? before : inside[0];
  const prior = late ? earlier : before;
  const seek = prior === null ? 0 : (prior + first) / 2;
  const { child, ended } = pipe(renderer, [
    ...(opts.hdr ? [] : ["-hwaccel", "auto"]),
    "-threads", String(threads()),
    ...(seek > 0 ? ["-ss", seek.toFixed(6)] : []),
    "-i", opts.file,
    "-an", "-sn", "-frames:v", String(shown.length),
    "-vf", `scale=${size.width}:${size.height}:flags=bilinear${opts.hdr ? `,${opts.hdr}` : ""},format=yuv420p`,
    ...OWN_TIMES, "-c:v", "rawvideo", "-f", "image2pipe", "pipe:1",
  ]);
  const next = pieces(child.stdout, (size.width * size.height * 3) / 2);
  const stride = strideOf(info.fps);
  const input = new Float32Array(net.width * net.height * 3);
  const pictures = new Map();
  const mattes = new Map();
  const frame = Buffer.alloc(size.width * size.height * 3);
  let block = null;
  let written = 0;
  let read = 0;
  let looked = 0;
  let people = 0;
  const lookAt = async (i) => {
    await pace.between();
    looked++;
    const yuv = pictures.get(i);
    return run ? run(netInput(yuv, size.width, size.height, net, input), net) : brightAsPerson(yuv, size.width, size.height, net, opts.testMatte === "all");
  };
  const put = async (i) => {
    const now = mattes.get(i);
    const a = mattes.get(i - 1);
    const b = mattes.get(i + 1);
    const matte = a && b && run ? steady(a, now, b) : now;
    people = Math.max(people, share(matte));
    const n = Math.min(group.at(-1), Math.max(group[0], Math.floor((shown[i] + 1e-4) / BLOCK_SECS)));
    if (block?.n !== n) {
      await block?.out.close();
      block = { n, out: openBlock(renderer, opts, n, size) };
      // Every block has a picture from its very start, the one that was showing: joined, a block that
      // started later would be moved to its start.
      if (i > 0 && shown[i] > n * BLOCK_SECS + 1e-4) await block.out.put(n * BLOCK_SECS, frame);
    }
    await block.out.put(shown[i], stack(pictures.get(i), size.width, size.height, matte, net, frame));
    pictures.delete(i);
    mattes.delete(i - 1);
    written++;
    pace.tell(1);
  };
  try {
    const more = async () => {
      const picture = await next();
      if (!picture) return false;
      pictures.set(read++, picture);
      return true;
    };
    if (!(await more())) return {};
    mattes.set(0, await lookAt(0));
    let at = 0;
    for (;;) {
      while (read <= at + stride && (await more()));
      const to = Math.min(at + stride, read - 1);
      if (to === at) break;
      const last = await lookAt(to);
      mattes.set(to, last);
      await fillBetween(at, to, mattes.get(at), last, lookAt, mattes);
      // The last one waits for its neighbour.
      for (let i = written; i < to; i++) await put(i);
      at = to;
    }
    while (written < read) await put(written);
    await block?.out.close();
    none();
  } finally {
    child.stdout.destroy();
    child.kill();
    const { errors } = await ended;
    if (read === 0 && errors) throw new Error(`The video couldn't be read: ${errors}`);
  }
  return { looked, people };
}

/** The blocks one after another at their own times, with nothing between those that aren't there. */
async function join(renderer, opts, blocks, size) {
  const blank = path.join(opts.blocksDir, "blank.mp4");
  const gap = (secs) => `file '${path.basename(blank)}'\nduration ${secs}\n`;
  const { child, ended } = pipe(renderer, ["-y", "-f", "matroska", "-i", "pipe:0", ...ENCODE, "-threads", String(threads()), ...COLORS, ...TIMES, "-f", "mp4", blank]);
  child.stdin.on("error", () => undefined);
  const empty = Buffer.alloc(size.width * size.height * 3, 16).fill(128, size.width * size.height * 2);
  await write(child.stdin, rawHeader(size.width, size.height * 2));
  await write(child.stdin, rawPictures()(0, empty.length));
  child.stdin.end(empty);
  const made = await ended;
  if (!made.ok) throw new Error(`The cutout couldn't be written: ${made.errors}`);
  let at = 0;
  let list = "ffconcat version 1.0\n";
  for (const n of blocks) {
    // Looked at and without a frame of its own: the one before it goes on.
    let last = n;
    while (fs.existsSync(noneFile(opts, last + 1)) && opts.blocks.includes(last + 1)) last++;
    if (n > at) list += gap((n - at) * BLOCK_SECS);
    list += `file '${n}.mp4'\nduration ${(last - n + 1) * BLOCK_SECS}\n`;
    at = last + 1;
  }
  const listed = path.join(opts.blocksDir, `${path.basename(opts.output)}.partial`);
  fs.writeFileSync(listed, list);
  const partial = `${opts.output}.partial`;
  try {
    await ff(renderer, "ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", listed, "-c", "copy", "-video_track_timescale", "90000", "-movflags", "+faststart", "-f", "mp4", partial]);
    fs.renameSync(partial, opts.output);
  } finally {
    for (const f of [listed, blank, partial]) fs.rmSync(f, { force: true });
  }
}

/** Waits behind the player and says how far it is. */
function pacer(total) {
  const onWait = (stage) => emit({ type: "progress", stage, progress: total.frames ? total.done / total.frames : 0, renderedFrames: total.done, totalFrames: total.frames });
  const between = playerPriority({ root: sharedRoot(runtimeDir), onWait });
  let told = 0;
  return {
    between,
    tell(n) {
      total.done += n;
      if (Date.now() - told < TELL_MS && total.done < total.frames) return;
      told = Date.now();
      emit({ type: "progress", stage: "cutout", progress: Math.min(1, total.done / Math.max(1, total.frames)), renderedFrames: total.done, totalFrames: total.frames });
    },
  };
}

async function prepare(renderer, opts) {
  fs.mkdirSync(opts.blocksDir, { recursive: true });
  const info = await look(renderer, opts.file);
  const size = packSize(info.width, info.height, opts.side);
  // Past the end of the file there is nothing to look at.
  const wanted = opts.blocks;
  const missing = wanted.filter((n) => !known(opts, n));
  let looked = 0;
  let people = 0;
  if (missing.length) {
    await waitForMemory(MEMORY, { onWait: (stage) => emit({ type: "progress", stage, progress: 0 }), maxWaitMs: 30 * 60_000 });
    const total = { done: 0, frames: Math.max(1, Math.round(missing.length * BLOCK_SECS * info.fps)) };
    const pace = pacer(total);
    pace.tell(0);
    const run = await network(opts);
    for (const group of runsOf(missing)) {
      const r = await cutRun(renderer, opts, group, size, info, run, pace);
      looked += r.looked ?? 0;
      people = Math.max(people, r.people ?? 0);
    }
    if (opts.peak) emit({ type: "progress", stage: "peak", progress: process.resourceUsage().maxRSS / 1024 });
  }
  const there = wanted.filter((n) => fs.existsSync(blockFile(opts, n)));
  if (!there.length) throw new Error("There is nothing of this video to look at there.");
  await join(renderer, opts, there, size);
  return { output: opts.output, looked, people, ...size };
}

/** A photo: the picture above and its matte below, in a PNG. */
async function photo(renderer, opts) {
  const { size, rgba, matte, people } = await readPhoto(renderer, opts);
  const area = size.width * size.height * 4;
  const out = Buffer.alloc(area * 2, 255);
  for (let i = 0; i < area; i += 4) {
    for (let c = 0; c < 3; c++) {
      out[i + c] = rgba[i + c];
      out[area + i + c] = matte[i >> 2];
    }
  }
  await savePng(renderer, opts.output, out, size.width, size.height * 2);
  return { output: opts.output, looked: 1, people, ...size };
}

async function readPhoto(renderer, opts) {
  const info = await look(renderer, opts.file);
  const size = packSize(info.width, info.height, opts.side);
  const { child, ended } = pipe(renderer, ["-i", opts.file, "-frames:v", "1", "-vf", `scale=${size.width}:${size.height}:flags=bicubic,format=rgba`, "-c:v", "rawvideo", "-f", "image2pipe", "pipe:1"]);
  const rgba = await pieces(child.stdout, size.width * size.height * 4)();
  const { errors } = await ended;
  if (!rgba) throw new Error(`The picture couldn't be read${errors ? `: ${errors}` : "."}`);
  const net = netSize(size.width, size.height);
  const run = await network(opts);
  const input = netInputRgba(rgba, size.width, size.height, net);
  const small = run ? await run(input, net) : new Uint8Array(net.width * net.height).fill(255);
  const matte = enlarge(small, net, size.width, size.height);
  // What was already transparent stays so.
  for (let i = 0; i < matte.length; i++) matte[i] = (matte[i] * rgba[i * 4 + 3]) / 255;
  return { size, rgba, matte, people: share(small), run, input, net };
}

/** The milliseconds the computer's processors have been idle, and all of them. */
function processors() {
  const times = os.cpus().map((c) => c.times);
  return [times.reduce((n, t) => n + t.idle, 0), times.reduce((n, t) => n + t.idle + t.user + t.sys + t.nice + t.irq, 0)];
}

/** One frame with only its people, and what each frame costs here. */
async function attempt(renderer, opts) {
  if (opts.photo) {
    const { size, rgba, matte, people } = await readPhoto(renderer, opts);
    for (let i = 0; i < matte.length; i++) rgba[i * 4 + 3] = matte[i];
    await savePng(renderer, opts.output, rgba, size.width, size.height);
    return { output: opts.output, people, msPerLook: 0, msPerFrame: 0, looks: 1, others: 0, ...size };
  }
  const info = await look(renderer, opts.file);
  const size = packSize(info.width, info.height, opts.side);
  const net = netSize(size.width, size.height);
  const stride = strideOf(info.fps);
  /** The frame on screen at a moment, the last one that has started, and the next ones. */
  const framesAt = async (secs, count) => {
    const { inside, before } = await times(renderer, opts.file, info.start, Math.max(0, secs - 0.5), secs + 0.5);
    const i = Math.max(0, inside.findLastIndex((t) => t <= secs + 1e-3));
    const prev = i > 0 ? inside[i - 1] : before;
    const seek = inside.length ? (prev === null ? 0 : (prev + inside[i]) / 2) : secs;
    const { child, ended } = pipe(renderer, [...(seek > 0 ? ["-ss", seek.toFixed(6)] : []), "-i", opts.file, "-an", "-sn", "-frames:v", String(count), "-vf", `scale=${size.width}:${size.height}:flags=bilinear${opts.hdr ? `,${opts.hdr}` : ""},format=yuv420p`, "-c:v", "rawvideo", "-f", "image2pipe", "pipe:1"]);
    const next = pieces(child.stdout, (size.width * size.height * 3) / 2);
    const got = [];
    for (let yuv = await next(); yuv; yuv = await next()) got.push(yuv);
    const { errors } = await ended;
    return { got, errors };
  };
  const { got, errors } = await framesAt(opts.atSecs, stride + 1);
  const [yuv] = got;
  if (!yuv) throw new Error(`The video couldn't be read there${errors ? `: ${errors}` : "."}`);
  const run = await network(opts);
  const spent = [];
  let others = 0;
  let total = 0;
  const lookAt = async (picture) => {
    if (!run) return brightAsPerson(picture, size.width, size.height, net, opts.testMatte === "all");
    const input = netInput(picture, size.width, size.height, net);
    const [idle, all] = processors();
    const own = process.cpuUsage();
    const t = performance.now();
    const out = await run(input, net);
    spent.push(performance.now() - t);
    const [idleNow, allNow] = processors();
    const { user, system } = process.cpuUsage(own);
    total += allNow - all;
    others += allNow - all - (idleNow - idle) - (user + system) / 1000;
    return out;
  };
  // The first run of the network is slower than the rest.
  if (run) await lookAt(yuv);
  spent.length = 0;
  const matte = await lookAt(yuv);
  // How much it moves there and in two other places says how many frames will need a look.
  const moves = got.length > 1 ? [!alike(matte, await lookAt(got.at(-1)))] : [];
  for (const part of [0.25, 0.75]) {
    const there = (await framesAt(info.end * part, stride + 1)).got;
    if (there.length > 1) moves.push(!alike(await lookAt(there[0]), await lookAt(there.at(-1))));
  }
  const t = performance.now();
  const frame = stack(yuv, size.width, size.height, matte, net, Buffer.alloc(size.width * size.height * 3));
  const writing = performance.now() - t;
  await savePerson(renderer, opts, frame, size);
  return { output: opts.output, people: share(matte), msPerLook: median(spent), msPerFrame: writing, looks: looksFor(moves, stride), others: total > 0 ? Math.min(1, Math.max(0, others / total)) : 0, ...size };
}

/** The picture with the rest transparent, as a PNG. */
async function savePerson(renderer, opts, frame, { width, height }) {
  const rgba = Buffer.alloc(width * height * 4);
  const area = width * height;
  const u0 = area * 2;
  const v0 = u0 + area / 2;
  const cw = width >> 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const c = (y >> 1) * cw + (x >> 1);
      const l = 1.164 * (frame[p] - 16);
      const u = frame[u0 + c] - 128;
      const v = frame[v0 + c] - 128;
      const put = (k, value) => {
        rgba[p * 4 + k] = Math.min(255, Math.max(0, value));
      };
      put(0, l + 1.793 * v);
      put(1, l - 0.213 * u - 0.533 * v);
      put(2, l + 2.112 * u);
      put(3, ((frame[area + p] - 16) * 255) / 219);
    }
  }
  await savePng(renderer, opts.output, rgba, width, height);
}

async function savePng(renderer, output, rgba, width, height) {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const { child, ended } = pipe(renderer, ["-y", "-f", "image2pipe", "-c:v", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`, "-frame_size", String(rgba.length), "-i", "pipe:0", "-frames:v", "1", "-update", "1", "-f", "image2", output]);
  child.stdin.on("error", () => undefined);
  child.stdin.end(rgba);
  const { ok, errors } = await ended;
  if (!ok) throw new Error(`The picture couldn't be written: ${errors}`);
}

async function main() {
  lowerPriority();
  const { projectDir, opts } = readRequest();
  const renderer = await loadPackage("@remotion/renderer", projectDir, true);
  const done = opts.task === "try" ? await attempt(renderer, opts) : opts.photo ? await photo(renderer, opts) : await prepare(renderer, opts);
  emit({ type: "done", ...done });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) runTask(main);
