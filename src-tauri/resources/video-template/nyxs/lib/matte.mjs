// The numbers of a cutout: what the network is given, which frames it looks at, and what is made of its
// mattes. Nothing here reads a file or runs anything.

/** The picture's shorter side as the network sees it. At 512 it took three times as long, flickered more
 *  and took part of the furniture for the person. */
const NET_SIDE = 288;
/** Its sides are multiples of this. */
const NET_STEP = 32;
/** Past this the long side only costs. */
const NET_MOST = 640;

const even = (v) => Math.max(2, Math.round(v / 2) * 2);

/** The size the network gets a picture in. */
export function netSize(width, height) {
  const k = NET_SIDE / Math.min(width, height);
  const fit = (v) => Math.min(NET_MOST, Math.max(NET_STEP, Math.round((v * k) / NET_STEP) * NET_STEP));
  return { width: fit(width), height: fit(height) };
}

/** The size of the picture in a cutout's file: its own, or with its shorter side at `side`. */
export function packSize(width, height, side) {
  const k = Math.min(1, side / Math.min(width, height));
  return { width: even(width * k), height: even(height * k) };
}

/** How many frames apart the network looks first: about 15 times a second, and at least every other. */
export const strideOf = (fps) => Math.max(2, Math.round(fps / 15));

/** An 8-bit 4:2:0 picture as the network's input: RGB from -1 to 1, one plane after another. Each of its
 *  points is the mean of the source's around it, or fine stripes would come out as edges. */
export function netInput(yuv, width, height, net, out = new Float32Array(net.width * net.height * 3)) {
  const area = net.width * net.height;
  const cw = width >> 1;
  const ch = height >> 1;
  const u0 = width * height;
  const v0 = u0 + cw * ch;
  const xs = new Int32Array(net.width + 1).map((_, x) => Math.floor((x * width) / net.width));
  for (let y = 0; y < net.height; y++) {
    const y0 = Math.floor((y * height) / net.height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / net.height));
    const c = Math.min(ch - 1, (y0 + y1) >> 2) * cw;
    for (let x = 0; x < net.width; x++) {
      const x0 = xs[x];
      const x1 = Math.max(x0 + 1, xs[x + 1]);
      let sum = 0;
      for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) sum += yuv[sy * width + sx];
      const luma = 1.164 * (sum / ((y1 - y0) * (x1 - x0)) - 16);
      const at = c + Math.min(cw - 1, (x0 + x1) >> 2);
      const u = yuv[u0 + at] - 128;
      const v = yuv[v0 + at] - 128;
      const p = y * net.width + x;
      const put = (value, plane) => {
        out[plane * area + p] = Math.min(255, Math.max(0, value)) / 127.5 - 1;
      };
      put(luma + 1.793 * v, 0);
      put(luma - 0.213 * u - 0.533 * v, 1);
      put(luma + 2.112 * u, 2);
    }
  }
  return out;
}

/** The same of an RGBA picture. */
export function netInputRgba(rgba, width, height, net, out = new Float32Array(net.width * net.height * 3)) {
  const area = net.width * net.height;
  for (let y = 0; y < net.height; y++) {
    const y0 = Math.floor((y * height) / net.height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / net.height));
    for (let x = 0; x < net.width; x++) {
      const x0 = Math.floor((x * width) / net.width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / net.width));
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) sum += rgba[(sy * width + sx) * 4 + c];
        out[c * area + y * net.width + x] = sum / ((y1 - y0) * (x1 - x0)) / 127.5 - 1;
      }
    }
  }
  return out;
}

/** A matte at another size, 0..255. */
export function enlarge(matte, net, width, height) {
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const v = Math.min(net.height - 1, Math.max(0, ((y + 0.5) * net.height) / height - 0.5));
    const y0 = Math.min(net.height - 2, v | 0);
    for (let x = 0; x < width; x++) {
      const u = Math.min(net.width - 1, Math.max(0, ((x + 0.5) * net.width) / width - 0.5));
      const x0 = Math.min(net.width - 2, u | 0);
      const at = y0 * net.width + x0;
      const top = matte[at] + (matte[at + 1] - matte[at]) * (u - x0);
      const low = matte[at + net.width] + (matte[at + net.width + 1] - matte[at + net.width]) * (u - x0);
      out[y * width + x] = top + (low - top) * (v - y0) + 0.5;
    }
  }
  return out;
}

/** The network's answer in 0..255. */
export function matteOf(data) {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.min(255, Math.max(0, Math.round(data[i] * 255)));
  return out;
}

/** How much of the picture is a person, 0..1. */
export function share(matte) {
  let n = 0;
  for (const v of matte) if (v > 127) n++;
  return n / matte.length;
}

/** A piece smaller than this beside the biggest one is a speck: part of a tree, a far passer-by. */
const SPECK = 0.02;

