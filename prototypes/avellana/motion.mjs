// Distances in model units. Angles in radians. Durations in seconds.
import { NEUTRAL, gesture, sprung } from './gestures.mjs'
const work = { lead: 1, loop: 6 }
/** What plays once when a mood starts, and what repeats while it lasts, in seconds. */
export const clips = {
  wave: { lead: 0, loop: 3 }, intro: { lead: 0, loop: 6 }, rest: { lead: 0, loop: 6 },
  celebrate: { lead: 0, loop: 3 }, shy: { lead: 0, loop: 3 }, sad: { lead: 0, loop: 6 }, surprised: { lead: 0, loop: 6 },
  think: work, search: work, code: work, review: work, browser: work, plan: work, orchestrate: work, commit: work,
  compact: work, voice: work, video: work, waiting: work, sleep: work,
}
export const durations = Object.fromEntries(Object.entries(clips).map(([k, { lead, loop }]) => [k, lead + loop]))
/** The moment, in seconds, that says the most about each mood. */
export const stills = {
  wave: 1.26, search: 4.6, celebrate: 0.77, surprised: 0.87, sleep: 2.4, code: 1.45, think: 2.1, rest: 0,
  intro: 2.4, sad: 2.1, shy: 1.35, commit: 3.1, waiting: 1.1, review: 4.8, browser: 4.6, plan: 3.4, orchestrate: 1.9,
  voice: 1.6, compact: 2.65, video: 1.45,
}
/** The rest, 0 apart from the arms' resting place, is what the older gestures don't use. */
const extras = Object.fromEntries(Object.entries(NEUTRAL).filter(([k]) =>
  !['crouch', 'lean', 'roll', 'yaw', 'pitch', 'glance', 'tail', 'blink', 'jump'].includes(k)))
const hz = 120
const { sin, cos, PI, max, min } = Math
const tau = 2 * PI
export const sat = (x) => max(0, min(1, x))
export function smooth(x) {
  const u = sat(x)
  return u * u * u * (10 + u * (6 * u - 15))
}
// Lids don't linger halfway, which reads as annoyed.
const lids = (x) => smooth((x - 0.2) / 0.56)
const ramp = (t, a, b) => smooth((t - a) / (b - a))
const windowAt = (t, a, b, c, d) => ramp(t, a, b) - ramp(t, c, d)

// A common gravity makes a shorter hop land sooner. Hold the feet on the
// floor during anticipation and carry the impact velocity into the springs.
const gravity = 3680
function hop(t, start, duration) {
  const elapsed = t - start
  if (elapsed <= 0 || elapsed >= duration) return 0
  return 0.5 * gravity * elapsed * (duration - elapsed)
}

