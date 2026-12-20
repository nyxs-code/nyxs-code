// Keyed poses for the gestures that act with both arms.
//
// Arm targets are written once and mirrored: x is the distance of the wrist from the middle of the
// body, outwards; y and z are model units. rz lifts the fingers (0 points them at the other hand,
// PI/2 straight up), rx rolls the palm (0 faces the chest, -PI the viewer, PI/2 up, -PI/2 the
// other hand) and ry tips the fingers away from the viewer. el pushes the elbow out, fw forwards.
const { sin, cos, PI, max, min } = Math
const sat = (x) => max(0, min(1, x))
const smooth = (x) => {
  const u = sat(x)
  return u * u * u * (10 + u * (6 * u - 15))
}
export const ramp = (t, a, b) => smooth((t - a) / (b - a))
export const windowAt = (t, a, b, c, d) => ramp(t, a, b) - ramp(t, c, d)

const ARM = { on: 0, x: 82, y: -233, z: 239, rx: 0, ry: 0, rz: 0.07, big: 0, el: 0, fw: 0, curl: 0, spread: 0, grip: 0, head: 0 }
export const armKeys = ['L', 'R'].flatMap((s) => Object.keys(ARM).map((k) => s + k))
/** The arm channels that swing on a spring, so a hand overshoots and settles. */
export const sprung = armKeys.filter((k) => /^.(x|y|z|rx|ry|rz)$/.test(k))
export const NEUTRAL = {
  ...Object.fromEntries(['L', 'R'].flatMap((s) => Object.entries(ARM).map(([k, v]) => [s + k, v]))),
  crouch: 0, lean: 0, roll: 0, yaw: 0, pitch: 0, glance: 0, lookY: 0, tail: 0, blink: 0, jump: 0,
  mouth: 0, round: 0, wide: 0, happy: 0, sad: 0, blush: 0, shutL: 0, shutR: 0, droop: 0, foot: 0,
  show: 0, done: 0, work: 0, hit: 0,
}
const arm = (s, x, y, z, rx, ry, rz, more = {}) =>
  Object.fromEntries(Object.entries({ on: 1, x, y, z, rx, ry, rz, ...more }).map(([k, v]) => [s + k, v]))
const L = (...a) => arm('L', ...a)
const R = (...a) => arm('R', ...a)
const both = (...a) => ({ ...L(...a), ...R(...a) })

function track(t, frames) {
  let i = 0
  while (i < frames.length - 2 && t >= frames[i + 1][0]) i++
  const [ta, a] = frames[i],
    [tb, b] = frames[i + 1]
  const u = smooth((t - ta) / (tb - ta))
  const out = { ...NEUTRAL }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const from = a[k] ?? NEUTRAL[k]
    out[k] = from + ((b[k] ?? NEUTRAL[k]) - from) * u
  }
  return out
}
const blinks = (t, ...at) => max(0, ...at.map((b) => windowAt(t, b - 0.083, b, b + 0.026, b + 0.166)))
const wave = (t, period, phase = 0) => sin(((t - phase) / period) * 2 * PI)

/** Where the wrist goes so a pen or baton held in the right hand has its tip on a point. */
export const penLength = 118
const penRoll = { rx: 0.62, ry: 0, rz: 0.62 }
function penAt(x, y, z) {
  // Offset from the wrist to the closed hand, then down the shaft, turned as the hand is.
  const [vx, vy, vz] = [-50 * 1.15, 14 * 1.15 - penLength, 11 * 1.15]
  const y1 = vy * cos(penRoll.rx) - vz * sin(penRoll.rx),
    z1 = vy * sin(penRoll.rx) + vz * cos(penRoll.rx)
  const c = cos(-penRoll.rz),
    s = sin(-penRoll.rz)
  return R(x - 535 - (vx * c - y1 * s), y - (vx * s + y1 * c), z - z1, penRoll.rx, penRoll.ry, penRoll.rz, {
    big: 0.15, grip: 1, el: 0.9, fw: 1.1,
  })
}

