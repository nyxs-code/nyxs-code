import { describe, expect, it } from "vitest";
import { beatsByEar, beatsByNetwork, describeBeats } from "../../../../src-tauri/resources/video-template/nyxs/lib/beatTrack.mjs";
import { BANDS, FRAMES_PER_SEC, melSpectrum, RATE } from "../../../../src-tauri/resources/video-template/nyxs/lib/melSpectrum.mjs";

/** Drums at 120 beats per minute from 0.25 s: a low one first of every four, and noise that never changes. */
function drums(secs: number): Float32Array {
  const x = new Float32Array(Math.round(secs * RATE));
  let seed = 1;
  for (let i = 0; i < x.length; i++) {
    seed = (seed * 16807) % 2147483647;
    x[i] = (seed / 2147483647 - 0.5) * 0.01;
  }
  for (let b = 0; 0.25 + b * 0.5 < secs; b++) {
    const at = Math.round((0.25 + b * 0.5) * RATE);
    for (let i = 0; i < 2200 && at + i < x.length; i++) {
      const fade = Math.exp(-i / 500);
      x[at + i] += 0.4 * fade * Math.sin((2 * Math.PI * 1800 * i) / RATE) + (b % 4 === 0 ? 0.8 * fade * Math.sin((2 * Math.PI * 70 * i) / RATE) : 0);
    }
  }
  return x;
}

describe("the beats of a sound", () => {
  it("hears a tone in its own band", () => {
    const tone = Float32Array.from({ length: RATE }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / RATE));
    const { frames, mel } = melSpectrum(tone);
    expect(frames).toBe(51);
    const middle = [...mel.subarray(25 * BANDS, 26 * BANDS)];
    expect(middle.indexOf(Math.max(...middle))).toBe(15);
  });

  it("finds them by ear, with the strong ones", () => {
    const { frames, mel } = melSpectrum(drums(20));
    const found = describeBeats(beatsByEar(mel, frames), 20);
    expect(found.clear).toBe(true);
    expect(found.meter).toBe(4);
    expect(Math.abs(found.bpm - 120)).toBeLessThan(1.5);
    const strong = found.beats.filter((_: number, i: number) => found.places[i] === 0);
    expect(strong.length).toBeGreaterThan(6);
    for (const t of strong) expect(Math.abs((((t - 0.25) % 2) + 3) % 2 - 1)).toBeLessThan(0.07);
  });

  it("says there is none in plain noise", () => {
    let seed = 7;
    const noise = Float32Array.from({ length: RATE * 20 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.5);
    const { frames, mel } = melSpectrum(noise);
    expect(describeBeats(beatsByEar(mel, frames), 20).clear).toBe(false);
  });

  it("joins what the network says of each stretch", async () => {
    const frames = 4000;
    // A network that answers with what it was given: one band marks the beats and another the strong ones.
    const mel = new Float32Array(frames * BANDS).fill(-5);
    for (let f = 20, b = 0; f < frames; f += 25, b++) {
      mel[f * BANDS] = 3;
      if (b % 3 === 0) mel[f * BANDS + 1] = 3;
    }
    const sizes: number[] = [];
    const run = async (part: Float32Array, n: number) => {
      sizes.push(n);
      const band = (k: number) => Float32Array.from({ length: n }, (_, i) => part[i * BANDS + k] || -5);
      return { beat: band(0), downbeat: band(1) };
    };
    const found = describeBeats(await beatsByNetwork(run, mel, frames), frames / FRAMES_PER_SEC);
    expect(sizes.every((n) => n === 1500)).toBe(true);
    expect(found).toMatchObject({ bpm: 120, meter: 3, clear: true });
    expect(found.beats).toHaveLength(160);
    expect(found.beats[1] - found.beats[0]).toBeCloseTo(0.5);
    expect(found.places.slice(0, 4)).toEqual([0, 1, 2, 0]);
  });

  it("fills a missed beat, drops an extra one and slows a count that is twice too fast", () => {
    const even = Array.from({ length: 40 }, (_, i) => i * 0.5);
    const times = [...even.slice(0, 10), ...even.slice(11), 7.1].sort((a, b) => a - b);
    const song = describeBeats({ beats: times, strong: [0, 2, 4] }, 20);
    expect(song.beats).toEqual(even);
    const fast = Array.from({ length: 80 }, (_, i) => i * 0.21);
    const slow = describeBeats({ beats: fast, strong: fast.filter((_, i) => i % 4 === 0) }, 17);
    expect(slow.bpm).toBeCloseTo(142.9, 0);
    expect(slow.meter).toBe(2);
    expect(describeBeats({ beats: [1, 2], strong: [] }, 60)).toMatchObject({ clear: false, beats: [] });
  });
});
