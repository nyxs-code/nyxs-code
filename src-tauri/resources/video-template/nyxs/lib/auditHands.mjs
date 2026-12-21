// Faults of hands, feet and props, from what the 3D kit measures on each frame (kit3d/contactField.ts, noted by
// kit3d/audit.ts): a hand inside what it holds or touches, a held thing away from the palm, a foot that slides while
// it bears weight, a prop that slides over what holds it. Pure: lib/audit.mjs calls it, and
// src/lib/video/__tests__/videoAuditHands.test.ts checks it. One pass over the notes, well under 1 µs a note.
//
// A finding: { code, severity, from, to, what }, as in audit.mjs. Frames are inclusive.

/** Metres a palm, a fingertip or the back of a hand may go into a thing before it shows. */
export const HAND_INSIDE = 0.005;
/** From this much it goes right through: high. */
const HAND_THROUGH = 0.02;
/** Metres a held thing may be off the palm's face. */
export const HELD_GAP = 0.015;
/** From this far it has left the hand (the shield that flew off): high. */
const HELD_GONE = 0.05;
/** Pixels, at 1080 x 1920, a foot bearing weight may go from one frame to the next. */
export const FOOT_SLIP_PX = 2;
/** Pixels, at 1080 x 1920, a resting prop may slide over what holds it from one frame to the next. */
export const PROP_SLIDE_PX = 2;
/** One frame that far is a pop worth telling alone. */
const POP_PX = 6;
/** From this far a frame: high. */
const SLIP_HIGH_PX = 8;
/** The picture the pixels are counted in, whatever the video's size: what a phone shows. */
const PICTURE = [1080, 1920];

const SIDE = ["left", "right"];
const cm = (m) => `${(m * 100).toFixed(1)} cm`;
const px = (v) => `${v.toFixed(1)} px`;
const whoOf = (n) => (n.n ? n.n : "a character");

/** Frames that belong together, with gaps of up to `gap`. */
function spans(frames, gap = 1) {
  const out = [];
  for (const f of [...new Set(frames)].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && f - last[1] <= gap + 1) last[1] = f;
    else out.push([f, f]);
  }
  return out;
}

/** Where a point of the world falls in the picture, in pixels at 1080 x 1920; null behind the camera. */
export function project(pv, p) {
  const w = pv[3] * p[0] + pv[7] * p[1] + pv[11] * p[2] + pv[15];
  if (!(w > 1e-6)) return null;
  const x = (pv[0] * p[0] + pv[4] * p[1] + pv[8] * p[2] + pv[12]) / w;
  const y = (pv[1] * p[0] + pv[5] * p[1] + pv[9] * p[2] + pv[13]) / w;
  return [((x + 1) / 2) * PICTURE[0], ((1 - y) / 2) * PICTURE[1]];
}

const inPicture = (p) => p[0] >= 0 && p[0] <= PICTURE[0] && p[1] >= 0 && p[1] <= PICTURE[1];

/**
 * How far apart two points of the world are in the picture of camera `pv`, or null when either is behind the camera.
 * With `seen`, also null when both are out of the picture: nobody sees a foot slide off screen (a walker's first
 * step, 2 m left of the picture, measured 68 px a frame there). A prop is measured at its middle, which may be off
 * screen while the rest of it shows, so it is always counted.
 */
function apart(pv, a, b, seen = false) {
  const p = project(pv, a);
  const q = project(pv, b);
  if (!p || !q || (seen && !inPicture(p) && !inPicture(q))) return null;
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
}

/** A vector turned by a quaternion [x, y, z, w]. */
function turned([qx, qy, qz, qw], [x, y, z]) {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
}

/**
 * Faults found by measure, kept by key (same thing, same fault) with each frame's amount; told as spans with the
 * largest amount of each.
 */
function collector() {
  const faults = new Map();
  return {
    add(key, code, f, amount, make) {
      if (!faults.has(key)) faults.set(key, { code, make, at: new Map() });
      const e = faults.get(key);
      e.at.set(f, Math.max(e.at.get(f) ?? 0, amount));
    },
    found(least) {
      const out = [];
      for (const e of faults.values()) {
        for (const [from, to] of spans([...e.at.keys()])) {
          let most = 0;
          for (const [f, v] of e.at) if (f >= from && f <= to) most = Math.max(most, v);
          const x = e.make(most, to - from + 1);
          if (x && to - from + 1 >= (least[e.code] ?? 1)) out.push({ code: e.code, from, to, ...x });
        }
      }
      return out;
    },
  };
}

