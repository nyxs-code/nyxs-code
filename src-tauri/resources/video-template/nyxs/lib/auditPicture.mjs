// The light of a drawn short and whether its pictures follow the voice, measured on small copies of the
// frames a check already drew: too bright a surface, pure black, a dark face, a character lost against
// its background, a sentence that starts on the same picture. review.mjs feeds them; the findings are as
// in audit.mjs. The thresholds are the channel's rules written as numbers, so a check can tell what an
// eye at phone size would.
import fs from "node:fs";
import path from "node:path";
import { difference, toneChange } from "./audit.mjs";

/** About 14,400 pixels in the picture's shape: 90×160 for a short. A head a tenth of the width is 9 px. */
const COLOR_PIXELS = 14400;

/** The colour copies' size, even numbers for ffmpeg. */
export function colorSize(width, height) {
  const scale = Math.sqrt(COLOR_PIXELS / (width * height));
  const even = (v) => Math.max(2, Math.round((v * scale) / 2) * 2);
  return [even(width), even(height)];
}

/** sRGB byte to linear light. */
const LINEAR = Float32Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const luminance = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** "Nothing glows like a lamp" (the channel, 2026-12-15): no surface brighter than #c8c4bc. */
export const NEAR_WHITE = luminance(LINEAR[0xc8], LINEAR[0xc4], LINEAR[0xbc]);
/** Share of the picture, captions left out, past which it is told. */
export const NEAR_WHITE_SHARE = 0.005;
/** The sky may be white (clouds, haze): only so much of it is told, and lower. */
export const BRIGHT_SKY_SHARE = 0.15;
/** "Never pure black": every channel under this. */
export const PURE_BLACK = 8;
export const PURE_BLACK_SHARE = 0.01;
/** A face's linear luminance under this is dark whatever is around it (sRGB about 56 of 255). */
export const DARK_FACE = 0.04;
/** Under this and under half the picture's, the face is in the shadow of a lit picture (sRGB about 89). */
const SHADED_FACE = 0.1;
/** Colour distance in OKLab between a face and what is beside and above its head. */
export const LOW_CONTRAST = 0.06;
/** A head narrower than this share of the width has too few pixels to measure. */
const FACE_WIDE = 0.09;
/** A frame under this share of its shot's light is a fade or a dip: its blacks are meant. */
const FADE = 0.5;
/** Grey mean change (0..255, as `difference`) under which a picture "hardly changes": a cut is 30 or more. */
export const LAG_CHANGE = 8;
const LAG_TONE = 0.1;

const pct = (v) => `${Math.round(v * 100)} %`;
const pct1 = (v) => `${(Math.round(v * 1000) / 10).toLocaleString("en")} %`;
const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

function oklab(r, g, b) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** Pixel bounds of a 0..1 box, clipped to the picture. */
const pixels = (box, w, h) => [Math.max(0, Math.floor(box[0] * w)), Math.max(0, Math.floor(box[1] * h)), Math.min(w, Math.ceil(box[2] * w)), Math.min(h, Math.ceil(box[3] * h))];
const inside = (boxes, x, y) => boxes.some((b) => x >= b[0] && x < b[2] && y >= b[1] && y < b[3]);

/** Mean linear colour of the pixels in `box` that are in none of `out`; null with fewer than 4. */
function meanIn(rgb, w, h, box, out = []) {
  const [x0, y0, x1, y1] = pixels(box, w, h);
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (out.length && inside(out, x, y)) continue;
      const i = (y * w + x) * 3;
      r += LINEAR[rgb[i]];
      g += LINEAR[rgb[i + 1]];
      b += LINEAR[rgb[i + 2]];
      n++;
    }
  }
  return n >= 4 ? [r / n, g / n, b / n] : null;
}

/** The face: the middle half of the head's box across, from a third of its height down to four fifths. */
const faceBox = (head) => {
  const wide = head[2] - head[0];
  const tall = head[3] - head[1];
  return [head[0] + wide * 0.25, head[1] + tall * 0.35, head[2] - wide * 0.25, head[1] + tall * 0.8];
};
/** Beside and above the head, half a head out: the body below is the character too. */
const aroundBox = (head) => {
  const wide = head[2] - head[0];
  const tall = head[3] - head[1];
  return [head[0] - wide * 0.5, head[1] - tall * 0.5, head[2] + wide * 0.5, head[3]];
};

/** Where a character stands, its head to its feet, half a head out to each side: never sky. */
const bodyBox = (n) => {
  const wide = n.head[2] - n.head[0];
  return [n.head[0] - wide * 0.5, n.head[1], n.head[2] + wide * 0.5, Math.max(n.head[3], n.foot?.[1] ?? 1)];
};

