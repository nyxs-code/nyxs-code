// Sound read and written as it goes, so a two-hour file never sits whole in memory.
import fs from "node:fs";
import zlib from "node:zlib";
import { TO_STEREO } from "./monoLevel.mjs";

export const SR = 48000;
/** Before a seek's target: a compressed sound needs a moment to decode right. */
const SETTLE_SECS = 1;

/**
 * ffmpeg's arguments for a file's sound from `from` to `to` (samples at 48 kHz), in stereo. A sound
 * that starts late or has holes (a phone's recording) is filled with silence, so every sample stays at
 * its time in the file. Only a video is jumped into, since reading it whole could take minutes; a jump
 * inside an MP3 lands a few samples off.
 */
export function readArgs(file, kind, from, to) {
  const jump = kind === "video" ? Math.max(0, Math.floor(from / SR) - SETTLE_SECS) : 0;
  const start = from - jump * SR;
  return [
    "-v", "error", "-nostdin",
    ...(jump ? ["-ss", String(jump)] : []),
    "-i", file, "-vn",
    "-af", `aresample=${SR}:async=1:first_pts=0,atrim=start_sample=${start}:end_sample=${start + to - from},${TO_STEREO}`,
    "-c:a", "pcm_s16le", "-f", "wav", "pipe:1",
  ];
}

/** ffmpeg's arguments to write stereo 16-bit samples arriving on its input as an .m4a. Its own AAC
 *  encoder takes six times longer than this one, which Remotion's builds bring for every system. */
export function writeArgs(output) {
  return ["-v", "error", "-y", "-f", "s16le", "-ar", String(SR), "-ac", "2", "-i", "pipe:0", "-c:a", "libfdk_aac", "-b:a", "192k", "-movflags", "+faststart", "-f", "mp4", output];
}

/** Where the samples start in a WAV that is still being written. Null until its header is whole. */
export function wavStart(buf) {
  if (buf.length < 12) return null;
  if (buf.toString("latin1", 0, 4) !== "RIFF") throw new Error("Not a WAV.");
  let at = 12;
  while (at + 8 <= buf.length) {
    if (buf.toString("latin1", at, at + 4) === "data") return at + 8;
    const size = buf.readUInt32LE(at + 4);
    at += 8 + size + (size % 2);
  }
  return null;
}

/** Hands out the stereo samples of a WAV arriving through `stream`, as many at a time as asked for. */
export class PcmReader {
  constructor(stream) {
    this.chunks = stream[Symbol.asyncIterator]();
    this.rest = Buffer.alloc(0);
    this.started = false;
    this.got = 0;
  }

  async #more() {
    const { value, done } = await this.chunks.next();
    return done ? null : value;
  }

  /** `n` samples per channel; silence past the sound's end. */
  async read(n) {
    const want = n * 4;
    const parts = [];
    let have = 0;
    const take = (buf) => {
      const some = buf.subarray(0, want - have);
      parts.push(some);
      have += some.length;
      this.rest = buf.subarray(some.length);
    };
    while (!this.started) {
      const at = wavStart(this.rest);
      if (at !== null) {
        this.rest = this.rest.subarray(at);
        this.started = true;
        break;
      }
      const more = await this.#more();
      if (!more) break;
      this.rest = Buffer.concat([this.rest, more]);
    }
    if (this.started) {
      take(this.rest);
      while (have < want) {
        const more = await this.#more();
        if (!more) break;
        take(more);
      }
    }
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    const frames = Math.floor(have / 4);
    // A copy of its own: samples are read two bytes at a time, from an even place.
    const pairs = new Int16Array(Uint8Array.from(Buffer.concat(parts)).buffer, 0, frames * 2);
    for (let i = 0; i < frames; i++) {
      l[i] = pairs[2 * i] / 32768;
      r[i] = pairs[2 * i + 1] / 32768;
    }
    this.got += frames;
    return [l, r];
  }
}

const toInt = (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)));

/** Stereo samples as the 16-bit pairs a player reads. */
export function interleave(l, r) {
  const pairs = new Int16Array(l.length * 2);
  for (let i = 0; i < l.length; i++) {
    pairs[2 * i] = toInt(l[i]);
    pairs[2 * i + 1] = toInt(r[i]);
  }
  return Buffer.from(pairs.buffer);
}

const MAGIC = "NYXCLEAN1";

/** Keeps a block of clean voice, exact: the difference from each sample to the next, which for a voice
 *  with its pauses silent takes about half the room. One channel when both are the same. */
export function packBlock(channels) {
  const [l, r] = channels;
  const mono = !r || l.every((v, i) => v === r[i]);
  const list = mono ? [l] : [l, r];
  const n = l.length;
  const body = Buffer.allocUnsafe(list.length * n * 2);
  list.forEach((x, c) => {
    const lows = c * n * 2;
    const highs = lows + n;
    let before = 0;
    for (let i = 0; i < n; i++) {
      const v = toInt(x[i]);
      const d = (v - before) & 0xffff;
      body[lows + i] = d & 0xff;
      body[highs + i] = d >> 8;
      before = v;
    }
  });
  const head = Buffer.alloc(MAGIC.length + 5);
  head.write(MAGIC, "latin1");
  head.writeUInt8(list.length, MAGIC.length);
  head.writeUInt32LE(n, MAGIC.length + 1);
  return Buffer.concat([head, zlib.deflateRawSync(body, { level: 3 })]);
}

/** The block back, as two channels. Null when the file isn't whole. */
export function unpackBlock(buf) {
  try {
    if (buf.toString("latin1", 0, MAGIC.length) !== MAGIC) return null;
    const count = buf.readUInt8(MAGIC.length);
    const n = buf.readUInt32LE(MAGIC.length + 1);
    const body = zlib.inflateRawSync(buf.subarray(MAGIC.length + 5));
    if (body.length !== count * n * 2) return null;
    const out = Array.from({ length: count }, (_, c) => {
      const x = new Float32Array(n);
      const lows = c * n * 2;
      let v = 0;
      for (let i = 0; i < n; i++) {
        v = (v + body[lows + i] + (body[lows + n + i] << 8)) & 0xffff;
        x[i] = ((v << 16) >> 16) / 32767;
      }
      return x;
    });
    return count === 1 ? [out[0], out[0]] : out;
  } catch {
    return null;
  }
}

/** Writes beside the file and renames, so a stopped process never leaves half of it. */
export function writeWhole(file, data) {
  const part = `${file}.partial`;
  fs.writeFileSync(part, data);
  fs.renameSync(part, file);
}
