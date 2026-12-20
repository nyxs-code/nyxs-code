// Takes the noise out of a voice: the sound side of DeepFilterNet3 (Hendrik Schröter, MIT or
// Apache-2.0), whose network runs elsewhere and is handed over as `run`. Frames of 20 ms every 10 ms
// go to the network as loudness per band and as the low bins; what comes back says how much of each
// band to keep and how to rebuild the low bins from five frames in a row.
//
// Many frames go to the network at once: one by one, the same network took seven times longer.

export const RATE = 48000;
export const HOP = 480;
const WIN = 960;
const BINS = WIN / 2 + 1;
export const BANDS = 32;
export const LOW_BINS = 96;
const ORDER = 5;
const AHEAD = 2;

/** Frames the network hears before the stretch it's asked for: its memory has settled by then, and
 *  two stretches made apart join without a step. */
const WARM = 200;
/** And what the running averages of its input need before those. */
const SETTLE = 400;
/** Samples to have before and after a stretch, for all of that. */
export const LEAD = (WARM + SETTLE + 1) * HOP;
export const TAIL = (AHEAD + 4) * HOP;

const KEEP = 0.99;

/** The Vorbis window: squared, two in a row add up to one. */
const WINDOW = Float64Array.from({ length: WIN }, (_, i) => Math.sin(0.5 * Math.PI * Math.sin((0.5 * Math.PI * (i + 0.5)) / HOP) ** 2));

/** How many bins each band takes, on the ear's scale and never fewer than two. */
export function bandWidths() {
  const toErb = (hz) => 9.265 * Math.log1p(hz / (24.7 * 9.265));
  const toHz = (erb) => 24.7 * 9.265 * (Math.exp(erb / 9.265) - 1);
  const step = toErb(RATE / 2) / BANDS;
  const widths = [];
  let before = 0;
  let over = 0;
  for (let i = 1; i <= BANDS; i++) {
    const bin = Math.round(toHz(i * step) / (RATE / WIN));
    let n = bin - before - over;
    over = n < 2 ? 2 - n : 0;
    n = Math.max(2, n);
    widths.push(n);
    before = bin;
  }
  widths[BANDS - 1] += BINS - widths.reduce((a, b) => a + b, 0);
  return widths;
}

const WIDTHS = bandWidths();
const BAND_OF = Int32Array.from(WIDTHS.flatMap((n, band) => new Array(n).fill(band)));

/** A complex transform of WIN points (a power of two wouldn't fit the window), by parts of 4, 5 and 3. */
const PLAN = (() => {
  const steps = [];
  let n = WIN;
  let s = 1;
  for (const r of [4, 4, 4, 5, 3]) {
    const m = n / r;
    const turn = new Float64Array(2 * m * r);
    for (let p = 0; p < m; p++) {
      for (let k = 0; k < r; k++) {
        turn[2 * (p * r + k)] = Math.cos((-2 * Math.PI * p * k) / n);
        turn[2 * (p * r + k) + 1] = Math.sin((-2 * Math.PI * p * k) / n);
      }
    }
    const root = new Float64Array(2 * r * r);
    for (let j = 0; j < r; j++) {
      for (let k = 0; k < r; k++) {
        root[2 * (j * r + k)] = Math.cos((-2 * Math.PI * j * k) / r);
        root[2 * (j * r + k) + 1] = Math.sin((-2 * Math.PI * j * k) / r);
      }
    }
    steps.push({ r, m, s, turn, root });
    n = m;
    s *= r;
  }
  return steps;
})();

