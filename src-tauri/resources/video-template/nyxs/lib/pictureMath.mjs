// What the picture search keeps of each moment of a video, and how it compares it with the words of a search.

/** Numbers the network gives for a picture or for a text. */
export const NUMBERS = 512;
/** The side of the pictures the network looks at. */
export const LOOK_SIDE = 224;
const MEAN = [0.48145466, 0.4578275, 0.40821073];
const STD = [0.26862954, 0.26130258, 0.27577711];

/** RGB bytes as the network reads them: each colour apart, centred on what it learned with. */
export function networkInput(rgb, out = new Float32Array(LOOK_SIDE * LOOK_SIDE * 3)) {
  const area = LOOK_SIDE * LOOK_SIDE;
  for (let c = 0; c < 3; c++) {
    const scale = 1 / (255 * STD[c]);
    const shift = MEAN[c] / STD[c];
    for (let i = 0; i < area; i++) out[c * area + i] = rgb[i * 3 + c] * scale - shift;
  }
  return out;
}

export function unit(values) {
  let sum = 0;
  for (const v of values) sum += v * v;
  const length = Math.sqrt(sum) || 1;
  return Float32Array.from(values, (v) => v / length);
}

/** A unit vector in bytes: a quarter of the size, and the same answers. */
export function pack(vector) {
  let top = 0;
  for (const v of vector) top = Math.max(top, Math.abs(v));
  return Int8Array.from(vector, (v) => Math.round((v / (top || 1)) * 127));
}

/** How alike a text and each packed picture are, from -1 to 1. */
export function scores(text, pictures) {
  const count = Math.floor(pictures.length / NUMBERS);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const at = i * NUMBERS;
    let dot = 0;
    let size = 0;
    for (let k = 0; k < NUMBERS; k++) {
      const v = pictures[at + k];
      dot += v * text[k];
      size += v * v;
    }
    out[i] = dot / (Math.sqrt(size) || 1);
  }
  return out;
}

/** A moment near one already chosen shows the same thing. */
const APART_SECONDS = 8;
/** Below this nothing in the picture has to do with the words (measured: what is there gives 0.27 to 0.31). */
const LEAST = 0.235;
/** How far behind the best one the rest may be. */
const BEHIND = 0.03;

/** The moments most like the search. `files` is `[{ id, times, scores }]`. */
export function bestMoments(files, most) {
  const all = files.flatMap((f) => Array.from(f.scores, (score, i) => ({ id: f.id, secs: f.times[i], score }))).sort((a, b) => b.score - a.score);
  const out = [];
  for (const m of all) {
    if (out.length >= most || m.score < LEAST || m.score < all[0].score - BEHIND) break;
    if (!out.some((o) => o.id === m.id && Math.abs(o.secs - m.secs) < APART_SECONDS)) out.push(m);
  }
  return out;
}

/** The pictures of a reading worth looking at: every `step` seconds, of what there is at `times`. */
export function spaced(times, step) {
  const out = [];
  let last = -Infinity;
  times.forEach((t, i) => {
    if (t - last < step - 1e-3) return;
    out.push(i);
    last = t;
  });
  return out;
}

/** How different two pictures are, of 255, looking at one point of each sixteen. */
export function change(a, b) {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < a.length; i += 48) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    n += 3;
  }
  return sum / n;
}
