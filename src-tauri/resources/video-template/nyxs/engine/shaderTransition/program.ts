// A transition drawn by shaders: its program is plain data (GLSL and numbers), a file of the
// project at transitions/<id>.json, so nothing downloaded runs as code outside the GPU. No imports:
// the app keeps a byte-identical copy at src/lib/video/transitionProgram.ts (a vitest test checks it).

/** What a pass's sampler reads: the clip leaving, the one coming in, the first until halfway and the second
 *  after (for a program that turns one picture into the next), an earlier pass, a picture of its own or the
 *  frame of one of its sequences. */
export type ProgramInput = "from" | "to" | "midway" | { pass: number } | { image: string } | { sequence: string };

/** How a sampler reads outside 0 to 1: the edge's colour, mirrored, or over again. */
export type Wrap = "clamp" | "mirror" | "repeat";

/** Pictures shown one after another, as an animation of its own. */
export interface ProgramSequence {
  /** Files next to the program, at transitions/<id>/<file>, in order. */
  files: string[];
  /** Which one is shown (rounded down), along the transition. Without it, they share the transition evenly. */
  frame?: ProgramValue;
}

/** A point of a value's curve. `at` goes from 0 (the transition starts) to 1 (it ends). */
export interface CurveKey {
  at: number;
  value: number | number[];
  /** How it goes to the next key, as CSS writes a cubic bezier. Straight when left out. */
  ease?: [number, number, number, number];
  /** Stays as it is until the next key. */
  hold?: boolean;
}

export type ProgramValue = number | number[] | { curve: CurveKey[] };

export interface ProgramPass {
  /**
   * A whole GLSL ES 1.00 fragment shader. It reads `varying vec2 uv` (0,0 is the bottom left) and may
   * declare `uniform float progress` (0 to 1 over the transition), `uniform vec2 resolution` (what this pass
   * draws, px), `uniform vec2 frameSize` (the whole frame, px) and `uniform float time` (seconds since it
   * started), which the engine sets.
   */
  shader: string;
  /**
   * Its own vertex shader, when it works out more than the corner of the picture (the taps of a blur, say).
   * It gets `attribute vec2 position` (-1 to 1) and `attribute vec2 texcoord` (0 to 1), and may declare the
   * same uniforms. Without it, the engine's own sets `uv`.
   */
  vertex?: string;
  /** Its samplers, by uniform name. */
  inputs?: Record<string, ProgramInput>;
  /** Its own uniforms, by name. */
  values?: Record<string, ProgramValue>;
  /** How its samplers read outside the picture, by name; the edge's colour when left out. */
  wrap?: Record<string, Wrap>;
  /** How big it draws next to the picture, 1 for the same size (a blur may run at half). */
  scale?: number;
}

export interface TransitionProgram {
  format: 1;
  id: string;
  /** Run in order; the last one draws what is seen. */
  passes: ProgramPass[];
  /** Its pictures, by name: files next to the program, at transitions/<id>/<file>. */
  images?: Record<string, string>;
  /** Its animations, by name. */
  sequences?: Record<string, ProgramSequence>;
}

/** A program's id, which names its file: nothing else can be reached through it. */
const PROGRAM_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const IMAGE_FILE = /^[a-z0-9][a-z0-9._-]{0,63}\.(png|jpe?g|webp)$/i;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_PASSES = 16;
const MAX_SHADER = 64 * 1024;
const MAX_FRAMES = 240;

