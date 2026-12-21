import { clamp, lerp, lerp3, pointAt, rnd1, smoother, type Point, type Vec3 } from "./math";

/** A framing the camera reaches. Between keys it holds, with a slow push so nothing is ever frozen. */
export type CameraKey = {
  /** Frame at which the move towards this framing STARTS (the first key is where the shot opens). */
  at: number;
  pos: Point;
  look: Point;
  /** Vertical field of view in degrees (default 34). */
  fov?: number;
  /** Degrees of tilt sideways, for drama (default 0; 3-5 is already a lot). */
  roll?: number;
  /** Frames the move takes (default 23). 0 is a hard cut. */
  over?: number;
  /** Push-in while holding, as a share of the distance per frame (default 0.0015; negative pulls out; 0 is still). */
  push?: number;
  /** What is in focus (default: `look`). */
  focus?: Point;
  /** Background blur in px at 1080 wide: 0 sharp (default), 8 soft, 14 close-up. */
  blur?: number;
  /** A way worked out beforehand (`smoothTrack`): the whole state of each frame, in place of the fields above and the push. */
  track?: (frame: number) => CameraState;
};

/** An impact: the picture jumps and settles in a few frames. */
export type Shake = { at: number; /** Metres at the subject (default 0.06). */ strength?: number; /** Frames (default 8). */ over?: number };

export type CameraState = { pos: Vec3; look: Vec3; focus: Vec3; fov: number; roll: number; blur: number };

const DEFAULT_OVER = 23;
const DEFAULT_PUSH = 0.0015;
const PUSH_RAMP = 12;

/**
 * Frames' worth of push `n` frames after it starts. It comes in over `PUSH_RAMP` frames: started at full speed, it
 * jolted every move 60 % of the way through (a step in speed, the largest jerk of the move).
 */
export const pushFrames = (n: number) => (n <= 0 ? 0 : n < PUSH_RAMP ? (n * n) / (2 * PUSH_RAMP) : n - PUSH_RAMP / 2);

/** `soft`: the push starts during a move into the framing, so it comes in softly; on a framing cut to, at once. */
function held(k: CameraKey, frame: number, start: number, soft = false): CameraState {
  if (k.track) return k.track(frame);
  const look = pointAt(k.look, frame);
  const pos = pointAt(k.pos, frame);
  const push = clamp((k.push ?? DEFAULT_PUSH) * (soft ? pushFrames(frame - start) : Math.max(0, frame - start)), -0.8, 0.5);
  return {
    pos: lerp3(pos, look, push),
    look,
    focus: k.focus ? pointAt(k.focus, frame) : look,
    fov: k.fov ?? 34,
    roll: k.roll ?? 0,
    blur: k.blur ?? 0,
  };
}

function mix(a: CameraState, b: CameraState, t: number): CameraState {
  // Around the subject and not through it: direction and distance are eased apart.
  const da = Math.hypot(a.pos[0] - a.look[0], a.pos[1] - a.look[1], a.pos[2] - a.look[2]);
  const db = Math.hypot(b.pos[0] - b.look[0], b.pos[1] - b.look[1], b.pos[2] - b.look[2]);
  const look = lerp3(a.look, b.look, t);
  const straight = lerp3(a.pos, b.pos, t);
  const off: Vec3 = [straight[0] - look[0], straight[1] - look[1], straight[2] - look[2]];
  const len = Math.hypot(off[0], off[1], off[2]) || 1;
  const want = lerp(da, db, t);
  const k = lerp(1, want / len, 0.6);
  return {
    pos: [look[0] + off[0] * k, look[1] + off[1] * k, look[2] + off[2] * k],
    look,
    focus: lerp3(a.focus, b.focus, t),
    fov: lerp(a.fov, b.fov, t),
    roll: lerp(a.roll, b.roll, t),
    blur: lerp(a.blur, b.blur, t),
  };
}

/** The camera at a frame: a pure function, so any frame renders alone and in any order. */
export function cameraAt(keys: readonly CameraKey[], frame: number, shakes: readonly Shake[] = []): CameraState {
  const first = keys[0] ?? { at: 0, pos: [0, 1.6, 6], look: [0, 1.2, 0] };
  let s = held(first, frame, first.at);
  for (let i = 1; i < keys.length; i++) {
    const k = keys[i];
    if (frame < k.at) break;
    const over = k.over ?? DEFAULT_OVER;
    const t = over <= 0 ? 1 : smoother((frame - k.at) / over);
    const target = held(k, frame, k.at + over * 0.6, over > 0);
    s = t >= 1 ? target : mix(s, target, t);
  }
  let dx = 0;
  let dy = 0;
  let roll = 0;
  for (const sh of shakes) {
    const over = sh.over ?? 8;
    const n = frame - sh.at;
    if (n < 0 || n >= over) continue;
    const decay = (1 - n / over) ** 2 * (sh.strength ?? 0.06);
    // Flips side every frame: that reads as a hit. A slow wobble reads as a boat.
    const flip = n % 2 === 0 ? 1 : -1;
    dx += flip * decay * (0.7 + 0.3 * rnd1("shake-x", sh.at, n));
    dy -= flip * decay * (0.8 + 0.2 * rnd1("shake-y", sh.at, n));
    roll += flip * decay * 4;
  }
  if (dx || dy) {
    s = { ...s, pos: [s.pos[0] + dx, s.pos[1] + dy, s.pos[2]], look: [s.look[0] + dx, s.look[1] + dy, s.look[2]], roll: s.roll + roll };
  }
  return s;
}