/** The notes of the people with measures, by character and frame; the last one of a frame wins. */
function peopleByFrame(notes) {
  const byId = new Map();
  for (const n of notes) {
    if (n.k || !n.pv) continue;
    const key = `${n.id}|${n.n ?? ""}`;
    if (!byId.has(key)) byId.set(key, new Map());
    byId.get(key).set(n.f, n);
  }
  return byId;
}

/** Hands, feet and props: what the kit measured, against the limits above. */
export function handFindings(notes) {
  const c = collector();
  const people = peopleByFrame(notes);
  /** Bodies someone's hand is on, by frame: a prop in a hand or pushed is not sliding on its own. */
  const handled = new Map();

  for (const [key, frames] of people) {
    for (const [f, n] of frames) {
      const who = whoOf(n);
      for (const i of [0, 1]) {
        const held = n.held?.[i];
        if (held) {
          const [gap, into, name] = held;
          if (into > HAND_INSIDE) {
            c.add(`in|${key}|${i}|${name}|${n.s}`, "hand-inside", f, into, (m) => ({
              severity: m > HAND_THROUGH ? "high" : "medium",
              what: `the ${SIDE[i]} hand of ${who} goes ${cm(m)} into ${name}, the thing it holds`,
            }));
          }
          if (gap > HELD_GAP) {
            c.add(`gap|${key}|${i}|${name}|${n.s}`, "held-gap", f, gap, (m) => ({
              severity: m > HELD_GONE ? "high" : "medium",
              what: `${name} is ${cm(m)} off the palm of the ${SIDE[i]} hand of ${who}${m > HELD_GONE ? ": it floats away from the hand" : ""}`,
            }));
          }
        }
        const touch = n.touch?.[i];
        if (touch) {
          const [body, name, into] = touch;
          if (!handled.has(f)) handled.set(f, new Set());
          handled.get(f).add(body);
          if (into > HAND_INSIDE) {
            c.add(`touch|${key}|${i}|${body}|${n.s}`, "hand-inside", f, into, (m) => ({
              severity: m > HAND_THROUGH ? "high" : "medium",
              what: `the ${SIDE[i]} hand of ${who} goes ${cm(m)} into "${name}"`,
            }));
          }
        }
      }
      const before = frames.get(f - 1);
      if (!before || before.s !== n.s || !n.ft || !before.ft) continue;
      for (const j of [0, 1]) {
        const now = n.ft[j];
        const was = before.ft[j];
        if (!now || !was || !now[3] || !was[3]) continue;
        const moved = apart(n.pv, now, was, true);
        if (moved === null || moved <= FOOT_SLIP_PX) continue;
        c.add(`foot|${key}|${j}|${n.s}`, "foot-slip", f, moved, (m, frames) =>
          frames < 2 && m <= POP_PX
            ? null
            : {
                severity: m > SLIP_HIGH_PX ? "high" : "medium",
                what: `the ${SIDE[j]} foot of ${who} slides up to ${px(m)} a frame while it bears weight (limit ${FOOT_SLIP_PX} px at 1080x1920)`,
              },
        );
      }
    }
  }

  const props = new Map();
  for (const n of notes) {
    if (n.k !== "prop") continue;
    const key = `${n.id}|${n.s}`;
    if (!props.has(key)) props.set(key, new Map());
    props.get(key).set(n.f, n);
  }
  for (const [key, frames] of props) {
    for (const [f, n] of frames) {
      const before = frames.get(f - 1);
      if (!before || handled.get(f)?.has(n.id) || handled.get(f - 1)?.has(n.id)) continue;
      // Over what holds it: along its parent's ground, less what its wheels rolled forward.
      const fw = [(n.fw[0] + before.fw[0]) / 2, (n.fw[1] + before.fw[1]) / 2];
      const along = [n.l[0] - before.l[0] - fw[0] * n.roll, 0, n.l[2] - before.l[2] - fw[1] * n.roll];
      const metres = Math.hypot(along[0], along[2]);
      if (metres < 1e-4) continue;
      const inWorld = turned(n.pq, along);
      const moved = apart(n.pv, n.w, [n.w[0] - inWorld[0], n.w[1] - inWorld[1], n.w[2] - inWorld[2]]);
      if (moved === null || moved <= PROP_SLIDE_PX) continue;
      c.add(`prop|${key}`, "prop-slide", f, moved, (m) => ({
        severity: m > SLIP_HIGH_PX ? "high" : "medium",
        what: `"${n.n}" slides over what holds it, up to ${px(m)} a frame (${cm(metres)} on the last one), with nobody moving it${n.roll ? " and its wheels rolling less than it goes" : ""}`,
      }));
    }
  }

  return c.found({ "hand-inside": 2, "held-gap": 3, "foot-slip": 1, "prop-slide": 3 });
}