/** Plan: the clipboard, with its right side turned back so the writing arm passes in front. */
export const board = { x: 438, y: -232, z: 300, turn: 0.36, tilt: 0.04 }
/** A point of the sheet, from its top left corner, in model units. */
export function boardPoint(px, py, lift = 0) {
  const x = px - 116,
    y = 126 - py
  const x1 = x * cos(board.tilt) - y * sin(board.tilt)
  const [c, s] = [cos(board.turn), sin(board.turn)]
  const z1 = 11 + lift
  return [board.x + x1 * c + z1 * s, board.y + x * sin(board.tilt) + y * cos(board.tilt), board.z - x1 * s + z1 * c]
}
/** Commit: the node drops in, is caught, admired and put away against the chest. */
export const commitDrop = { start: 1.3, land: 1.86, from: 600 }
/** Video: the moments the clapperboard shuts. */
export const claps = [1.6, 4.2]
/** Compact: each squeeze of the pages. */
export const squeezes = [1.4, 2.2, 3, 3.78]
export const planLines = [1.55, 2.95, 4.35]
/** When a finished sheet is flicked away, leaving a clean one for the next round. */
export const flips = { plan: 5.6, review: 5.45 }

// The ones that go with work in progress play second 0 to 1 once, to take out what they hold, and
// repeat 1 to 7 without putting it down: the pose at 7 is the pose at 1. Their waves divide 6.
const gestures = {
  // Startled with the hands up, then worried behind them.
  surprised(t) {
    const up = { ...both(268, -40, 292, -PI, -0.15, 1.95, { big: 0.5, spread: 1, el: 0.5 }) }
    const gasp = { ...both(98, -74, 312, 0, 0, 1.15, { big: 0.35, head: 1, el: 0.7, curl: 0.3 }), sad: 0.45, roll: 0.05 }
    const g = track(t, [[0, {}], [0.2, both(100, -270, 238, 0, 0, 0)], [0.44, up], [0.86, up], [1.3, gasp], [3.05, gasp], [3.75, {}], [6, {}]])
    g.wide = 0.5 * windowAt(t, 1.2, 1.6, 2.6, 3.2)
    g.yaw = 0.1 * windowAt(t, 1.7, 2, 2.2, 2.5) - 0.1 * windowAt(t, 2.3, 2.6, 2.8, 3.2)
    g.glance = 1.3 * g.yaw
    g.show = windowAt(t, 0.2, 0.36, 1.35, 1.7)
    return g
  },
  // Both hands go up and wide; the hops and the confetti stay as they were.
  celebrate(t) {
    const up = (side) => {
      const w = 0.13 * wave(t, 0.42, side * 0.06)
      return [358 + 90 * w, 34, 236, -PI, -0.2, 1.98 + 1.3 * w, { big: 0.6, spread: 1, el: 0.3 }]
    }
    const high = { ...L(...up(-1)), ...R(...up(1)) }
    const low = both(128, -292, 235, 0, 0, -0.3, { big: 0.1 })
    return track(t, [[0, {}], [0.27, low], [0.62, high], [1.86, high], [2.6, {}], [3, {}]])
  },

  // "Oh no", both hands on the cheeks, then it all drops: ears, shoulders, tail and a tear.
  sad(t) {
    const cheeks = { ...both(158, -14, 318, 0, 0, 1.75, { big: 0.5, head: 1, el: 0.6 }), wide: 1, mouth: 0.75, round: 1, sad: 0.5, pitch: -0.06 }
    const slump = { ...both(112, -352, 236, 0.1, 0, -0.95, { curl: 0.5 }), sad: 1, droop: 1, crouch: 0.85, pitch: 0.2, roll: 0.06, lookY: 0.2, tail: -0.22 }
    const sigh = { ...slump, crouch: 0.42, pitch: 0.12, ...both(118, -330, 236, 0.1, 0, -0.85, { curl: 0.5 }) }
    const g = track(t, [[0, {}], [0.12, { crouch: 0.5 }], [0.4, cheeks], [1.15, cheeks], [1.65, slump], [2.7, slump], [3.3, sigh], [3.85, slump], [5, slump], [5.75, {}], [6, {}]])
    const no = windowAt(t, 0.38, 0.58, 0.95, 1.3)
    g.yaw += 0.17 * no * wave(t, 0.44, 0.5)
    g.lean += 9 * no * wave(t, 0.44, 0.45)
    g.yaw += 0.13 * windowAt(t, 1.8, 2.2, 4.2, 4.9)
    g.blink = max(g.blink, blinks(t, 1.62, 3.9, 5.3))
    g.show = windowAt(t, 0.22, 0.38, 1.15, 1.45)
    return g
  },

  // Covers its eyes, peeks between the hands, covers them again and gives in to a smile.
  shy(t) {
    const cover = { ...L(152, 58, 272, 0, 0, 1.42, { big: 0.95, head: 1, el: 0.5 }), ...R(128, 80, 272, 0, 0, 1.5, { big: 0.95, head: 1, el: 0.5 }), blush: 1, roll: 0.1, pitch: 0.12, crouch: 0.4, shutL: 1, shutR: 1 }
    const peek = { ...cover, ...R(156, -40, 306, 0, 0, 1.75, { big: 0.6, head: 1, el: 0.4 }), shutR: 0, roll: -0.04, pitch: 0.02, yaw: 0.08, crouch: 0.2 }
    const smile = { ...both(62, -150, 268, 0, 0, 0.95, { big: 0.2, curl: 0.5 }), blush: 1, happy: 1, mouth: 0.3, roll: 0.14, pitch: 0.05, crouch: 0.15 }
    const g = track(t, [[0, {}], [0.12, { blush: 0.5, crouch: 0.25 }], [0.42, cover], [0.9, cover], [1.15, peek], [1.65, peek], [1.98, smile], [2.5, smile], [2.95, {}], [3, {}]])
    g.lean += 11 * windowAt(t, 0.4, 0.7, 2.4, 2.8) * wave(t, 1)
    g.shutR = max(g.shutR, blinks(t, 1.46))
    g.glance += 0.08 * windowAt(t, 1.1, 1.2, 1.55, 1.75)
    return g
  },

  commit(t) {
    const cup = (y) => both(92, y, 305, 1.35, 0.15, 0.12, { big: 0.35, curl: 0.35, el: 0.35 })
    const look = { lookY: -0.3, pitch: -0.17 }
    const { start, land } = commitDrop
    const ready = { ...cup(-170), ...look, crouch: 0.1 }
    const hug = { ...both(62, -196, 262, 0.1, 0, 0.35, { big: 0.2, curl: 0.4 }), happy: 1, pitch: 0.12, crouch: 0.2 }
    const g = track(t, [
      [0, {}], [0.6, ready], [start, ready], [land - 0.02, { ...cup(-138), lookY: -0.1, pitch: -0.05, mouth: 0.4 }],
      [land + 0.16, { ...cup(-222), lookY: 0.2, pitch: 0.13, crouch: 0.9, blink: 1 }],
      [2.38, { ...cup(-178), happy: 1, blink: 1, mouth: 0.7, roll: 0.07, pitch: -0.05 }], [4.1, { ...cup(-178), happy: 1, mouth: 0.6, roll: -0.05, pitch: -0.04 }],
      [4.4, { ...cup(-178), mouth: 0.4, lookY: 0.2, pitch: 0.08 }], [4.8, { ...cup(-178), lookY: 0.2, pitch: 0.1 }],
      [5.3, hug], [5.75, hug], [6.5, ready], [7, ready],
    ])
    const proud = windowAt(t, 2.5, 2.8, 4, 4.4)
    g.crouch -= 0.2 * proud * max(0, wave(t, 0.8, 2.5))
    g.done = windowAt(t, 2.55, 2.85, 4.6, 5)
    g.hit = windowAt(t, land, land + 0.06, land + 0.1, land + 0.5)
    g.tail = 0.16 * proud * wave(t, 0.8, 2.4)
    g.blink = max(g.blink, blinks(t, 6.2))
    return g
  },

  // Hands on the hips and a foot that won't keep still.
  waiting(t) {
    const hips = both(272, -296, 150, 0.25, 0.3, -0.5, { big: 0.3, el: 1.6, curl: 0.4 })
    const you = { ...hips, roll: 0.13, pitch: -0.03, lean: 6 }
    const aside = { ...hips, roll: -0.05, yaw: 0.2, glance: 0.2, lean: -10, lookY: -0.1 }
    const sigh = { ...hips, roll: 0.02, pitch: 0.1, crouch: 0.6, blink: 1, yaw: 0.05 }
    const g = track(t, [[0, {}], [0.55, you], [1.9, you], [2.3, aside], [3.25, aside], [3.6, sigh], [4, sigh], [4.4, { ...you, roll: 0.19 }], [5.6, { ...you, roll: 0.19 }], [6.2, you], [7, you]])
    const tap = windowAt(t, 0.5, 0.75, 3.1, 3.35) + windowAt(t, 4.3, 4.55, 5.2, 5.45) + ramp(t, 6.2, 6.45)
    g.foot = tap * max(0, wave(t, 0.375)) ** 0.7
    g.crouch -= 0.06 * g.foot
    g.tail = 0.1 * wave(t, 1.5)
    g.blink = max(g.blink, blinks(t, 1.4, 2.25, 5.5))
    g.show = ramp(t, 0.4, 0.75)
    return g
  },

  // Reads the page line by line, then approves it.
  review(t) {
    const hold = (y, tilt = 0) => ({ ...L(150, y - 4 * tilt, 356, 0.1, 0, 0.12 + tilt * 0.05, { big: 0.3, curl: 0.7, el: 0.5 }), ...R(150, y + 4 * tilt, 356, 0.1, 0, 0.12 - tilt * 0.05, { big: 0.3, curl: 0.7, el: 0.5 }) })
    const read = { ...hold(-250), pitch: 0.17, lookY: 0.26 }
    const proud = { ...hold(-222), happy: 1, mouth: 0.6, pitch: -0.05, roll: 0.1 }
    const g = track(t, [[0, {}], [0.6, read], [4.05, read], [4.45, proud], [5.3, proud], [6, read], [7, read]])
    const reading = windowAt(t, 1.05, 1.35, 3.75, 4.1)
    const line = (t - 1.15) / 0.92
    const sweep = line - Math.floor(line)
    g.glance += reading * (-0.16 + 0.32 * smooth(sweep / 0.86) * (1 - ramp(sweep, 0.88, 1)))
    g.yaw += reading * (-0.04 + 0.08 * smooth(sweep / 0.86) * (1 - ramp(sweep, 0.88, 1)))
    g.roll += 0.05 * reading * wave(t, 3)
    g.work = sat((t - 1.15) / 2.76)
    g.blink = max(g.blink, blinks(t, 3.02, 4.15, 6.1))
    g.show = ramp(t, 0.18, 0.6)
    g.done = windowAt(t, 4.3, 4.55, 5.35, 5.65)
    return g
  },

  // Points at a link of the floating window, presses it and the page changes.
  browser(t) {
    const rest = L(96, -215, 246, 0, 0, 0.3)
    const aim = (press) => ({ ...L(316 + 12 * press, -32 + 14 * press, 270 + 10 * press, -0.5, -0.1, 2.25, { big: 0.45, el: 0.3 }), yaw: -0.26, glance: -0.22, lookY: -0.12, lean: 26, roll: 0.02 })
    const look = { ...rest, yaw: -0.24, glance: -0.22, lookY: -0.16, lean: 24 }
    const joy = { ...aim(0), happy: 1, mouth: 0.65, roll: 0.09, yaw: -0.12, glance: 0 }
    const g = track(t, [[0, {}], [0.6, look], [2.2, look], [2.75, aim(0)], [3.3, aim(0)], [3.46, aim(1)], [3.75, aim(0)], [4.2, joy], [5.1, joy], [5.9, look], [7, look]])
    // It goes back to the top while the other page covers it.
    g.work = t < 5 ? ramp(t, 1.15, 1.6) * 0.4 + ramp(t, 1.75, 2.25) * 0.6 : 0
    g.lookY += 0.09 * windowAt(t, 1.1, 1.4, 2.1, 2.4) * wave(t, 0.65, 1.1)
    g.hit = windowAt(t, 3.38, 3.46, 3.5, 4)
    g.done = ramp(t, 3.46, 3.75) - ramp(t, 5.75, 6.15)
    g.show = ramp(t, 0.1, 0.55)
    g.blink = max(g.blink, blinks(t, 2.55, 5.6))
    return g
  },

  // A clipboard in one hand, a pencil in the other: three lines, three ticks.
  plan(t) {
    const board = L(238, -402, 342, 0.1, 0, 0.1, { big: 0.3, curl: 0.7, el: 0.3 })
    const look = { pitch: 0.15, lookY: 0.22, yaw: -0.04, roll: 0.05 }
    const at = (i, x, y = 0, z = 0) => ({ ...board, ...penAt(...boardPoint(37 + x, 79 + 62 * i - y, z)), ...look })
    const away = { ...board, ...penAt(610, -130, 385), ...look }
    const frames = [[0, {}], [0.6, away], [1.1, away]]
    planLines.forEach((start, i) => {
      frames.push([start - 0.12, at(i, -10, 4, 9)], [start + 0.1, at(i, -1, -8)], [start + 0.34, at(i, 19, 19)])
      frames.push([start + 0.62, { ...away, happy: i === 2 ? 1 : 0.6, mouth: 0.35, pitch: 0.02, lookY: 0 }], [start + 0.82, away])
    })
    const proud = { ...board, ...penAt(690, -60, 375), happy: 1, mouth: 0.65, roll: 0.1, pitch: -0.04 }
    frames.splice(-1, 1, [5.05, proud], [5.45, proud], [6.1, away], [7, away])
    const g = track(t, frames)
    g.crouch -= planLines.reduce((v, s) => v + 0.3 * windowAt(t, s + 0.3, s + 0.45, s + 0.5, s + 0.75), 0)
    g.show = ramp(t, 0.16, 0.6)
    g.blink = max(g.blink, blinks(t, 1.3, 3.75, 6.15))
    return g
  },

  // Conducts in four: down, in, out, up. The little ones hop on the beat.
  orchestrate(t) {
    const beat = 1
    const u = (t % beat) / beat
    const s = ramp(t, 0.3, 0.8)
    const bx = 34 * sin(2 * PI * u) + 13 * sin(4 * PI * u),
      by = 52 * cos(2 * PI * u) - 16 * cos(4 * PI * u)
    const raised = {
      ...R(312 + bx, -52 + by, 292, 0.1, -0.1, 0.3 + 0.005 * bx, { big: 0.4, grip: 1, el: 0.5 }),
      ...L(338 + bx * 0.8, -58 + by * 0.7, 270, -PI * 0.85, -0.1, 1.8 + 0.006 * bx, { big: 0.5, spread: 0.7, el: 0.4 }),
      mouth: 0.35, happy: 0.0, pitch: -0.05,
    }
    const g = track(t, [[0, {}], [0.6, raised], [7, raised]])
    g.happy = windowAt(t, 1.5, 1.7, 2.5, 2.7) + windowAt(t, 3.9, 4.1, 4.9, 5.1)
    g.roll += s * 0.1 * wave(t, beat * 2)
    g.lean += s * 14 * wave(t, beat * 2, 0.1)
    g.yaw += s * 0.16 * wave(t, 6, 0.4)
    g.crouch += s * 0.28 * max(0, -cos(2 * PI * u))
    g.tail = s * 0.13 * wave(t, beat * 2, 0.2)
    g.show = ramp(t, 0.2, 0.6)
    g.work = u
    g.blink = blinks(t, 0.5, 3.3)
    return g
  },

  // Talks for half of the loop, then cups the headphone and listens.
  voice(t) {
    const talkA = { ...L(262, -176, 300, -PI * 0.75, -0.5, 2.1, { big: 0.35, el: 0.5, spread: 0.5 }), pitch: -0.04, roll: 0.05 }
    const talkB = { ...L(318, -128, 300, -PI * 0.75, -0.5, 2.35, { big: 0.35, el: 0.5, spread: 0.5 }), pitch: 0.02, roll: -0.03 }
    const listen = { ...R(304, 66, 112, -1.15, 0, 1.5, { big: 0.5, head: 1, el: 0.9, curl: 0.4 }), roll: -0.13, yaw: 0.1, glance: 0.12, lookY: -0.08 }
    const agree = { ...listen, happy: 1, mouth: 0.35, pitch: 0.04 }
    const g = track(t, [[0, {}], [0.6, talkA], [1.05, talkA], [1.55, talkB], [2.05, talkA], [2.6, talkB], [3, talkA], [3.5, listen], [4.5, listen], [4.8, agree], [5.5, agree], [6.2, talkA], [7, talkA]])
    const talk = windowAt(t, 0.4, 0.6, 2.95, 3.2) + ramp(t, 6.2, 6.45)
    const syllable = 0.5 + 0.5 * wave(t, 0.25) * (0.6 + 0.4 * wave(t, 1))
    g.mouth += talk * (0.12 + 0.75 * syllable)
    g.round += talk * 0.5 * (0.5 + 0.5 * wave(t, 0.75))
    g.work = talk
    g.done = windowAt(t, 3.35, 3.6, 5.5, 5.8)
    g.pitch += 0.1 * windowAt(t, 3.6, 3.9, 5.3, 5.6) * max(0, wave(t, 0.75, 3.7))
    g.show = ramp(t, 0.02, 0.3)
    g.blink = max(g.blink, blinks(t, 0.2, 2.2, 3.5, 6.05))
    return g
  },

  // Squeezes a stack of pages between its palms until only a small block is left.
  compact(t) {
    const widths = [214, 170, 128, 88, 48]
    const palms = (w, push = 0) => both(w + 26, -236 + 8 * push, 322, -PI / 2, -0.35, 1.25, { big: 0.4, el: 0.9 - 0.2 * push })
    const open = { ...palms(widths[0] + 24), lookY: 0.2, pitch: 0.08 }
    const frames = [[0, {}], [0.6, open], [1.1, open]]
    squeezes.forEach((s, i) => {
      frames.push([s - 0.1, { ...palms(widths[i] + 8), lookY: 0.2, pitch: 0.04, crouch: -0.12 }])
      frames.push([s + 0.12, { ...palms(widths[i + 1] - 5, 1), blink: 1, pitch: 0.17, crouch: 0.65, sad: 0.25 }])
      frames.push([s + 0.42, i === 3 ? { ...palms(widths[4]), happy: 1, blink: 1 } : { ...palms(widths[i + 1]), lookY: 0.2, pitch: 0.08, crouch: 0.1 }])
    })
    const hold = { ...palms(widths[4]), happy: 1, mouth: 0.65, pitch: -0.04, roll: 0.08 }
    frames.push([4.55, hold], [5.2, hold], [5.95, open], [7, open])
    const g = track(t, frames)
    g.lean += squeezes.reduce((v, s) => v + 5 * windowAt(t, s - 0.05, s + 0.05, s + 0.12, s + 0.3) * wave(t, 0.09), 0)
    g.done = ramp(t, squeezes[3], squeezes[3] + 0.25) - Number(t > 5.8)
    g.hit = windowAt(t, squeezes[3] + 0.06, squeezes[3] + 0.14, squeezes[3] + 0.2, squeezes[3] + 0.75)
    g.show = windowAt(t, 0.12, 0.55, 5.25, 5.6) + ramp(t, 6.05, 6.5)
    g.work = t > 5.8 ? 0 : squeezes.reduce((v, s) => v + ramp(t, s - 0.06, s + 0.12) / 4, 0)
    return g
  },

  // Opens the clapperboard, shuts it with a snap that makes it blink, and films.
  video(t) {
    const stick = (open) => {
      const a = 0.04 + 0.36 * open
      // The hand rides on the free end of the stick, which turns about its left end.
      return { x: 372 + 268 * cos(a) - 535 - 8, y: -164 + 268 * sin(a) + 12 }
    }
    const pose = (open, more = {}) => {
      const { x, y } = stick(open)
      return { ...L(176, -322, 352, 0.1, 0, 0.1, { big: 0.3, curl: 0.7, el: 0.4 }), ...R(x + 40, y, 352, 0.25, 0, 0.1 + 0.35 * open, { big: 0.3, curl: 0.6, el: 0.7 }), work: open, ...more }
    }
    const frames = [[0, {}], [0.6, pose(0.15, { lookY: 0.15 })], [1.1, pose(0.15, { lookY: 0.15 })]]
    claps.forEach((s, i) => {
      frames.push([s - 0.22, pose(1, { crouch: -0.15, mouth: 0.3, pitch: -0.05 })], [s - 0.1, pose(1, { crouch: -0.15, mouth: 0.3, pitch: -0.05 })])
      frames.push([s, pose(0, { blink: 0.8, crouch: 0.5, pitch: 0.08 })], [s + 0.12, pose(0, { blink: 1, crouch: 0.5, pitch: 0.08 })])
      frames.push([s + 0.5, pose(0, { happy: i ? 1 : 0, blink: i, roll: 0.08, mouth: 0.45 })], [s + 1.1, pose(i ? 0 : 0.1, { happy: i ? 1 : 0, roll: 0.08, mouth: i ? 0.4 : 0.2 })])
    })
    frames.push([6.1, pose(0.15, { lookY: 0.15 })], [7, pose(0.15, { lookY: 0.15 })])
    const g = track(t, frames)
    g.hit = claps.reduce((v, s) => v + windowAt(t, s - 0.03, s + 0.04, s + 0.08, s + 0.45), 0)
    g.show = ramp(t, 0.14, 0.58)
    g.done = windowAt(t, claps[0] + 0.1, claps[0] + 0.3, 5.6, 5.95)
    g.yaw += 0.1 * windowAt(t, 2.2, 2.6, 3.2, 3.7)
    g.blink = max(g.blink, blinks(t, 3, 6))
    return g
  },

  // Takes the laptop out, types for a while, packs it away and greets with a nod.
  intro(t) {
    const g = { ...NEUTRAL }
    const nod = windowAt(t, 4.95, 5.2, 5.25, 5.6)
    g.happy = windowAt(t, 4.9, 5.05, 5.5, 5.7)
    g.mouth = 0.6 * g.happy
    g.pitch = 0.12 * nod
    g.crouch = 0.35 * nod + 0.3 * windowAt(t, 0, 0.14, 0.2, 0.45)
    g.roll = 0.08 * g.happy
    return g
  },
}
export function gesture(mood, t) {
  return gestures[mood]?.(t) ?? NEUTRAL
}