export function poseAt(mood, t) {
  const w = (...keys) => windowAt(t, ...keys)
  const q = (t * tau) / clips[mood].loop
  const cycle = (t * tau) / 3
  const blink = (at) => w(at - 0.083, at, at + 0.026, at + 0.166)
  const breath = sin(cycle - 0.25) + 0.14 * sin(2 * cycle + 0.48)
  const sleepy = mood === 'sleep'
  const g = gesture(mood, t)
  const extra = {}
  for (const k in extras) extra[k] = g[k]
  const typing = mood === 'intro' ? w(0.6, 1.1, 3.75, 4.15) : mood === 'code' ? ramp(t, 0.35, 0.9) : 0
  const pause = Number(mood === 'code') * (w(1.43, 1.7, 2.13, 2.49) + w(4.54, 4.96, 5.39, 5.84))
  const beat = cycle * 7 + 0.6 * sin(3 * cycle)
  const pressL = (typing - pause) * (0.5 + 0.5 * sin(beat)) ** 2
  const pressR = (typing - pause) * (0.5 - 0.5 * sin(beat + 0.47)) ** 2
  const home = mood === 'rest'
  const think = mood === 'think'
  const greet = mood === 'wave'
  const cheer = mood === 'celebrate'
  const startled = mood === 'surprised'
  const search = mood === 'search'
  // The arm rises shoulder first, then elbow, then palm, and waves from the elbow.
  const shoulder = greet ? w(0.12, 0.56, 2.16, 2.84) : 0
  const wave = greet ? w(0.17, 0.68, 2.1, 2.74) : 0
  const openPaw = greet ? w(0.24, 0.7, 2.14, 2.66) : 0
  const swing = greet ? w(0.52, 0.8, 1.66, 2.2) * sin(((t - 0.6) * tau) / 0.48) : 0
  const bow = greet ? w(0, 0.15, 0.17, 0.42) : 0
  const surprise = startled ? w(0.18, 0.37, 1.2, 1.9) : 0
  const asleep = sleepy ? ramp(t, 0.15, 0.95) : 0
  const recoil = startled ? w(0.2, 0.38, 0.42, 0.84) : 0
  const high = cheer ? w(0.29, 0.61, 1.84, 2.57) : 0
  const reach = think ? ramp(t, 0.12, 0.8) : 0
  const tap = reach * (w(1.93, 2.24, 2.31, 2.59) + 0.78 * w(2.73, 2.97, 3.13, 3.41))
  const inspect = search ? ramp(t, 0.05, 0.72) : 0
  const scan = search
    ? 0.81 * w(1.1, 1.7, 1.94, 2.64) - w(2.1, 2.72, 3.22, 4.05) + 0.53 * w(3.78, 4.32, 5.3, 6.1)
    : 0
  const found = search ? w(4.19, 4.52, 5.2, 5.8) : 0
  const nod = sleepy ? w(1.15, 2.15, 2.75, 3.75) : 0
  const rub = home ? w(0.4, 1.17, 2.4, 3.33) : 0
  const listen = home ? w(3.29, 3.86, 4.68, 5.65) : 0
  const jump = cheer ? hop(t, 0.44, 0.517) + hop(t, 1.26, 0.389) : startled ? hop(t, 0.224, 0.335) : 0
  const crouch = cheer
    ? w(0, 0.27, 0.29, 0.44) + 0.53 * w(0.96, 1.056, 1.09, 1.26) + 0.25 * w(1.65, 1.74, 1.76, 1.89)
    : startled
      ? 0.33 * w(0.012, 0.13, 0.15, 0.225)
      : 0.3 * bow - 0.2 * shoulder - 0.05 * swing + g.crouch
  const pinch = cheer ? w(0.54, 0.69, 0.86, 1.02) + w(1.34, 1.46, 1.54, 1.69) : 0
  const blinkAmount = sleepy
    ? lids(asleep)
    : startled
      ? max(blink(1.14), blink(1.53), blink(2.55), blink(3.5))
      : cheer
        ? pinch
        : greet
          ? blink(2.38)
          : g !== NEUTRAL
            ? max(lids(g.blink), lids(g.happy))
            : max(blink(1.56), blink(4.39), blink(4.73) * 0.86)
  const flick = home || think || search ? w(1.17, 1.25, 1.57, 1.68) + w(3.58, 3.7, 3.79, 3.93) : 0
  const shift = w(0.13, 0.25, 0.87, 1.17) - w(1.93, 2.09, 2.74, 2.91)
  const glance = g.glance + (typing
    ? 0.13 * sin(cycle * 2) - pause * 0.23
    : home
      ? -0.12 * shift + 0.18 * listen
      : think
        ? 0.17 * reach - 0.32 * tap
        : search
          ? 0.22 * scan
          : startled
            ? 0.21 * surprise - 0.3 * w(1.26, 1.44, 1.73, 2)
            : -0.05 * wave)
  const lean =
    typing * 17 * sin(cycle) + 27 * listen + 17 * scan + 38 * shoulder - 7 * swing + 12 * reach + 8 * sin(q) + g.lean
  const bob = 4.7 * breath - 52 * crouch - 76 * asleep - 13 * nod
  const roll =
    -0.134 -
    0.068 * typing +
    0.14 * pause +
    0.045 * sin(q) -
    0.06 * shoulder +
    0.028 * swing +
    0.09 * reach -
    0.09 * tap +
    0.11 * high * sin(cycle * 1.55) -
    0.151 * surprise +
    0.32 * asleep +
    0.08 * nod -
    0.14 * listen +
    0.078 * scan +
    g.roll
  const yaw =
    typing * 0.12 * sin(cycle) -
    pause * 0.2 +
    0.058 * sin(q) -
    0.06 * wave +
    0.23 * reach -
    0.16 * tap +
    0.33 * scan +
    0.23 * listen -
    0.15 * recoil -
    0.12 * asleep +
    g.yaw
  const pitch =
    typing * 0.172 -
    0.32 * pause +
    0.034 * (pressL + pressR) +
    0.024 * breath -
    0.15 * reach +
    0.11 * tap -
    0.08 * high -
    0.118 * surprise +
    0.13 * inspect -
    0.17 * found +
    0.24 * asleep +
    0.082 * nod +
    0.091 * rub -
    0.13 * listen +
    0.033 * blinkAmount +
    0.1 * bow -
    0.05 * wave +
    g.pitch
  const tailDrive =
    0.071 * sin(cycle - 0.6) +
    0.033 * cos(q) +
    0.05 * swing +
    0.048 * shoulder -
    0.13 * listen -
    0.165 * asleep +
    0.115 * surprise +
    0.072 * scan +
    0.097 * high * sin(2 * cycle) +
    0.04 * reach +
    g.tail
  return {
    ...extra,
    typing,
    pressR,
    pressL,
    pause,
    asleep,
    shoulder,
    openPaw,
    wave,
    swing,
    surprise,
    recoil,
    high,
    reach,
    tap,
    inspect,
    scan,
    found,
    nod,
    rub,
    listen,
    jump,
    crouch,
    blinkAmount,
    flick,
    glance,
    lean,
    bob,
    roll,
    yaw,
    pitch,
    tailDrive,
    breath,
    cycle,
    pinch,
  }
}