/** Takes the loose specks out of a matte, in place. What touches a person stays, however thin. */
export function withoutSpecks(matte, { width, height }) {
  const label = new Int32Array(matte.length);
  const stack = new Int32Array(matte.length);
  const sizes = [0];
  for (let start = 0; start < matte.length; start++) {
    if (matte[start] < 40 || label[start]) continue;
    const id = sizes.length;
    let n = 0;
    let top = 0;
    stack[top++] = start;
    label[start] = id;
    while (top) {
      const i = stack[--top];
      n++;
      const x = i % width;
      const near = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width];
      for (const k of near) {
        if (k < 0 || k >= matte.length || label[k] || matte[k] < 40) continue;
        label[k] = id;
        stack[top++] = k;
      }
    }
    sizes.push(n);
  }
  const least = Math.max(...sizes) * SPECK;
  for (let i = 0; i < matte.length; i++) if (label[i] && sizes[label[i]] < least) matte[i] = 0;
  return matte;
}

/** Less than this of the picture, anywhere, and there is nobody in it. */
export const NOBODY = 0.004;

/** A point that changed this much between two mattes isn't the same part of the picture. */
const CHANGED = 64;
/** And this share of the person, changed, is a movement the frames between can't be guessed from. Measured on
 *  seven clips: someone talking takes six looks for every ten frames, with 1 % of them wrong at most; a dance takes all of
 *  them, or a third of the person came out wrong. */
const MOVED = 0.03;

/** Whether what is between two mattes can be guessed from them. */
export function alike(a, b) {
  let changed = 0;
  let person = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    if (d > CHANGED || d < -CHANGED) changed++;
    if (a[i] > 127 || b[i] > 127) person++;
  }
  return changed <= Math.max(a.length * NOBODY * 0.25, person * MOVED);
}

/** What part of the frames a file needs looked at, from whether it moved between the first and the last frame of
 *  some strides. A few say little, so they weigh against what people in front of a camera take (63 % of a
 *  five-minute talk). */
export function looksFor(moves, stride) {
  const usual = 0.65;
  const seen = moves.reduce((n, moved) => n + (moved ? 1 : 1 / stride), 0);
  return (seen + usual * 2) / (moves.length + 2);
}

export const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1] ?? 0;

/** The matte `t` of the way from one to another. */
export function between(a, b, t) {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < out.length; i++) out[i] = a[i] + (b[i] - a[i]) * t + 0.5;
  return out;
}

/**
 * The mattes of frames `from` to `to`, whose own are `first` and `last`: guessed where little moved, and
 * looked at by halves where it did. `look(i)` runs the network on a frame.
 */
export async function fillBetween(from, to, first, last, look, out) {
  if (to - from < 2) return;
  if (alike(first, last)) {
    for (let i = from + 1; i < to; i++) out.set(i, between(first, last, (i - from) / (to - from)));
    return;
  }
  const mid = (from + to) >> 1;
  const matte = await look(mid);
  out.set(mid, matte);
  await fillBetween(from, mid, first, matte, look, out);
  await fillBetween(mid, to, matte, last, look, out);
}

/** A point whose neighbours in time agree and it doesn't takes their mean: that is a flicker, not a
 *  movement, which would have moved one of them too. */
export function steady(before, now, after) {
  const out = now.slice();
  for (let i = 0; i < out.length; i++) {
    const a = before[i];
    const b = after[i];
    if (Math.abs(a - b) > 25) continue;
    if (Math.abs(now[i] - a) > 25 && Math.abs(now[i] - b) > 25) out[i] = (a + b + 1) >> 1;
  }
  return out;
}

/** Puts a matte under the picture in a frame twice as high, as the luma of a grey picture. */
export function stack(yuv, width, height, matte, net, out) {
  const area = width * height;
  const quarter = area >> 2;
  yuv.copy(out, 0, 0, area);
  for (let y = 0; y < height; y++) {
    const v = Math.min(net.height - 1, Math.max(0, ((y + 0.5) * net.height) / height - 0.5));
    const y0 = Math.min(net.height - 2, v | 0);
    const fy = v - y0;
    const row = area + y * width;
    for (let x = 0; x < width; x++) {
      const u = Math.min(net.width - 1, Math.max(0, ((x + 0.5) * net.width) / width - 0.5));
      const x0 = Math.min(net.width - 2, u | 0);
      const fx = u - x0;
      const at = y0 * net.width + x0;
      const top = matte[at] + (matte[at + 1] - matte[at]) * fx;
      const low = matte[at + net.width] + (matte[at + net.width + 1] - matte[at + net.width]) * fx;
      out[row + x] = 16.5 + ((top + (low - top) * fy) * 219) / 255;
    }
  }
  const u0 = area * 2;
  const v0 = u0 + area / 2;
  out.fill(128, u0);
  yuv.copy(out, u0, area, area + quarter);
  yuv.copy(out, v0, area + quarter, area + quarter * 2);
  return out;
}