/**
 * What one colour copy (`rgb`, `w`×`h`, 3 bytes a pixel) says about its light. `skip` are 0..1 boxes where
 * nothing is counted (the caption shown), `glow` boxes that may be bright on purpose, `faces` the kit's
 * notes of the characters in it, `sky` the share of the height from the top that is sky in each of a
 * few columns (kit3d/skyLine.ts). Allocates nothing per pixel: about 0.3 ms for 90×160.
 */
export function frameLight(rgb, w, h, { skip = [], glow = [], faces = [], sky = null } = {}) {
  const out = skip.map((b) => pixels(b, w, h));
  const lit = glow.map((b) => pixels(b, w, h));
  const bodies = faces.map((n) => pixels(bodyBox(n), w, h));
  const skyTo = sky?.length ? Int16Array.from({ length: w }, (_, x) => Math.floor(sky[Math.min(sky.length - 1, Math.floor((x * sky.length) / w))] * h)) : null;
  let skyWhite = 0;
  let total = 0;
  let counted = 0;
  let white = 0;
  let wx = 0;
  let wy = 0;
  let black = 0;
  let bx = 0;
  let by = 0;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 3) {
      const r = rgb[i];
      const g = rgb[i + 1];
      const b = rgb[i + 2];
      const light = luminance(LINEAR[r], LINEAR[g], LINEAR[b]);
      total += light;
      if (out.length && inside(out, x, y)) continue;
      counted++;
      if (light > NEAR_WHITE && skyTo && y < skyTo[x] && !(bodies.length && inside(bodies, x, y))) skyWhite++;
      else if (light > NEAR_WHITE && !(lit.length && inside(lit, x, y))) {
        white++;
        wx += x;
        wy += y;
      } else if (r < PURE_BLACK && g < PURE_BLACK && b < PURE_BLACK) {
        black++;
        bx += x;
        by += y;
      }
    }
  }
  const people = [];
  for (const n of faces) {
    if (n.back || n.head[2] - n.head[0] < FACE_WIDE) continue;
    const face = meanIn(rgb, w, h, faceBox(n.head), out);
    const around = meanIn(rgb, w, h, aroundBox(n.head), [...out, pixels(n.head, w, h)]);
    if (!face) continue;
    const a = oklab(...face);
    const b = around && oklab(...around);
    people.push({ id: n.id, name: n.n, head: n.head, y: luminance(...face), contrast: b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : null });
  }
  const share = (v) => v / (counted || 1);
  return {
    mean: total / (w * h),
    white: share(white),
    whiteAt: white ? [wx / white / w, wy / white / h] : null,
    skyWhite: share(skyWhite),
    black: share(black),
    blackAt: black ? [bx / black / w, by / black / h] : null,
    people,
  };
}

const where = ([x, y]) => `around ${pct(x)} from the left and ${pct(y)} from the top`;
const whoIs = (p) => {
  const at = `head at ${pct((p.head[0] + p.head[2]) / 2)} from the left, ${pct((p.head[1] + p.head[3]) / 2)} from the top`;
  return p.name ? `${p.name} (${at})` : `a character (${at})`;
};

const EVERYTHING = { from: -Infinity, to: Infinity };
/** The shot a frame is in; outside the list, one shot of everything else. */
const shotOf = (shots, f) => shots.find((s) => f >= s.from && f < s.to) ?? EVERYTHING;

/**
 * The light's findings from `frameLight` of each frame from `first` on. A bright or black stretch is told
 * once a shot, at its worst frame; a face once a shot and character, from its median.
 */
