// A sound as the beat finders hear it: 128 bands on the ear's scale, 50 times a second.

/** The rate both finders listen at. */
export const RATE = 22050;
export const HOP = 441;
export const FRAMES_PER_SEC = RATE / HOP;
export const BANDS = 128;
const WIN = 1024;
const BINS = WIN / 2 + 1;
const LOW_HZ = 30;
const HIGH_HZ = 11000;

/** Slaney's scale: straight up to 1 kHz, then by ratios. */
const STRAIGHT = 200 / 3;
const BEND = 1000 / STRAIGHT;
const RATIO = Math.log(6.4) / 27;
const toMel = (hz) => (hz < 1000 ? hz / STRAIGHT : BEND + Math.log(hz / 1000) / RATIO);
const toHz = (mel) => (mel < BEND ? mel * STRAIGHT : 1000 * Math.exp(RATIO * (mel - BEND)));

/** What each band takes of which bins, as [first bin, weights]. */
const FILTERS = (() => {
  const from = toMel(LOW_HZ);
  const step = (toMel(HIGH_HZ) - from) / (BANDS + 1);
  const edges = Array.from({ length: BANDS + 2 }, (_, i) => toHz(from + i * step));
  return Array.from({ length: BANDS }, (_, b) => {
    const [a, peak, z] = edges.slice(b, b + 3);
    const weights = [];
    let first = -1;
    for (let f = 0; f < BINS; f++) {
      const hz = (f * RATE) / WIN;
      const w = Math.max(0, Math.min((hz - a) / (peak - a), (z - hz) / (z - peak)));
      if (w > 0) {
        if (first < 0) first = f;
        weights.push(w);
      }
    }
    return [Math.max(0, first), Float64Array.from(weights)];
  });
})();

const WINDOW = Float64Array.from({ length: WIN }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WIN));
const ORDER = Uint16Array.from({ length: WIN }, (_, i) => {
  let r = 0;
  for (let b = 1, v = i; b < WIN; b <<= 1, v >>= 1) r = (r << 1) | (v & 1);
  return r;
});
const TURN = Float64Array.from({ length: WIN }, (_, i) => (i % 2 ? Math.sin((-Math.PI * (i - 1)) / WIN) : Math.cos((-Math.PI * i) / WIN)));

/** In place, over WIN complex points already in bit-reversed order. */
function transform(re, im) {
  for (let size = 2; size <= WIN; size <<= 1) {
    const half = size >> 1;
    const jump = WIN / size;
    for (let k = 0; k < half; k++) {
      const c = TURN[2 * k * jump];
      const s = TURN[2 * k * jump + 1];
      for (let i = k; i < WIN; i += size) {
        const j = i + half;
        const x = re[j] * c - im[j] * s;
        const y = re[j] * s + im[j] * c;
        re[j] = re[i] - x;
        im[j] = im[i] - y;
        re[i] += x;
        im[i] += y;
      }
    }
  }
}

/** The bands of every moment of a mono sound: frame `t` is centered on sample `t * HOP`. */
export function melSpectrum(x, report = () => {}) {
  const frames = 1 + Math.floor(x.length / HOP);
  const out = new Float32Array(frames * BANDS);
  const re = new Float64Array(WIN);
  const im = new Float64Array(WIN);
  // Past an end, the sound is read backwards.
  const at = (i) => x[i < 0 ? -i : i >= x.length ? 2 * (x.length - 1) - i : i] ?? 0;
  const size = new Float64Array(BINS);
  const scale = 1 / Math.sqrt(WIN);
  // Two frames share each transform, as its real and its imaginary side.
  for (let t = 0; t < frames; t += 2) {
    const a = t * HOP - WIN / 2;
    for (let i = 0; i < WIN; i++) {
      re[ORDER[i]] = at(a + i) * WINDOW[i];
      im[ORDER[i]] = at(a + HOP + i) * WINDOW[i];
    }
    transform(re, im);
    for (const second of [0, 1]) {
      if (t + second >= frames) break;
      for (let f = 0; f < BINS; f++) {
        const g = (WIN - f) % WIN;
        size[f] = second ? Math.hypot(im[f] + im[g], re[g] - re[f]) : Math.hypot(re[f] + re[g], im[f] - im[g]);
      }
      for (let b = 0; b < BANDS; b++) {
        const [first, weights] = FILTERS[b];
        let sum = 0;
        for (let i = 0; i < weights.length; i++) sum += weights[i] * size[first + i];
        out[(t + second) * BANDS + b] = Math.log1p(1000 * 0.5 * scale * sum);
      }
    }
    if (t % 5000 === 0) report(t / frames);
  }
  return { frames, mel: out };
}
