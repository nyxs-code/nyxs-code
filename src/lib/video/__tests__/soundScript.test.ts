import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { BANDS, HOP, LEAD, LOW_BINS, TAIL, bandWidths, cleanStretch } from "../../../../src-tauri/resources/video-template/nyxs/lib/denoise.mjs";
import { gainFor, LoudnessMeter, TARGET_LUFS } from "../../../../src-tauri/resources/video-template/nyxs/lib/loudnessMeter.mjs";
import { interleave, packBlock, PcmReader, readArgs, unpackBlock, wavStart } from "../../../../src-tauri/resources/video-template/nyxs/lib/pcm.mjs";
import { limit, measureLufs } from "../../../../src-tauri/resources/video-template/nyxs/lib/synth.mjs";
import { gainThatArrives, louder } from "../../../../src-tauri/resources/video-template/nyxs/sound.mjs";

const SR = 48000;
const sound = (secs: number, fn: (t: number) => number) => Float32Array.from({ length: Math.round(secs * SR) }, (_, i) => fn(i / SR));
const voice = (t: number) => 0.3 * Math.sin(2 * Math.PI * 220 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t)) + 0.05 * Math.sin(2 * Math.PI * 7000 * t);
const worst = (a: Float32Array, b: Float32Array) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);

/** A network that keeps everything (or nothing) and remembers how much it was given. */
function network(keep: number) {
  const seen: number[] = [];
  const run = async (_erb: Float32Array, _low: Float32Array, frames: number) => {
    seen.push(frames);
    const coefs = new Float32Array(5 * frames * LOW_BINS * 2);
    // The third of the five frames is the one being rebuilt.
    for (let i = 0; i < frames * LOW_BINS; i++) coefs[2 * (2 * frames * LOW_BINS + i)] = keep;
    return { mask: new Float32Array(frames * BANDS).fill(keep), coefs };
  };
  return { run, seen };
}

describe("cleaning a stretch", () => {
  it("shares the bins among the bands", () => {
    const widths: number[] = bandWidths();
    expect(widths).toHaveLength(BANDS);
    expect(Math.min(...widths)).toBe(2);
    expect(widths.reduce((a, b) => a + b, 0)).toBe(481);
  });

  it("gives back the same sound, at the same place, when the network keeps it all", async () => {
    const l = sound(8, voice);
    const r = l.map((v) => v * -0.5);
    const net = network(1);
    for (const [from, to] of [[0, SR], [7 * SR, 7 * SR + 9600]]) {
      const [a, b] = await cleanStretch(net.run, [l, r], from, to);
      expect(worst(a, l.subarray(from, to))).toBeLessThan(1e-6);
      expect(worst(b, r.subarray(from, to))).toBeLessThan(1e-6);
    }
    // It listens for two seconds before the stretch, when there are any.
    expect(net.seen[1]).toBe(200 + 9600 / HOP + 5);
    expect(LEAD).toBeGreaterThan(200 * HOP);
    expect(TAIL).toBeGreaterThan(0);
  });

  it("leaves silence when it keeps nothing", async () => {
    const [a] = await cleanStretch(network(0).run, [sound(1, voice)], 0, SR / 2);
    expect(Math.max(...a.map(Math.abs))).toBe(0);
  });
});