/** Numbers a frame of a track keeps, in this order: pos, look and focus (three each), fov, roll, blur. */
export const TRACK_ROW = 12;

/** The camera of every frame from 0 to `frames - 1`, flat: a row of `TRACK_ROW` numbers a frame. */
export function sampleTrack(lens: (frame: number) => CameraState, frames: number): Float64Array {
  const rows = new Float64Array(frames * TRACK_ROW);
  for (let f = 0; f < frames; f++) {
    const s = lens(f);
    const o = f * TRACK_ROW;
    rows.set(s.pos, o);
    rows.set(s.look, o + 3);
    rows.set(s.focus, o + 6);
    rows[o + 9] = s.fov;
    rows[o + 10] = s.roll;
    rows[o + 11] = s.blur;
  }
  return rows;
}

/**
 * A track eased by a gaussian of `sd` frames, each piece (first and last frame, between two cuts) on its own. Past a
 * piece's ends the way goes on at the mean speed of its first and last `4 sd` frames, so the camera is already moving
 * on a cut and at the scene's start and still moving at the end, though the way as keyed starts and ends at rest (a move
 * eased one by one, mirrored through its end, stayed at rest: 0.3 to 2.3 px/s on the first 6 frames of the channel's
 * scenes). Then each piece's first and last frame is pulled back to the keyed one, the pull fading over `2 sd` frames:
 * a framing cut to is exactly as asked. A way that goes straight through a framing keeps it: the frames around it
 * average to it.
 */
export function smoothTrack(rows: Float64Array, pieces: readonly (readonly [number, number])[], sd: number): Float64Array {
  if (sd <= 0) return rows.slice();
  const out = rows.slice();
  const reach = Math.ceil(sd * 3);
  const w = new Float64Array(2 * reach + 1);
  let sum = 0;
  for (let i = -reach; i <= reach; i++) sum += w[i + reach] = Math.exp(-(i * i) / (2 * sd * sd));
  for (let i = 0; i < w.length; i++) w[i] /= sum;
  const lead = new Float64Array(TRACK_ROW);
  const tail = new Float64Array(TRACK_ROW);
  for (const [s, e] of pieces) {
    if (e <= s) continue;
    const span = Math.max(1, Math.min(e - s, Math.round(4 * sd)));
    for (let c = 0; c < TRACK_ROW; c++) {
      lead[c] = (rows[(s + span) * TRACK_ROW + c] - rows[s * TRACK_ROW + c]) / span;
      tail[c] = (rows[e * TRACK_ROW + c] - rows[(e - span) * TRACK_ROW + c]) / span;
    }
    for (let f = s; f <= e; f++) {
      for (let c = 0; c < TRACK_ROW; c++) {
        let v = 0;
        for (let i = -reach; i <= reach; i++) {
          const g = f + i;
          v += w[i + reach] * (g < s ? rows[s * TRACK_ROW + c] + (g - s) * lead[c] : g > e ? rows[e * TRACK_ROW + c] + (g - e) * tail[c] : rows[g * TRACK_ROW + c]);
        }
        out[f * TRACK_ROW + c] = v;
      }
    }
    // The pull back onto the piece's ends: a bump with no slope where it is whole, so the speed there stays.
    for (const end of [s, e]) {
      for (let c = 0; c < TRACK_ROW; c++) lead[c] = rows[end * TRACK_ROW + c] - out[end * TRACK_ROW + c];
      for (let f = s; f <= e; f++) {
        const k = Math.exp(-(((f - end) / (2 * sd)) ** 2));
        if (k < 1e-4) continue;
        for (let c = 0; c < TRACK_ROW; c++) out[f * TRACK_ROW + c] += lead[c] * k;
      }
    }
  }
  return out;
}

/** The camera of a track on a frame, between two of its rows on a frame in between (motion blur takes those). */
export function trackAt(rows: Float64Array, frame: number): CameraState {
  const last = rows.length / TRACK_ROW - 1;
  const f = clamp(frame, 0, last);
  const a = Math.floor(f);
  const b = Math.min(last, a + 1);
  const t = f - a;
  const v = (c: number) => rows[a * TRACK_ROW + c] + (rows[b * TRACK_ROW + c] - rows[a * TRACK_ROW + c]) * t;
  return {
    pos: [v(0), v(1), v(2)],
    look: [v(3), v(4), v(5)],
    focus: [v(6), v(7), v(8)],
    fov: clamp(v(9), 5, 120),
    roll: v(10),
    blur: Math.max(0, v(11)),
  };
}

/**
 * Where to stand to see something `size` metres tall filling `fill` of a frame's height.
 * `angle` 0 looks from +z, 90 from +x; `height` is the lens over the ground.
 */
export function frameOn(target: Vec3, o: { size?: number; fill?: number; fov?: number; angle?: number; height?: number } = {}): Vec3 {
  const { size = 1.8, fill = 0.6, fov = 34, angle = 0, height = target[1] } = o;
  const d = size / fill / (2 * Math.tan((fov * Math.PI) / 360));
  const a = (angle * Math.PI) / 180;
  return [target[0] + Math.sin(a) * d, height, target[2] + Math.cos(a) * d];
}