export function lightFindings(light, { first = 0, shots = [] } = {}) {
  const found = [];
  const groups = new Map();
  const group = (key, shot, make) => {
    if (!groups.has(key)) groups.set(key, { shot, frames: [], ...make() });
    return groups.get(key);
  };
  const shotLight = new Map();
  light.forEach((l, i) => {
    const s = shotOf(shots, first + i);
    if (!shotLight.has(s)) shotLight.set(s, []);
    shotLight.get(s).push(l.mean);
  });
  const usual = new Map([...shotLight].map(([s, v]) => [s, median(v)]));
  light.forEach((l, i) => {
    const f = first + i;
    const s = shotOf(shots, f);
    const fading = l.mean < usual.get(s) * FADE;
    if (l.white > NEAR_WHITE_SHARE) {
      const g = group(`white|${s.from}`, s, () => ({ code: "near-white", worst: 0 }));
      g.frames.push(f);
      if (l.white > g.worst) Object.assign(g, { worst: l.white, at: l.whiteAt, worstFrame: f });
    }
    if (l.skyWhite > BRIGHT_SKY_SHARE) {
      const g = group(`sky|${s.from}`, s, () => ({ code: "bright-sky", worst: 0 }));
      g.frames.push(f);
      if (l.skyWhite > g.worst) Object.assign(g, { worst: l.skyWhite, worstFrame: f });
    }
    // Wholly black is `black` already.
    if (!fading && l.black > PURE_BLACK_SHARE && l.black < 0.95) {
      const g = group(`black|${s.from}`, s, () => ({ code: "pure-black", worst: 0 }));
      g.frames.push(f);
      if (l.black > g.worst) Object.assign(g, { worst: l.black, at: l.blackAt, worstFrame: f });
    }
    if (fading) return;
    for (const p of l.people) {
      const g = group(`face|${p.id}|${s.from}`, s, () => ({ code: "face", person: p, ys: [], means: [], contrasts: [] }));
      g.frames.push(f);
      g.ys.push(p.y);
      g.means.push(l.mean);
      if (p.contrast !== null) g.contrasts.push(p.contrast);
    }
  });
  for (const g of groups.values()) {
    const [from, to] = [Math.min(...g.frames), Math.max(...g.frames)];
    if (g.code === "near-white" && g.frames.length >= 3) {
      found.push({ code: "near-white", severity: g.worst > 0.03 ? "medium" : "low", from, to, what: `${pct1(g.worst)} of the picture is brighter than #c8c4bc at frame ${g.worstFrame}, ${where(g.at)} (${g.frames.length} frames over ${pct1(NEAR_WHITE_SHARE)}): nothing may glow like a lamp` });
    }
    if (g.code === "bright-sky" && g.frames.length >= 6) {
      found.push({ code: "bright-sky", severity: "low", from, to, what: `${pct1(g.worst)} of the picture is sky brighter than #c8c4bc at frame ${g.worstFrame}: clouds may be white, but a sky this pale outshines the people` });
    }
    if (g.code === "pure-black" && g.frames.length >= 6) {
      found.push({ code: "pure-black", severity: g.worst > 0.1 ? "medium" : "low", from, to, what: `${pct1(g.worst)} of the picture is pure black (under ${PURE_BLACK}/255) at frame ${g.worstFrame}, ${where(g.at)}: darks go navy or plum` });
    }
    if (g.code !== "face" || g.frames.length < 6) continue;
    const y = median(g.ys);
    const picture = median(g.means);
    if (y < DARK_FACE || (y < SHADED_FACE && y < picture * 0.5)) {
      found.push({ code: "dark-face", severity: y < DARK_FACE / 2 ? "medium" : "low", from, to, what: `the face of ${whoIs(g.person)} is dark: luminance ${y.toFixed(3)} against ${picture.toFixed(3)} for the whole picture (it should be over ${DARK_FACE} and over half the picture's)` });
    }
    const contrast = median(g.contrasts);
    if (g.contrasts.length >= 6 && contrast < LOW_CONTRAST) {
      found.push({ code: "low-contrast", severity: "low", from, to, what: `${whoIs(g.person)} hardly stands out from what is behind: a colour distance of ${contrast.toFixed(3)} between the face and around the head (under ${LOW_CONTRAST} is lost on a phone)` });
    }
  }
  return found;
}

