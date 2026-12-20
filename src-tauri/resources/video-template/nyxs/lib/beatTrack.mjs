// The beats of a song. Two finders over the same spectrum: a small network (Beat This!, CPJKU, MIT),
// which runs elsewhere and is handed over as `run`, and one of our own for a computer without it, worse
// with music that has no drums.
import { BANDS, FRAMES_PER_SEC } from "./melSpectrum.mjs";

const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1] ?? 0;
const gapsOf = (times) => times.slice(1).map((t, i) => t - times[i]);

/** The network hears 30 s at a time and isn't sure of the ends, so stretches overlap. */
const STRETCH = 1500;
const EDGE = 6;

/** Peaks that stand out within 70 ms at each side and the network believes in. */
function peaks(sure) {
  const out = [];
  for (let i = 0; i < sure.length; i++) {
    if (!(sure[i] > 0)) continue;
    let top = true;
    for (let j = Math.max(0, i - 3); j <= Math.min(sure.length - 1, i + 3); j++) if (sure[j] > sure[i]) top = false;
    if (top && i - (out.at(-1) ?? -9) > 1) out.push(i);
  }
  return out.map((i) => i / FRAMES_PER_SEC);
}

/** @param run (mel, frames) => Promise<{beat, downbeat}>: how sure it is of each, per frame. */
export async function beatsByNetwork(run, mel, frames, report = () => {}) {
  const beat = new Float32Array(frames).fill(-1000);
  const strong = new Float32Array(frames).fill(-1000);
  const step = STRETCH - 2 * EDGE;
  for (let start = -EDGE; start < frames - EDGE; start += step) {
    // The last one ends with the song, so it isn't a short one.
    const from = frames > step ? Math.min(start, frames - (STRETCH - EDGE)) : start;
    const size = Math.min(STRETCH, frames + 2 * EDGE);
    const part = new Float32Array(size * BANDS);
    const a = Math.max(0, from);
    const z = Math.min(frames, from + size);
    part.set(mel.subarray(a * BANDS, z * BANDS), (a - from) * BANDS);
    const out = await run(part, size);
    for (let i = EDGE; i < size - EDGE; i++) {
      if (from + i < 0 || from + i >= frames) continue;
      beat[from + i] = out.beat[i];
      strong[from + i] = out.downbeat[i];
    }
    report(Math.min(1, z / frames));
  }
  return { beats: peaks(beat), strong: peaks(strong) };
}

/** How much the sound rises at each moment, against what is usual around it; and only its low end. */
function onsets(mel, frames) {
  const all = new Float64Array(frames);
  const low = new Float64Array(frames);
  for (let t = 1; t < frames; t++) {
    for (let b = 0; b < BANDS; b++) {
      const up = mel[t * BANDS + b] - mel[(t - 1) * BANDS + b];
      if (up <= 0) continue;
      all[t] += up;
      if (b < 12) low[t] += up;
    }
  }
  const steady = (x) => {
    const half = Math.round(FRAMES_PER_SEC * 0.75);
    const sums = new Float64Array(x.length + 1);
    for (let i = 0; i < x.length; i++) sums[i + 1] = sums[i] + x[i];
    const out = x.map((v, i) => {
      const a = Math.max(0, i - half);
      const z = Math.min(x.length, i + half);
      return Math.max(0, v - (sums[z] - sums[a]) / (z - a));
    });
    const size = Math.sqrt(out.reduce((s, v) => s + v * v, 0) / Math.max(1, out.length)) || 1;
    return out.map((v) => v / size);
  };
  return { all: steady(all), low: steady(low) };
}

/** Our own finder: the tempo that repeats best, then the path of beats that keeps to it and falls on
 *  the loudest rises, and as strong beats the ones of every four with more low end. */
