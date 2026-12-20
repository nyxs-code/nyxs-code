// Where one shot ends and the next starts, from small pictures of the video in order. A cut is a change much
// larger than the ones around it, so a moving camera and a flash aren't one. A fade is found by what is in
// between: each picture is a mix of the two at its ends, which a movement isn't.

/** The side of the pictures compared: enough to tell two shots apart, and grain and noise are gone. */
export const SIDE = 32;
export const PICTURE_BYTES = SIDE * SIDE * 3;

/** The mean change of a point, of 255, below which nobody would see another shot. */
const CUT = 10;
/** How many times larger than any change near it. */
const AGAINST_NEAR = 2.2;
const NEAR = 6;
const FADE = 16;
/** How far from a mix of its ends the middle of a fade may be, of what changed. */
const FADE_ERROR = 0.2;
/** A zoom passes through a mix of its ends too, but what it ends on still looks like what it started from. */
const FADE_LIKENESS = 0.78;
const FADE_SECONDS = [0.2, 0.27, 0.4, 0.53, 0.8];
/** Two cuts closer than this are one change seen twice. */
const SHORTEST_SECONDS = 0.25;

function difference(a, b) {
  let sum = 0;
  for (let i = 0; i < PICTURE_BYTES; i++) sum += Math.abs(a[i] - b[i]);
  return sum / PICTURE_BYTES;
}

/** How much of `to` is in `middle`, if it is a mix of `from` and `to`, and how far it is from being one. */
function mixOf(from, middle, to) {
  let along = 0;
  let whole = 0;
  for (let i = 0; i < PICTURE_BYTES; i++) {
    const d = to[i] - from[i];
    along += (middle[i] - from[i]) * d;
    whole += d * d;
  }
  const share = Math.min(1, Math.max(0, along / (whole || 1)));
  let error = 0;
  for (let i = 0; i < PICTURE_BYTES; i++) error += Math.abs(middle[i] - (from[i] + (to[i] - from[i]) * share));
  return { share, error: error / PICTURE_BYTES };
}

/** How alike two pictures are whatever their light, from -1 to 1. */
function likeness(a, b) {
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < PICTURE_BYTES; i++) {
    meanA += a[i] / PICTURE_BYTES;
    meanB += b[i] / PICTURE_BYTES;
  }
  let both = 0;
  let ofA = 0;
  let ofB = 0;
  for (let i = 0; i < PICTURE_BYTES; i++) {
    const x = a[i] - meanA;
    const y = b[i] - meanB;
    both += x * y;
    ofA += x * x;
    ofB += y * y;
  }
  return ofA && ofB ? both / Math.sqrt(ofA * ofB) : 0;
}

/**
 * Takes the pictures one by one, keeping only the last second of them. `end()` answers the numbers of the
 * pictures where a new shot starts (`cuts`), and the middle of each fade (`fades`).
 */
export function shotFinder(fps) {
  const lengths = [...new Set(FADE_SECONDS.map((s) => Math.max(4, Math.round(s * fps))))];
  const longest = lengths.at(-1);
  const room = Math.max(longest, NEAR * 2) + 1;
  const pictures = new Array(room);
  const changes = [];
  const cuts = [];
  const fades = [];
  let count = 0;
  const at = (i) => pictures[i % room];

  const lookForCut = (i) => {
    if (i < 1 || !(changes[i] > CUT)) return;
    let near = 0;
    for (let j = Math.max(1, i - NEAR); j <= Math.min(count - 1, i + NEAR); j++) if (j !== i) near = Math.max(near, changes[j]);
    if (changes[i] > near * AGAINST_NEAR) cuts.push(i);
  };
  const lookForFades = (last) => {
    for (const length of lengths) {
      const first = last - length;
      if (first < 0) continue;
      const change = difference(at(first), at(last));
      if (change < FADE) continue;
      const mixed = [0.25, 0.5, 0.75].every((where) => {
        const { share, error } = mixOf(at(first), at(first + Math.round(length * where)), at(last));
        return Math.abs(share - where) < 0.22 && error < change * FADE_ERROR;
      });
      if (mixed && likeness(at(first), at(last)) < FADE_LIKENESS) fades.push({ at: first + length / 2, length, change });
    }
  };

  return {
    push(picture) {
      changes.push(count ? difference(at(count - 1), picture) : 0);
      pictures[count % room] = picture;
      count++;
      lookForCut(count - 1 - NEAR);
      lookForFades(count - 1);
    },
    end() {
      for (let i = Math.max(1, count - NEAR); i < count; i++) lookForCut(i);
      const apart = SHORTEST_SECONDS * fps;
      const clean = cuts.filter((c, i) => i === 0 || c - cuts[i - 1] >= apart);
      // The same fade is seen from several moments and lengths: the one that changes the most is its middle.
      const kept = [];
      for (const f of [...fades].sort((a, b) => b.change - a.change)) {
        const close = (other, length) => Math.abs(other - f.at) < (length + f.length) / 2 + 1;
        if (clean.some((c) => Math.abs(c - f.at) <= f.length / 2 + 1) || kept.some((k) => close(k.at, k.length))) continue;
        kept.push(f);
      }
      return { count, cuts: clean, fades: kept.map((f) => Math.round(f.at)).sort((a, b) => a - b) };
    },
  };
}