const SENTENCE_END = /[.!?…]["'”’)]*$/;

/**
 * The sentences said, each with its first and last frame: from the captions' words, or from the voice's
 * `words` ({ text, startMs, endMs }, as scenes/words.json) said from frame `wordsFrom`.
 */
export function sentencesOf(comp, fps, { words = null, wordsFrom = 0 } = {}) {
  const frame = (from, ms) => from + Math.round((ms / 1000) * fps);
  const said = (comp?.tracks ?? [])
    .filter((t) => !t.hidden)
    .flatMap((t) => t.clips ?? [])
    .filter((c) => c.type === "captions")
    .flatMap((c) => (c.captions ?? []).map((w) => ({ text: w.text.trim(), from: frame(c.from, w.startMs), to: frame(c.from, w.endMs), end: w.phraseEnd })));
  const list = said.length ? said : (words ?? []).map((w) => ({ text: String(w.text).trim(), from: frame(wordsFrom, w.startMs), to: frame(wordsFrom, w.endMs) }));
  const out = [];
  let open = null;
  for (const w of list.sort((a, b) => a.from - b.from)) {
    if (!w.text) continue;
    if (!open) out.push((open = { text: w.text, from: w.from, to: w.to }));
    else Object.assign(open, { text: `${open.text} ${w.text}`, to: w.to });
    if (w.end || SENTENCE_END.test(w.text)) open = null;
  }
  return out;
}

/**
 * Where a new sentence starts on the picture of the one before (the channel: "every sentence is shown",
 * "a new picture every 1-2 s"). `pictures` are the check's grey copies from `first` on; the picture just
 * before the sentence is compared with each of its first second. A cut near the start is a change.
 */
export function voiceFindings(pictures, { first = 0, fps = 30, sentences = [], cuts = [] } = {}) {
  const found = [];
  const back = Math.max(1, Math.round(fps * 0.2));
  const second = Math.round(fps);
  for (const s of sentences) {
    if (s.to - s.from < second) continue;
    const before = pictures[s.from - back - first];
    const span = pictures.slice(s.from - first, s.from - first + second);
    if (!before || s.from - back - first < 0 || span.length < second / 2) continue;
    if (cuts.some((c) => c > first && c >= s.from - Math.round(fps * 0.3) && c <= s.from + second)) continue;
    let change = 0;
    let tone = 0;
    for (const p of span) {
      change = Math.max(change, difference(before, p));
      tone = Math.max(tone, toneChange(before, p));
    }
    if (change >= LAG_CHANGE || tone >= LAG_TONE) continue;
    const text = s.text.length > 70 ? `${s.text.slice(0, 67)}…` : s.text;
    found.push({ code: "picture-lags-voice", severity: "low", from: s.from, to: s.from + span.length - 1, what: `"${text}" starts at ${(s.from / fps).toFixed(1)} s on the same picture: in its first second it changes ${pct1(change / 255)} (a new picture is usually over 10 %)` });
  }
  return found;
}

/**
 * The characters' notes by frame, the last of each winning, as audit.mjs reads them. Notes of other kinds (`k`: a
 * prop that rests, kit3d/contact.tsx) have no head: a scene with a car once made the whole check fail.
 */
export function facesByFrame(notes) {
  const out = new Map();
  for (const n of notes) {
    if (n.k || !Array.isArray(n.head)) continue;
    if (!out.has(n.f)) out.set(n.f, new Map());
    out.get(n.f).set(n.id, n);
  }
  return out;
}

/** Where the sky is, by frame, as the kit noted it (kit3d/skyNote.tsx: every other frame). */
export function skyByFrame(notes) {
  const out = new Map();
  for (const n of notes) if (n.k === "sky" && Array.isArray(n.top)) out.set(n.f, n.top);
  return out;
}

const grow = (box, by) => [box[0] - by, box[1] - by, box[2] + by, box[3] + by];

/** The voice's words of the project, when it keeps them: scenes/words.json. */
function voiceWords(projectDir) {
  try {
    const words = JSON.parse(fs.readFileSync(path.join(projectDir, "scenes", "words.json"), "utf8"));
    return Array.isArray(words) && words.every((w) => w && typeof w.text === "string" && Number.isFinite(w.startMs)) ? words : null;
  } catch {
    return null;
  }
}

/**
 * Light and voice findings of a check. `colorFile` holds the frames from `first` on as raw RGB of `size`,
 * read one frame at a time so a long video holds one in memory; `pictures` are the grey copies.
 */
export function lightAndVoice({ colorFile, size, pictures, first, notes = [], captions = [], shots = [], comp, fps, projectDir }) {
  const [w, h] = size;
  const bytes = w * h * 3;
  const faces = facesByFrame(notes);
  const skies = skyByFrame(notes);
  const light = [];
  const buffer = Buffer.alloc(bytes);
  const fd = fs.openSync(colorFile, "r");
  try {
    for (let i = 0; fs.readSync(fd, buffer, 0, bytes, i * bytes) === bytes; i++) {
      const f = first + i;
      const page = captions.find((c) => f >= c.from && f < c.to);
      const glow = shotOf(shots, f).glow;
      light.push(frameLight(buffer, w, h, { skip: page ? [grow(page.box, 0.02)] : [], glow: Array.isArray(glow) ? glow : [], faces: [...(faces.get(f)?.values() ?? [])], sky: skies.get(f) ?? skies.get(f - 1) ?? skies.get(f + 1) }));
    }
  } finally {
    fs.closeSync(fd);
  }
  const sentences = sentencesOf(comp, fps, { words: voiceWords(projectDir) });
  return [...lightFindings(light, { first, shots }), ...voiceFindings(pictures, { first, fps, sentences, cuts: shots.map((s) => s.from) })];
}
