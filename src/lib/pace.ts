/**
 * How well the page keeps up. On a PC with two slow cores drawing a reply took all of its time: the
 * animations and the text asked for more frames than it could make, and clicks waited behind them
 * (dashboard #82, #85, #127). When the page's timers run late for a while, whatever goes on and on
 * (the frame clock, a reply's text) comes half as often, then a quarter, looking the same; once they are
 * on time again it goes back.
 */

/** 1: at its own pace. 2 and 4: that many times slower. */
export type Pace = 1 | 2 | 4;

/** How long timers are watched before deciding anything. */
const LOOK_MS = 2_000;
/** Late by this on average, the page doesn't keep up. */
const LATE_MS = 20;
/** And with less than this, it has time to spare. */
const ON_TIME_MS = 6;
/** How long it has to be on time before going faster: longer each time that turned out to be too soon. */
const HOLD_MS = 10_000;
const MAX_HOLD_MS = 160_000;

let pace: Pace = 1;
let since = -Infinity;
let sum = 0;
let count = 0;
let calmSince = 0;
let fasterAt = -Infinity;
let hold = HOLD_MS;

export const currentPace = (): Pace => pace;

/** A timer of the clock ran `late` ms after it should have. */
export function noteBeat(late: number, now: number): void {
  // The clock had stopped: what came before says nothing of now.
  if (now - since > LOOK_MS * 2) {
    since = now;
    sum = count = 0;
    calmSince = now;
  }
  sum += Math.max(0, late);
  count++;
  if (now - since < LOOK_MS) return;
  const average = sum / count;
  since = now;
  sum = count = 0;
  if (average > LATE_MS) {
    calmSince = now;
    if (now - fasterAt < LOOK_MS * 2) hold = Math.min(MAX_HOLD_MS, hold * 2);
    if (pace < 4) pace = (pace * 2) as Pace;
  } else if (average > ON_TIME_MS) calmSince = now;
  else if (pace > 1 && now - calmSince >= hold) {
    pace = (pace / 2) as Pace;
    fasterAt = calmSince = now;
  } else if (pace === 1 && now - calmSince >= MAX_HOLD_MS) hold = HOLD_MS;
}

/** For tests: as a page just loaded. */
export function resetPace(): void {
  pace = 1;
  since = fasterAt = -Infinity;
  sum = count = calmSince = 0;
  hold = HOLD_MS;
}
