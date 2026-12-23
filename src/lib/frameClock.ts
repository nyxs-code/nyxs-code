/**
 * One clock for every animation that goes on and on (spinners, the working orb, a theme's shader, the
 * mascots). Whatever moves, however small, makes the window be put together again, and the screen's own
 * pace is far more than these need: on a 240 Hz screen one spinner kept three quarters of a CPU core busy
 * in the GPU process, and asking for every frame only to skip most of them still cost three times what
 * waking up for the ones drawn does (2026-12-12, RTX 5070). Here they all draw in the same few frames.
 *
 * It beats on a timer alone, never through `requestAnimationFrame`. Each frame asked for after a pause
 * opens a measuring sequence in Chromium's compositor, and one was opened on every beat (about 60 a
 * second while a turn ran). Once the window had been hidden and shown again (minimized, the tray), some
 * were never closed: the list grew for hours, the compositor walked it on every frame, and after a long
 * session it took a whole core and the chat stopped answering the wheel until a reload (2026-12-20,
 * 224,000 of them). A change made from a timer is drawn in the next frame all the same, and opens none.
 *
 * On a PC that can't keep up it beats less often (pace.ts).
 *
 * It's for what never ends. A short transition the user is watching keeps the screen's full pace.
 */

import { currentPace, noteBeat } from "@/lib/pace";

export type ClockRate = 30 | 60;

interface Subscriber {
  fps: ClockRate;
  run: (now: number) => void;
}

const subscribers = new Set<Subscriber>();

let timer: ReturnType<typeof setTimeout> | undefined;
let due = 0;
/** Counts the beats while something runs at 60: the ones at 30 draw on the even ones, all together. */
let beat = 0;

const rate = (): ClockRate => {
  for (const s of subscribers) if (s.fps === 60) return 60;
  return 30;
};

const hidden = () => typeof document !== "undefined" && document.hidden;

function schedule(now: number) {
  const step = (1000 / rate()) * currentPace();
  // Late by more than a beat (a busy moment): go on from here instead of catching up.
  due = now - due > step ? now + step : due + step;
  timer = setTimeout(tick, Math.max(0, due - now));
}

function tick() {
  timer = undefined;
  // Nobody sees a hidden window: the clock stands still until it shows again.
  if (!subscribers.size || hidden()) return;
  const now = performance.now();
  noteBeat(now - due, now);
  // At 30 every beat is theirs. Skipping by the beat's parity alone froze them all for good when the
  // last one at 60 left on an odd beat: a new composer's dictation dots draw one frame at 60 and stop,
  // so opening a new session stopped every spinner and shimmer in the sidebar.
  const half = rate() === 60 && ++beat % 2 === 1;
  schedule(now);
  for (const s of [...subscribers]) {
    if (!subscribers.has(s) || (s.fps === 30 && half)) continue;
    try {
      s.run(now);
    } catch (e) {
      // One that fails would fail at every frame: it goes, and the others keep moving.
      subscribers.delete(s);
      console.error("[frame clock] an animation stopped:", e);
    }
  }
}

function start() {
  if (timer !== undefined || !subscribers.size || hidden()) return;
  due = performance.now();
  timer = setTimeout(tick, 0);
}

function stop() {
  clearTimeout(timer);
  timer = undefined;
}

const onVisibility = () => (hidden() ? stop() : start());

/** Calls `run` about `fps` times a second, in the same frames as the others, until the answer is called. */
export function onFrame(fps: ClockRate, run: (now: number) => void): () => void {
  const s: Subscriber = { fps, run };
  if (!subscribers.size && typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
  subscribers.add(s);
  start();
  return () => {
    if (!subscribers.delete(s) || subscribers.size) return;
    stop();
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
  };
}
