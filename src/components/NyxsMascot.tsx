import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { MascotMood } from "@/lib/mascotMood";
import { onFrame } from "@/lib/frameClock";
import { AvellanaMascot } from "@/components/AvellanaMascot";
import { useAppearance, useReducedMotion } from "@/lib/appearance";
import { BANDI_FPS, BANDI_FRAMES, BANDI_VIEW, bandiFrame, bandiFrameIndex } from "@/lib/mascot/bandiFrames";
import { isWindowAwake, onWindowAwake } from "@/lib/windowInFront";

/** Moods that play once and then settle into another, instead of looping. */
const THEN: Partial<Record<MascotMood, MascotMood>> = { wave: "rest", intro: "rest" };

/** With Reduce motion on, the one frame that says the most about each mood. */
const STILL_FRAME: Partial<Record<MascotMood, number>> = {
  intro: 42, wave: 12, think: 20, search: 30, code: 20, celebrate: 24, surprised: 16, sad: 18, shy: 12, sleep: 30,
  commit: 24, review: 16, browser: 30, plan: 36, orchestrate: 24, voice: 10, compact: 26, video: 20,
};

/**
 * The Nyxs mascot, Bandi the pixel raccoon, showing `mood` at 12 frames a second. `size` is its
 * width in pixels; a multiple of 52 (the grid's width in cells) keeps every cell the same size.
 * A new mood starts from its first frame, stepped like the rest of the animation, without a fade.
 */
export function NyxsMascot({ mood, size = 156 }: { mood: MascotMood; size?: number }) {
  const still = useReducedMotion();
  const [tick, setTick] = useState(0);
  // A play-once mood that finished: until `mood` changes, show what it settles into.
  const [settled, setSettled] = useState<MascotMood | null>(null);
  const [lastMood, setLastMood] = useState(mood);
  if (lastMood !== mood) {
    setLastMood(mood);
    setTick(0);
    setSettled(null);
  }
  const then = THEN[mood];
  if (!settled && then && tick >= BANDI_FRAMES) {
    setSettled(then);
    setTick(0);
  }
  const shown = settled ?? mood;

  useEffect(() => {
    if (still) return;
    // Behind another window, or with nobody using Nyxs, nobody sees the frames, and it picks up
    // where it was when it's back: nothing runs meanwhile.
    // Its frames change on the animations' beat (frameClock.ts), drawn at once: a timer of its own
    // changed the page between the beats, and each of those changes made Chromium open again the
    // sequences that pile up in its compositor over a long session (2026-12-20).
    const step = 1000 / BANDI_FPS;
    let offClock: (() => void) | undefined;
    const turn = () => {
      offClock?.();
      offClock = undefined;
      if (!isWindowAwake()) return;
      let next = performance.now() + step;
      offClock = onFrame(30, (now) => {
        if (now < next) return;
        // Late by more than a frame (a busy moment): go on from here instead of catching up.
        next = now - next > step ? now + step : next + step;
        flushSync(() => setTick((t) => t + 1));
      });
    };
    const off = onWindowAwake(turn);
    turn();
    return () => {
      off();
      offClock?.();
    };
  }, [still]);

  const rects = bandiFrame(shown, still ? (STILL_FRAME[shown] ?? 0) : bandiFrameIndex(shown, tick));
  const { x, y, w, h } = BANDI_VIEW;
  return (
    <svg
      role="img"
      aria-label="Nyxs"
      width={size}
      height={(size * h) / w}
      viewBox={`${x} ${y} ${w} ${h}`}
      shapeRendering="crispEdges"
      style={{ display: "block" }}
    >
      {rects.map(([rx, ry, rw, rh, fill, alpha], i) => (
        <rect key={i} x={rx} y={ry} width={rw} height={rh} fill={fill} fillOpacity={alpha < 1 ? alpha : undefined} />
      ))}
    </svg>
  );
}

export default NyxsMascot;

/** The mascot chosen in Settings › Appearance, standing on the top edge of its `relative` parent
 *  (the composer, or the card that asks over it). Both drawings have 2px under the ground line, so
 *  it overlaps the edge by that much and its feet touch the border. */
export function MascotPerch({ mood }: { mood: MascotMood }) {
  const { mascot } = useAppearance();
  return (
    <div aria-hidden className="pointer-events-none absolute bottom-full right-3 md:right-1 -mb-[2px] z-0">
      {mascot === "avellana" ? <AvellanaMascot mood={mood} width={112} /> : <NyxsMascot mood={mood} size={104} />}
    </div>
  );
}