// Solve at a fixed timestep. Warm up over complete loops so playback and
// offline export give the same result even when rendered out of order.
class Spring {
  constructor() {
    this.x = 0
    this.v = 0
  }
  step(target, omega, damping, force = 0) {
    this.v += ((target - this.x) * omega * omega - 2 * damping * omega * this.v + force) / hz
    this.x += this.v / hz
    return this.x
  }
}
const warmUp = 3 * hz
function bake(mood) {
  const { lead, loop } = clips[mood]
  const count = (lead + loop) * hz
  const frames = Array.from({ length: count + (lead ? warmUp : 0) }, (_, i) => poseAt(mood, (lead ? i - warmUp : i) / hz))
  const springs = Object.fromEntries(
    ['chest', 'neck', 'earL', 'earR', 'crest', 'base', 'tip', 'side', 'wrist', 'hand', 'digits', 'jaw', ...sprung].map((key) => [
      key,
      new Spring(),
    ]),
  )
  const s = springs
  let previousY = 0,
    previousSpeed = 0
  // A clip with an entrance starts from rest. The others warm up over two whole loops.
  for (let i = lead ? -warmUp : -2 * count; i < count; i++) {
    const frame = frames[lead ? i + warmUp : (i + 2 * count) % count]
    const { jump, bob, roll, pitch, yaw, flick, tailDrive, swing, tap, high } = frame
    const speed = (jump - previousY) * hz
    const acceleration = (speed - previousSpeed) * hz
    const chest = s.chest.step(bob, 31, 0.58, -acceleration * 0.67)
    const neck = s.neck.step(chest, 24, 0.65, -acceleration * 0.26)
    const earL = s.earL.step(-roll - 0.52 * yaw + 0.22 * flick, 30, 0.36, -acceleration * 0.0039)
    const earR = s.earR.step(-roll + 0.52 * yaw - 0.145 * flick, 26, 0.38, acceleration * 0.0036)
    const crest = s.crest.step(pitch - 0.28 * roll, 27, 0.29, -acceleration * 0.0048)
    const base = s.base.step(tailDrive, 17, 0.59, -acceleration * 0.00098)
    const tip = s.tip.step(base, 12, 0.55, -acceleration * 0.0017)
    const side = s.side.step(-0.48 * yaw + 0.08 * Math.sin(frame.cycle - 0.13), 14, 0.62)
    const wrist = s.wrist.step(0.4 * tap + 0.33 * high, 25, 0.48, -acceleration * 0.0022)
    // The hand trails the forearm and the fingers trail the hand.
    const hand = s.hand.step(swing, 27, 0.52)
    const digits = s.digits.step(hand, 30, 0.5)
    const jaw = s.jaw.step(frame.surprise + 0.82 * high + 0.72 * frame.wave + frame.mouth, 26, 0.61)
    const arms = {}
    for (const key of sprung) arms[key] = s[key].step(frame[key], 30, 0.68)
    if (lead || i >= 0)
      Object.assign(frame, {
        ...arms,
        chest,
        neck,
        earL: earL + roll,
        earR: earR + roll,
        crest: crest - pitch + 0.28 * roll,
        base,
        tip,
        side,
        wrist,
        hand,
        digits,
        jaw,
      })
    previousY = jump
    previousSpeed = speed
  }
  if (!lead) return frames
  frames.splice(0, warmUp)
  // The pose is the same at both ends of the loop. This hides what the springs remember.
  const seam = 0.2 * hz
  for (let i = 0; i < seam; i++) {
    const frame = frames[count - seam + i],
      twin = frames[lead * hz - seam + i]
    const u = smooth((i + 1) / seam)
    for (const key in frame) if (key !== 'cycle') frame[key] += (twin[key] - frame[key]) * u
  }
  return frames
}
// Height of the laptop over the desk: it is let go, and bounces once.
function landing(t) {
  const u = (t - 0.16) / 0.2
  if (u < 1) return 120 * (1 - max(0, u) ** 2)
  const b = (u - 1) / 0.6
  return b < 1 ? 46 * b * (1 - b) : 0
}
const table = new Map()
export function sample(mood, seconds) {
  if (!table.has(mood)) table.set(mood, bake(mood))
  const timeline = table.get(mood)
  const { lead, loop } = clips[mood]
  const clock = seconds < lead + loop ? Math.max(0, seconds) : lead + ((seconds - lead) % loop)
  const at = clock * hz
  const i = Math.min(Math.floor(at), timeline.length - 1)
  const first = timeline[i],
    second = timeline[i + 1 < timeline.length ? i + 1 : lead * hz]
  const frame = {}
  for (const key in first) frame[key] = first[key] + (second[key] - first[key]) * (at - i)
  frame.clock = clock
  // The desk stands up, the laptop lands on it and opens. The introduction also packs it away.
  const last = mood === 'intro' ? 1 : 0
  const out = (a, b) => last * ramp(clock, a, b)
  const uses = last || mood === 'code'
  frame.open = uses ? ramp(clock, 0, 0.3) - out(4.6, 4.95) : 0
  frame.carry = uses ? ramp(clock, 0.1, 0.28) - out(4.36, 4.62) : 0
  frame.fall = uses ? landing(clock) + 150 * out(4.3, 4.66) : 0
  frame.hinge = uses ? ramp(clock, 0.42, 0.86) + 0.038 * windowAt(clock, 0.74, 0.86, 0.88, 0.99) - out(3.95, 4.36) : 0
  return frame
}