/** Transforms `x` (re, im, re, im…) using `y` as the other buffer; answers the one with the result. */
function transform(x, y) {
  let from = x;
  let to = y;
  for (const { r, m, s, turn, root } of PLAN) {
    for (let p = 0; p < m; p++) {
      for (let k = 0; k < r; k++) {
        const tr = turn[2 * (p * r + k)];
        const ti = turn[2 * (p * r + k) + 1];
        for (let q = 0; q < s; q++) {
          let re = 0;
          let im = 0;
          for (let j = 0; j < r; j++) {
            const at = 2 * (q + s * (p + m * j));
            const c = root[2 * (j * r + k)];
            const d = root[2 * (j * r + k) + 1];
            re += from[at] * c - from[at + 1] * d;
            im += from[at] * d + from[at + 1] * c;
          }
          const out = 2 * (q + s * (r * p + k));
          to[out] = re * tr - im * ti;
          to[out + 1] = re * ti + im * tr;
        }
      }
    }
    [from, to] = [to, from];
  }
  return from;
}

const bufA = new Float64Array(2 * WIN);
const bufB = new Float64Array(2 * WIN);

/** The spectrum of every frame of a channel. Frame `t` starts at sample `(t - 1) * HOP` of `x`. Two
 *  frames share each transform, as its real and its imaginary side. */
function analyse(x, frames) {
  const re = new Float32Array(frames * BINS);
  const im = new Float32Array(frames * BINS);
  for (let t = 0; t < frames; t += 2) {
    const at = (t - 1) * HOP;
    for (let i = 0; i < WIN; i++) {
      bufA[2 * i] = (x[at + i] ?? 0) * WINDOW[i];
      bufA[2 * i + 1] = (x[at + HOP + i] ?? 0) * WINDOW[i];
    }
    const z = transform(bufA, bufB);
    for (let f = 0; f < BINS; f++) {
      const g = (WIN - f) % WIN;
      const [zr, zi, wr, wi] = [z[2 * f], z[2 * f + 1], z[2 * g], z[2 * g + 1]];
      re[t * BINS + f] = (zr + wr) / (2 * WIN);
      im[t * BINS + f] = (zi - wi) / (2 * WIN);
      if (t + 1 < frames) {
        re[(t + 1) * BINS + f] = (zi + wi) / (2 * WIN);
        im[(t + 1) * BINS + f] = (wr - zr) / (2 * WIN);
      }
    }
  }
  return { re, im };
}

/** What the network is fed: loudness per band and the low bins, each against its own recent average. */
function features(re, im, frames) {
  const erb = new Float32Array(frames * BANDS);
  const low = new Float32Array(2 * frames * LOW_BINS);
  const level = Float64Array.from({ length: BANDS }, (_, b) => -60 - (30 * b) / (BANDS - 1));
  const size = Float64Array.from({ length: LOW_BINS }, (_, f) => 0.001 - (0.0009 * f) / (LOW_BINS - 1));
  const energy = new Float64Array(BANDS);
  for (let t = 0; t < frames; t++) {
    energy.fill(0);
    for (let f = 0; f < BINS; f++) energy[BAND_OF[f]] += re[t * BINS + f] ** 2 + im[t * BINS + f] ** 2;
    for (let b = 0; b < BANDS; b++) {
      const db = 10 * Math.log10(energy[b] / WIDTHS[b] + 1e-10);
      level[b] = db * (1 - KEEP) + level[b] * KEEP;
      erb[t * BANDS + b] = (db - level[b]) / 40;
    }
    for (let f = 0; f < LOW_BINS; f++) {
      const r = re[t * BINS + f];
      const i = im[t * BINS + f];
      size[f] = Math.hypot(r, i) * (1 - KEEP) + size[f] * KEEP;
      const by = Math.sqrt(size[f]);
      low[t * LOW_BINS + f] = r / by;
      low[(frames + t) * LOW_BINS + f] = i / by;
    }
  }
  return { erb, low };
}

/** Two frames (one in the real side, one in the imaginary) back to sound, added to `out`. */
function synthesise(spec, out, at) {
  // The inverse transform is the forward one with the sides swapped, before and after.
  for (let i = 0; i < WIN; i++) {
    bufA[2 * i] = spec[2 * i + 1];
    bufA[2 * i + 1] = spec[2 * i];
  }
  const y = transform(bufA, bufB);
  for (let i = 0; i < WIN; i++) {
    const a = at + i;
    if (a >= 0 && a < out.length) out[a] += y[2 * i + 1] * WINDOW[i];
    const b = a + HOP;
    if (b >= 0 && b < out.length) out[b] += y[2 * i] * WINDOW[i];
  }
}

