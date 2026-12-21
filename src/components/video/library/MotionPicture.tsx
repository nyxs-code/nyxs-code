import { useEffect, useRef } from "react";
import { motionOpacity, motionTransform, type MotionPreset } from "@/lib/video/motionPresets";
import { resolveAnimatable, resolveTransform } from "@/lib/video/timelineSchema";

/** The card's picture is a 16:9 "composition" this size; moves are drawn as a share of it. */
const CARD = { width: 160, height: 90, fps: 30 };
const FPS = 30;
/** Frames of the card's loop. A steady move goes there and back; a shake, a beat, an entrance or an exit plays from the start again. */
const LOOP = { frames: 72, punch: 48, punchAt: 19 };
const THERE_AND_BACK: readonly MotionPreset[] = ["push-in", "pull-out", "zoom-point", "zoom-rotate", "pan-right", "pan-left", "tilt-up", "tilt-down", "pan-diagonal", "ken-burns", "dutch-tilt"];

/** The card's look at `tick` frames since the hover began, from the preset's own keyframes. */
function cardLook(preset: MotionPreset, tick: number): { transform: string; opacity: string } {
  const punch = preset === "punch-zoom";
  const frames = punch ? LOOP.punch : LOOP.frames;
  const base = resolveTransform(undefined, 0, CARD);
  const tr = motionTransform(preset, base, frames, CARD, punch ? { at: LOOP.punchAt } : {});
  const op = motionOpacity(preset, 1, frames, FPS);
  let f = tick % (THERE_AND_BACK.includes(preset) ? 2 * (frames - 1) : frames);
  if (f >= frames) f = 2 * (frames - 1) - f;
  const now = resolveTransform(tr, f, CARD);
  const dx = ((now.x - CARD.width / 2) / CARD.width) * 100;
  const dy = ((now.y - CARD.height / 2) / CARD.height) * 100;
  return {
    transform: `translate(${dx.toFixed(3)}%, ${dy.toFixed(3)}%) rotate(${now.rotation.toFixed(3)}deg) scale(${now.scale.toFixed(4)})`,
    opacity: op ? String(resolveAnimatable(op, f)) : "",
  };
}

/** A camera move over a drawn shot, played while `playing`. */
export function MotionPicture({ preset, playing }: { preset: MotionPreset; playing: boolean }) {
  const scene = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scene.current;
    if (!el) return;
    const show = (tick: number) => {
      const look = cardLook(preset, tick);
      el.style.transform = look.transform;
      el.style.opacity = look.opacity;
    };
    if (!playing) {
      show(0);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const step = (now: number) => {
      show(Math.floor(((now - start) / 1000) * FPS));
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, preset]);

  return (
    <div className="relative aspect-video overflow-hidden bg-[#1a1a1a]">
      <div ref={scene} className="absolute inset-0 bg-[linear-gradient(180deg,#3b5878_0%,#d98b5f_58%,#2c2a28_58%,#1e1d1c_100%)]">
        <span className="absolute left-[58%] top-[34%] aspect-square w-[14%] rounded-full bg-[#f3c78a]" />
        <span className="absolute bottom-[42%] left-[12%] h-[20%] w-[22%] bg-[#2a2c33] [clip-path:polygon(0_100%,50%_0,100%_100%)]" />
      </div>
    </div>
  );
}
