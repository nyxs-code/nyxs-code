import { useEffect, useRef } from "react";
import type { MascotMood } from "@/lib/mascotMood";
import { useReducedMotion } from "@/lib/appearance";
import { AVELLANA_CELL, AVELLANA_CLIPS, AVELLANA_FPS, avellanaFrame, avellanaSheet } from "@/lib/mascot/avellana";
import { isWindowAwake, onWindowAwake } from "@/lib/windowInFront";

/** How many frames a gesture takes to dissolve into the next one. */
const DISSOLVE = 5;

/** Moods that play once and then settle into resting, instead of looping. */
const ONCE: ReadonlySet<MascotMood> = new Set(["wave", "intro"]);

interface Playing { mood: MascotMood; sheet: ImageBitmap; tick: number }

/**
 * Avellana showing `mood`. It draws on a canvas from a timer, without rendering React on each
 * frame. The gesture on screen goes on until the next one's sheet is decoded, so a change never
 * leaves a blank, and then dissolves into it.
 */
export function AvellanaMascot({ mood, width }: { mood: MascotMood; width: number }) {
  const still = useReducedMotion();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const now = useRef<Playing | null>(null);
  const before = useRef<Playing | null>(null);
  const wanted = useRef(mood);
  const { w, h, columns } = AVELLANA_CELL;

  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    let gone = false;

    const draw = () => {
      const cell = ({ mood: m, sheet, tick }: Playing, alpha: number) => {
        const frame = still ? AVELLANA_CLIPS[m].still : avellanaFrame(m, tick);
        ctx.globalAlpha = alpha;
        ctx.drawImage(sheet, (frame % columns) * w, Math.floor(frame / columns) * h, w, h, 0, 0, w, h);
      };
      const on = now.current;
      if (!on) return;
      ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, w, h);
      const u = before.current && !still ? Math.min(1, (on.tick + 1) / DISSOLVE) : 1;
      if (u >= 1) before.current = null;
      if (before.current) {
        cell(before.current, 1 - u);
        // Added up, the two stay as solid as one where they overlap.
        ctx.globalCompositeOperation = "lighter";
      }
      cell(on, u);
    };

    const show = (next: MascotMood) => {
      wanted.current = next;
      avellanaSheet(next).then((sheet) => {
        if (gone || wanted.current !== next || now.current?.mood === next) return;
        before.current = now.current;
        now.current = { mood: next, sheet, tick: 0 };
        draw();
      }, () => {});
    };

    const step = () => {
      const on = now.current;
      if (!on) return;
      on.tick++;
      if (before.current) before.current.tick++;
      // The resting sheet is asked for while the gesture ends.
      if (ONCE.has(on.mood) && on.tick >= AVELLANA_CLIPS[on.mood].frames - 1) {
        on.tick = AVELLANA_CLIPS[on.mood].frames - 1;
        if (wanted.current === on.mood) show("rest");
      }
      draw();
    };

    // Coming back from a gesture that already settled, the mood is still the one that played.
    if (now.current?.mood !== mood) show(mood);
    else draw();

    if (still) return () => { gone = true; };
    // Behind another window, or with nobody using Nyxs, nobody sees the frames, and it picks up
    // where it was when it's back: no timer at all meanwhile.
    let id: ReturnType<typeof setInterval> | undefined;
    const turn = () => {
      clearInterval(id);
      id = isWindowAwake() ? setInterval(step, 1000 / AVELLANA_FPS) : undefined;
    };
    const off = onWindowAwake(turn);
    turn();
    return () => {
      gone = true;
      off();
      clearInterval(id);
    };
  }, [mood, still, w, h, columns]);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label="Nyxs"
      data-mascot={mood}
      width={w}
      height={h}
      style={{ display: "block", width, height: (width * h) / w }}
    />
  );
}