export function beatsByEar(mel, frames) {
  const { all, low } = onsets(mel, frames);
  const x = all.map((v, i) => v + 0.5 * low[i]);
  const longest = Math.min(frames - 1, Math.round(FRAMES_PER_SEC * 4.2));
  const again = new Float64Array(longest + 2);
  for (let lag = 1; lag <= longest; lag++) {
    let sum = 0;
    for (let i = lag; i < frames; i++) sum += x[i] * x[i - lag];
    again[lag] = sum / (frames - lag);
  }
  const heard = (lag) => {
    const i = Math.floor(lag);
    return i + 1 < again.length ? again[i] + (again[i + 1] - again[i]) * (lag - i) : 0;
  };
  let best = 0;
  let period = FRAMES_PER_SEC / 2;
  for (let bpm = 60; bpm <= 190; bpm += 0.25) {
    const lag = (FRAMES_PER_SEC * 60) / bpm;
    const usual = Math.exp(-0.5 * (Math.log2(bpm / 118) / 0.75) ** 2);
    const score = (heard(lag) + 0.5 * heard(2 * lag) + 0.25 * heard(4 * lag)) * usual;
    if (score > best) {
      best = score;
      period = lag;
    }
  }
  const total = new Float64Array(frames);
  const back = new Int32Array(frames).fill(-1);
  for (let i = 0; i < frames; i++) {
    let top = 0;
    for (let lag = Math.round(period / 2); lag <= period * 2 && lag <= i; lag++) {
      const score = total[i - lag] - 12 * Math.log(lag / period) ** 2;
      if (score > top) {
        top = score;
        back[i] = i - lag;
      }
    }
    total[i] = x[i] + top;
  }
  let at = Math.max(0, frames - 1);
  for (let i = Math.max(0, frames - Math.round(period * 1.5)); i < frames; i++) if (total[i] > total[at]) at = i;
  const found = [];
  for (; at >= 0; at = back[at]) found.push(at);
  found.reverse();
  const weight = [0, 0, 0, 0];
  found.forEach((i, n) => (weight[n % 4] += low[i]));
  const first = weight.indexOf(Math.max(...weight));
  const time = (i) => i / FRAMES_PER_SEC;
  // How much more the tempo repeats than any other stretch of time: a voice or noise has none.
  const usual = again.slice(Math.round(period / 2), longest).reduce((s, v) => s + v, 0) / Math.max(1, longest - Math.round(period / 2));
  return { beats: found.map(time), strong: found.filter((_, n) => n % 4 === first).map(time), pulse: heard(period) / (usual || 1) };
}

/** Beats close together or missing in the middle of a steady run are put right. */
function evened(times) {
  const usual = median(gapsOf(times));
  const out = [];
  for (const t of times) {
    const last = out.at(-1);
    if (last === undefined) {
      out.push(t);
      continue;
    }
    const gap = t - last;
    if (gap < usual * 0.6) continue;
    const missing = Math.round(gap / usual);
    if (missing >= 2 && missing <= 4 && Math.abs(gap / missing / usual - 1) < 0.12) for (let i = 1; i < missing; i++) out.push(last + (gap * i) / missing);
    out.push(t);
  }
  return out;
}

const round = (v) => Math.round(v * 1000) / 1000;
/** Nobody counts this fast: it's hearing two beats for each. */
const FASTEST_BPM = 200;

/**
 * What the editor keeps of a song: its beats in seconds, how many go in each bar, which place of its bar
 * each has (0 is the strong one) and whether there is a clear rhythm at all.
 */
export function describeBeats({ beats, strong, pulse }, secs) {
  const times = evened(beats);
  if (times.length < 8) return { bpm: 0, meter: 4, beats: [], places: [], clear: false };
  const gaps = gapsOf(times);
  const usual = median(gaps);
  const near = gaps.filter((g) => Math.abs(g / usual - 1) < 0.15);
  const steady = gaps.filter((g, i) => Math.abs(g / median(gaps.slice(Math.max(0, i - 4), i + 5)) - 1) < 0.15).length / gaps.length;
  const covered = (gaps.filter((g) => g < usual * 1.5).length * usual) / Math.max(1, secs);
  const clear = steady >= 0.7 && covered >= 0.35 && (pulse === undefined || pulse >= 1.6);

  const nearest = (t) => times.reduce((best, v, i) => (Math.abs(v - t) < Math.abs(times[best] - t) ? i : best), 0);
  const starts = [...new Set(strong.filter((t) => t >= times[0] - usual && t <= times.at(-1) + usual).map(nearest))].sort((a, b) => a - b);
  const bars = gapsOf(starts).filter((n) => n >= 2 && n <= 7);
  const often = (n) => bars.filter((b) => b === n).length;
  const meter = [...new Set(bars)].sort((a, b) => often(b) - often(a) || a - b)[0] ?? 4;
  const places = times.map((_, i) => {
    const bar = starts.findLast((s) => s <= i) ?? starts[0] ?? 0;
    return (((i - bar) % meter) + meter) % meter;
  });
  // The times come in steps of 20 ms: the average of the steady gaps is finer than any of them.
  const bpm = 60 / (near.reduce((x, y) => x + y, 0) / near.length || usual);
  const song = { bpm: Math.round(bpm * 10) / 10, meter, beats: times.map(round), places, clear };
  return bpm > FASTEST_BPM && meter % 2 === 0 ? everyOther(song) : song;
}

/** The same song counted half as fast, from its strong beats. */
function everyOther({ bpm, meter, beats, places, clear }) {
  const kept = beats.map((_, i) => i).filter((i) => places[i] % 2 === 0);
  return { bpm: Math.round(bpm * 5) / 10, meter: Math.max(2, meter / 2), beats: kept.map((i) => beats[i]), places: kept.map((i) => places[i] / 2), clear };
}
