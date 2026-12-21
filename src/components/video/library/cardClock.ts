import { useEffect, useRef } from "react";

const FPS = 30;

/** Draws a card's picture: once at rest (`tick` null), and frame by frame while it plays. A card nobody points at
 *  has no clock running. */
export function useCardClock(playing: boolean, draw: (tick: number | null) => void): void {
  const latest = useRef(draw);
  useEffect(() => {
    latest.current = draw;
  });
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const start = performance.now();
    const step = (now: number) => {
      latest.current(Math.floor(((now - start) / 1000) * FPS));
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      latest.current(null);
    };
  }, [playing]);
}
