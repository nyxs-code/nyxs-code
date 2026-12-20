// The loudness of a sound of any length (BS.1770, with both gates), heard piece by piece.
import { SR } from "./pcm.mjs";

const SHELF = [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585];
const PASS = [1, -2, 1, -1.99004745483398, 0.99007225036621];
/** The gates look at 400 ms every 100. */
const STEP = SR / 10;
const STEPS = 4;

/** The K weighting over one channel, kept between pieces. */
function weighting() {
  const stages = [SHELF, PASS].map((c) => ({ c, x1: 0, x2: 0, y1: 0, y2: 0 }));
  return (v) => {
    let x = v;
    for (const s of stages) {
      const [b0, b1, b2, a1, a2] = s.c;
      const y = b0 * x + b1 * s.x1 + b2 * s.x2 - a1 * s.y1 - a2 * s.y2;
      s.x2 = s.x1;
      s.x1 = x;
      s.y2 = s.y1;
      s.y1 = y;
      x = y;
    }
    return x;
  };
}

const toLufs = (energy) => -0.691 + 10 * Math.log10(energy + 1e-12);
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;

export class LoudnessMeter {
  #left = weighting();
  #right = weighting();
  #steps = [];
  #sum = 0;
  #count = 0;
  #peak = 0;

  add([l, r]) {
    for (let i = 0; i < l.length; i++) {
      this.#peak = Math.max(this.#peak, Math.abs(l[i]), Math.abs(r[i]));
      this.#sum += this.#left(l[i]) ** 2 + this.#right(r[i]) ** 2;
      if (++this.#count === STEP) {
        this.#steps.push(this.#sum / STEP);
        this.#sum = 0;
        this.#count = 0;
      }
    }
  }

  /** In LUFS, -70 for what can't be heard; the peak in dB. */
  result() {
    const blocks = [];
    for (let i = 0; i + STEPS <= this.#steps.length; i++) blocks.push(mean(this.#steps.slice(i, i + STEPS)));
    const heard = blocks.filter((e) => toLufs(e) > -70);
    const peakDb = 20 * Math.log10(this.#peak + 1e-9);
    if (!heard.length) return { lufs: -70, peakDb };
    const gate = toLufs(mean(heard)) - 10;
    const loud = heard.filter((e) => toLufs(e) > gate);
    return { lufs: toLufs(mean(loud.length ? loud : heard)), peakDb };
  }
}

/** Where every clip is taken: what a voice measures in a podcast. */
export const TARGET_LUFS = -16;
export const CEILING_DB = -1.5;
/** Quieter than this there is no voice to bring up, only its noise. */
const SILENT_LUFS = -50;
const MAX_UP_DB = 20;
const MAX_DOWN_DB = 30;
/** How much the limiter may take from the highest peak. It only acts around the peaks, so a knock on
 *  the table doesn't keep the voice low; past this the knock itself sounds squashed. */
const LIMITER_DB = 12;

/** The gain, in tenths of a dB, that takes a sound to the target without ruining its peaks. Null for
 *  one that is close to silence, which stays as it is. `lost` is what the limiter took from the loudness
 *  at the last try, to make up for it. */
export function gainFor({ lufs, peakDb }, lost = 0) {
  if (lufs < SILENT_LUFS) return null;
  const up = Math.min(TARGET_LUFS - lufs + lost, MAX_UP_DB, Math.max(0, CEILING_DB + LIMITER_DB - peakDb));
  return Math.round(Math.max(-MAX_DOWN_DB, up) * 10) / 10 + 0;
}