/** Puts a frame's bins into a full spectrum, `swap` as the imaginary side of it. */
function place(spec, bins, swap) {
  for (let f = 0; f < BINS; f++) {
    const r = bins[2 * f];
    // The first bin and the last have no imaginary part in a real sound.
    const i = f === 0 || f === BINS - 1 ? 0 : bins[2 * f + 1];
    const g = (WIN - f) % WIN;
    if (swap) {
      spec[2 * f] -= i;
      spec[2 * f + 1] += r;
      if (g !== f) {
        spec[2 * g] += i;
        spec[2 * g + 1] += r;
      }
    } else {
      spec[2 * f] += r;
      spec[2 * f + 1] += i;
      if (g !== f) {
        spec[2 * g] += r;
        spec[2 * g + 1] -= i;
      }
    }
  }
}

/**
 * The clean version of samples `from` to `to` of `channels`, which must hold `LEAD` samples before
 * them (or start at the file's start) and `TAIL` after. `from` falls on a frame. The network listens
 * to the channels together and the same filter goes to each, so a stereo voice keeps its place.
 *
 * @param run (erb, low, frames) => Promise<{mask, coefs}>: [frames, 32] and [5, frames, 96, 2].
 */
export async function cleanStretch(run, channels, from, to) {
  if (from % HOP) throw new Error("A stretch starts on a frame.");
  const first = from / HOP;
  const last = Math.ceil(to / HOP);
  const total = last + AHEAD + 3;
  const spectra = channels.map((x) => analyse(x, total));
  let mono = spectra[0];
  if (spectra.length > 1) {
    const n = spectra.length;
    mono = { re: new Float32Array(total * BINS), im: new Float32Array(total * BINS) };
    for (const s of spectra) {
      for (let i = 0; i < mono.re.length; i++) {
        mono.re[i] += s.re[i] / n;
        mono.im[i] += s.im[i] / n;
      }
    }
  }
  const { erb, low } = features(mono.re, mono.im, total);
  const start = Math.max(0, first - WARM);
  const frames = total - start;
  const lowPart = new Float32Array(2 * frames * LOW_BINS);
  lowPart.set(low.subarray(start * LOW_BINS, total * LOW_BINS));
  lowPart.set(low.subarray((total + start) * LOW_BINS, 2 * total * LOW_BINS), frames * LOW_BINS);
  const { mask, coefs } = await run(erb.slice(start * BANDS, total * BANDS), lowPart, frames);

  const bins = new Float64Array(2 * BINS);
  const spec = new Float64Array(2 * WIN);
  return spectra.map(({ re, im }) => {
    const out = new Float32Array(to - from);
    for (let t = first; t <= last; t += 2) {
      spec.fill(0);
      for (const swap of [false, true]) {
        const g = t + (swap ? 1 : 0);
        if (g > last) continue;
        const here = g - start;
        for (let f = 0; f < LOW_BINS; f++) {
          let r = 0;
          let i = 0;
          for (let o = 0; o < ORDER; o++) {
            const h = g - (ORDER - 1 - AHEAD) + o;
            if (h < 0) continue;
            const c = 2 * ((o * frames + here) * LOW_BINS + f);
            const a = h * BINS + f;
            r += coefs[c] * re[a] - coefs[c + 1] * im[a];
            i += coefs[c] * im[a] + coefs[c + 1] * re[a];
          }
          bins[2 * f] = r;
          bins[2 * f + 1] = i;
        }
        for (let f = LOW_BINS; f < BINS; f++) {
          const keep = mask[here * BANDS + BAND_OF[f]];
          bins[2 * f] = re[g * BINS + f] * keep;
          bins[2 * f + 1] = im[g * BINS + f] * keep;
        }
        place(spec, bins, swap);
      }
      synthesise(spec, out, (t - 1) * HOP - from);
    }
    return out;
  });
}