describe("the samples", () => {
  it("keeps a clean block exact, in one channel when both are the same", () => {
    const l = sound(0.2, voice);
    const r = l.map((v) => v / 3);
    const two = packBlock([l, r]);
    const [a, b] = unpackBlock(two)!;
    expect(worst(a, l)).toBeLessThan(1 / 32767);
    expect(worst(b, r)).toBeLessThan(1 / 32767);
    expect(packBlock([l, l]).length).toBeLessThan(two.length * 0.7);
    expect(unpackBlock(two.subarray(0, two.length - 40))).toBeNull();
    expect(unpackBlock(Buffer.from("something else"))).toBeNull();
  });

  it("reads a WAV that arrives in any pieces, and silence after its end", async () => {
    const l = sound(0.01, voice);
    const body = interleave(l, l);
    // ffmpeg puts a LIST before the samples, and writing to a pipe it can't say how many there are.
    const head = Buffer.alloc(30);
    head.write("RIFF", 0);
    head.write("WAVE", 8);
    head.write("LIST", 12);
    head.writeUInt32LE(2, 16);
    head.write("data", 22);
    head.writeUInt32LE(0xffffffff, 26);
    const wav = Buffer.concat([head, body]);
    expect(wavStart(wav)).toBe(30);
    const pieces = [];
    for (let i = 0; i < wav.length; i += 7) pieces.push(wav.subarray(i, i + 7));
    const reader = new PcmReader(Readable.from(pieces));
    const [a] = await reader.read(100);
    const [b, c] = await reader.read(l.length);
    expect(worst(a, l.subarray(0, 100))).toBeLessThan(1e-4);
    expect(worst(b.subarray(0, l.length - 100), l.subarray(100))).toBeLessThan(1e-4);
    expect(c.subarray(l.length - 100).every((v: number) => v === 0)).toBe(true);
    expect(reader.got).toBe(l.length);
  });

  it("jumps inside a video and reads a sound from its start", () => {
    const at = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
    const video = readArgs("f.mp4", "video", 60 * SR, 90 * SR);
    expect(at(video, "-ss")).toBe("59");
    expect(at(video, "-af")).toContain(`start_sample=${SR}:end_sample=${31 * SR}`);
    const audio = readArgs("f.mp3", "audio", 60 * SR, 90 * SR);
    expect(audio).not.toContain("-ss");
    expect(at(audio, "-af")).toContain(`start_sample=${60 * SR}:end_sample=${90 * SR}`);
  });
});

describe("the common volume", () => {
  it("measures the same heard whole or in pieces, and the same as the music's meter", () => {
    const l = sound(6, voice);
    const meter = new LoudnessMeter();
    for (let i = 0; i < l.length; i += 10007) meter.add([l.subarray(i, i + 10007), l.subarray(i, i + 10007)]);
    const { lufs, peakDb } = meter.result();
    expect(lufs).toBeCloseTo(measureLufs({ l, r: l, length: l.length }), 1);
    expect(peakDb).toBeLessThan(0);
    expect(new LoudnessMeter().result().lufs).toBe(-70);
  });

  it("brings every voice to it, without squeezing its peaks or raising silence", () => {
    expect(gainFor({ lufs: -24, peakDb: -12 })).toBe(8);
    expect(gainFor({ lufs: -9, peakDb: -1 })).toBe(TARGET_LUFS + 9);
    expect(gainFor({ lufs: TARGET_LUFS, peakDb: -3 })).toBe(0);
    // Loud peaks leave less room.
    expect(gainFor({ lufs: -30, peakDb: -2 })).toBe(12.5);
    expect(gainFor({ lufs: -30, peakDb: 5 })).toBe(5.5);
    expect(gainFor({ lufs: -30, peakDb: 11 })).toBe(0);
    expect(gainFor({ lufs: -62, peakDb: -50 })).toBeNull();
  });

  it("holds a peak without lowering the rest of the sound", () => {
    const l = sound(2, (t) => 0.2 * Math.sin(2 * Math.PI * 220 * t));
    const before = l.slice();
    for (let i = SR; i < SR + 48; i++) l[i] = 1;
    limit({ l, r: l.slice(), length: l.length }, 0.5);
    expect(Math.max(...l.subarray(SR, SR + 48))).toBeLessThanOrEqual(0.5 + 1e-6);
    expect(worst(l.subarray(0, SR * 0.5), before.subarray(0, SR * 0.5))).toBeLessThan(1e-3);
    expect(worst(l.subarray(SR * 1.6), before.subarray(SR * 1.6))).toBeLessThan(1e-3);
  });

  it("leaves a voice with knocks as loud as one without them", () => {
    const loudness = (l: Float32Array) => {
      const meter = new LoudnessMeter();
      meter.add([l, l]);
      const heard = meter.result();
      const [a, b] = louder(null, [l, l], null, 10 ** (gainThatArrives(heard, [[l, l]])! / 20));
      const after = new LoudnessMeter();
      after.add([a, b]);
      return after.result();
    };
    const quiet = sound(8, (t) => 0.2 * voice(t));
    const knocks = quiet.map((v, i) => (i % (2 * SR) < 240 ? v + 0.7 * Math.sin((2 * Math.PI * 900 * i) / SR) : v));
    for (const l of [quiet, knocks]) {
      const { lufs, peakDb } = loudness(l);
      expect(Math.abs(lufs - TARGET_LUFS)).toBeLessThan(0.5);
      expect(peakDb).toBeLessThan(-1.4);
    }
  });
});
