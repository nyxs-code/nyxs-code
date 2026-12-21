import { useEffect, useRef } from "react";
import { applyEasing } from "@/lib/video/timelineSchema";
import { transitionLook, type Look } from "@/lib/video/transitionLook";
import type { TransitionPreset } from "@/lib/video/transitionPresets";

const FPS = 30;
/** The card's loop, in frames: the first shot, the transition at its default length, the second shot. */
const LOOP = { hold: 15, length: 15, total: 60 };

function setLook(el: HTMLElement, look: Look) {
  el.style.opacity = look.opacity === undefined ? "" : String(look.opacity);
  el.style.transform = look.transform ?? "";
  el.style.transformOrigin = look.transformOrigin ?? "";
  el.style.filter = look.filter ?? "";
  el.style.clipPath = look.clipPath ?? "";
  el.style.maskImage = look.maskImage ?? "";
  el.style.setProperty("-webkit-mask-image", look.maskImage ?? "");
  el.style.maskComposite = look.maskComposite ?? "";
  el.style.setProperty("-webkit-mask-composite", look.maskComposite ? "source-in" : "");
}

/** A transition between two drawn shots, over and over while `playing`. At rest, the first shot; or with
 *  `halfway`, the middle of the change, which tells one card from another. */
export function TransitionPicture({ preset, playing, halfway = false }: { preset: TransitionPreset; playing: boolean; halfway?: boolean }) {
  const view = useRef<HTMLDivElement>(null);
  const out = useRef<HTMLDivElement>(null);
  const into = useRef<HTMLDivElement>(null);
  const over = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const direction = "direction" in preset ? preset.direction : undefined;
    const draw = (tick: number) => {
      if (!view.current || !out.current || !into.current || !over.current) return;
      const f = tick % LOOP.total;
      const at = Math.max(0, Math.min(LOOP.length, f - LOOP.hold));
      const linear = at / LOOP.length;
      const p = applyEasing("ease-in-out", linear);
      const width = view.current.clientWidth || 99;
      setLook(out.current, transitionLook(preset.kind, "exiting", p, at, width, { t: linear, direction }));
      const look = transitionLook(preset.kind, "entering", p, at, width, { t: linear, direction });
      setLook(into.current, look);
      over.current.style.opacity = String(look.overlay?.opacity ?? 0);
      over.current.style.background = look.overlay?.background ?? "";
      over.current.style.mixBlendMode = look.overlay?.blend ?? "";
    };
    if (!playing) {
      draw(halfway ? LOOP.hold + Math.floor(LOOP.length / 2) : 0);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const step = (now: number) => {
      draw(Math.floor(((now - start) / 1000) * FPS));
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, preset, halfway]);

  return (
    <div ref={view} className="relative aspect-video overflow-hidden bg-[#1a1a1a] [perspective:300px]">
      <div ref={out} className="absolute inset-0 bg-[linear-gradient(180deg,#3b5878_0%,#d98b5f_58%,#2c2a28_58%,#1e1d1c_100%)] [backface-visibility:hidden]">
        <span className="absolute left-[58%] top-[34%] aspect-square w-[14%] rounded-full bg-[#f3c78a]" />
        <span className="absolute bottom-[42%] left-[12%] h-[20%] w-[22%] bg-[#2a2c33] [clip-path:polygon(0_100%,50%_0,100%_100%)]" />
      </div>
      <div ref={into} className="absolute inset-0 bg-[linear-gradient(180deg,#0f1b33_0%,#24406a_70%,#121722_70%,#0b0e14_100%)] [backface-visibility:hidden]">
        <span className="absolute left-[20%] top-[18%] aspect-square w-[10%] rounded-full bg-[#e8edf5]" />
        <span className="absolute bottom-[30%] left-[46%] h-[26%] w-[44%] bg-[#0b0e14] [clip-path:polygon(0_100%,0_40%,15%_40%,15%_10%,30%_10%,30%_55%,48%_55%,48%_0,62%_0,62%_35%,80%_35%,80%_20%,100%_20%,100%_100%)]" />
      </div>
      <div ref={over} className="pointer-events-none absolute inset-0 opacity-0" />
    </div>
  );
}