/** Why `data` isn't a program this engine can run, or null when it is. */
export function programProblem(data: unknown): string | null {
  if (!data || typeof data !== "object") return "not an object";
  const p = data as Partial<TransitionProgram>;
  if (p.format !== 1) return `unknown format ${String(p.format)}`;
  if (typeof p.id !== "string" || !PROGRAM_ID.test(p.id)) return "bad id";
  if (!Array.isArray(p.passes) || p.passes.length === 0 || p.passes.length > MAX_PASSES) return "needs 1 to 16 passes";
  const images = p.images ?? {};
  if (typeof images !== "object") return "bad images";
  for (const [name, file] of Object.entries(images)) {
    if (!NAME.test(name) || typeof file !== "string" || !IMAGE_FILE.test(file)) return `bad image ${name}`;
  }
  const sequences = p.sequences ?? {};
  if (typeof sequences !== "object") return "bad sequences";
  for (const [name, seq] of Object.entries(sequences)) {
    if (!NAME.test(name) || !seq || !Array.isArray(seq.files) || seq.files.length === 0 || seq.files.length > MAX_FRAMES) return `bad sequence ${name}`;
    if (!seq.files.every((f) => typeof f === "string" && IMAGE_FILE.test(f))) return `bad sequence ${name}`;
    if (seq.frame !== undefined && !valueOk(seq.frame)) return `bad sequence ${name}`;
  }
  for (let i = 0; i < p.passes.length; i++) {
    const pass = p.passes[i];
    if (!pass || typeof pass.shader !== "string" || !pass.shader.trim() || pass.shader.length > MAX_SHADER) return `pass ${i}: bad shader`;
    if (pass.vertex !== undefined && (typeof pass.vertex !== "string" || !pass.vertex.trim() || pass.vertex.length > MAX_SHADER)) return `pass ${i}: bad vertex shader`;
    if (pass.scale !== undefined && !(typeof pass.scale === "number" && pass.scale > 0 && pass.scale <= 1)) return `pass ${i}: bad scale`;
    for (const [name, input] of Object.entries(pass.inputs ?? {})) {
      if (!NAME.test(name)) return `pass ${i}: bad input name ${name}`;
      if (input === "from" || input === "to" || input === "midway") continue;
      if (input && typeof input === "object" && "pass" in input && Number.isInteger(input.pass) && input.pass >= 0 && input.pass < i) continue;
      if (input && typeof input === "object" && "image" in input && typeof input.image === "string" && input.image in images) continue;
      if (input && typeof input === "object" && "sequence" in input && typeof input.sequence === "string" && input.sequence in sequences) continue;
      return `pass ${i}: bad input ${name}`;
    }
    for (const [name, value] of Object.entries(pass.values ?? {})) {
      if (!NAME.test(name) || !valueOk(value)) return `pass ${i}: bad value ${name}`;
    }
    for (const [name, wrap] of Object.entries(pass.wrap ?? {})) {
      if (!(name in (pass.inputs ?? {})) || !["clamp", "mirror", "repeat"].includes(wrap)) return `pass ${i}: bad wrap ${name}`;
    }
  }
  return null;
}

function numbersOk(v: unknown): boolean {
  if (typeof v === "number") return Number.isFinite(v);
  return Array.isArray(v) && v.length >= 1 && v.length <= 16 && v.every((n) => typeof n === "number" && Number.isFinite(n));
}

function valueOk(v: unknown): boolean {
  if (numbersOk(v)) return true;
  if (!v || typeof v !== "object" || !("curve" in v) || !Array.isArray(v.curve) || v.curve.length === 0) return false;
  let last = -Infinity;
  const size = Array.isArray(v.curve[0]?.value) ? v.curve[0].value.length : 1;
  for (const k of v.curve as CurveKey[]) {
    if (!k || typeof k.at !== "number" || k.at < last || k.at < 0 || k.at > 1 || !numbersOk(k.value)) return false;
    if ((Array.isArray(k.value) ? k.value.length : 1) !== size) return false;
    if (k.ease !== undefined && !(Array.isArray(k.ease) && k.ease.length === 4 && k.ease.every((n) => typeof n === "number" && Number.isFinite(n)))) return false;
    last = k.at;
  }
  return true;
}

/** y of a CSS cubic bezier (0,0)-(x1,y1)-(x2,y2)-(1,1) at x, by Newton's steps then halving. */
export function bezierAt(x: number, [x1, y1, x2, y2]: readonly [number, number, number, number]): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const xOf = (t: number) => ((ax * t + bx) * t + cx) * t;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const dx = xOf(t) - x;
    if (Math.abs(dx) < 1e-6) return ((ay * t + by) * t + cy) * t;
    const d = (3 * ax * t + 2 * bx) * t + cx;
    if (Math.abs(d) < 1e-6) break;
    t -= dx / d;
  }
  let lo = 0, hi = 1;
  t = x;
  for (let i = 0; i < 30; i++) {
    const v = xOf(t);
    if (Math.abs(v - x) < 1e-6) break;
    if (v < x) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
  }
  return ((ay * t + by) * t + cy) * t;
}

function mix(a: number | number[], b: number | number[], k: number): number | number[] {
  if (typeof a === "number" && typeof b === "number") return a + (b - a) * k;
  const x = a as number[], y = b as number[];
  return x.map((v, i) => v + ((y[i] ?? v) - v) * k);
}

/** A value at `progress` (0 to 1). */
export function valueAt(value: ProgramValue, progress: number): number | number[] {
  if (typeof value === "number" || Array.isArray(value)) return value;
  const keys = value.curve;
  if (progress <= keys[0].at) return keys[0].value;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (progress > b.at) continue;
    if (a.hold || b.at <= a.at) return a.value;
    const x = (progress - a.at) / (b.at - a.at);
    return mix(a.value, b.value, a.ease ? bezierAt(x, a.ease) : x);
  }
  return keys[keys.length - 1].value;
}

/** Which picture of a sequence shows at `progress`. */
export function sequenceFrame(seq: ProgramSequence, progress: number): number {
  const n = seq.files.length;
  const at = seq.frame === undefined ? progress * n : valueAt(seq.frame, progress);
  const k = Math.floor(typeof at === "number" ? at : (at[0] ?? 0));
  return Math.min(n - 1, Math.max(0, k));
}
