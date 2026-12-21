import { useMemo, useRef, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { motionAt, prepareMotion, stillFrame } from "@/lib/video/motionLook";
import type { Clip, ClipMotion } from "@/lib/video/timelineSchema";
import { useCardClock } from "./cardClock";
import { kindOfCard, type MoveCard, type MoveSide } from "./moveCards";

/** The shot's size on each card: the inspector's, the library's and the one of the Library page. */
const SHOT = { pick: [26, 18], card: [36, 22], page: [58, 36] } as const;

/** What a card shows at rest: the shot, where it comes from or goes to, and the outline of other sizes. */
interface Layer {
  t?: string;
  o?: number;
  /** Only its outline. */
  ring?: "solid" | "dashed";
  css?: CSSProperties;
}
const at = (t: string, o = 1): Layer => ({ t, o });
const ring = (scale: number, o: number, line: Layer["ring"] = "solid"): Layer => ({ t: `scale(${scale})`, o, ring: line });
const FADE = "linear-gradient(90deg,#0002,#000 85%)";
const FADE_OUT = "linear-gradient(270deg,#0002,#000 85%)";

const REST: Record<MoveCard, Layer[]> = {
  fade: [{ css: { WebkitMaskImage: FADE, maskImage: FADE } }],
  slide: [at("translateX(48%)", 0.2), at("translateX(18%)", 0.42), at("translateX(-14%)")],
  grow: [at("scale(1.12)"), ring(0.72, 0.85), ring(0.4, 0.6)],
  shrink: [at("scale(.62)"), ring(0.95, 0.6), ring(1.3, 0.35)],
  spin: [at("rotate(-50deg)", 0.2), at("rotate(-24deg)", 0.42), {}],
  drop: [at("translateY(-52%)", 0.2), at("translateY(-22%)", 0.42), at("translateY(20%)")],
  pop: [at("translateY(34%) scale(.35)", 0.5), at("translateY(6%) scale(.9)"), ring(1.22, 0.5, "dashed")],
  blur: [{ css: { filter: "blur(3px)" } }, { css: { clipPath: "inset(0 0 0 52%)" } }],
  flicker: [{ o: 0.22 }, { css: { clipPath: "polygon(0 0,24% 0,24% 100%,50% 100%,50% 0,74% 0,74% 100%,0 100%)" } }],
  float: [at("translateY(-34%)", 0.28), at("translateY(34%)", 0.28), {}],
  pulse: [at("scale(.82)"), ring(1.08, 0.75), ring(1.36, 0.35)],
  breathe: [at("scale(.94)"), ring(1.2, 0.5, "dashed")],
  sway: [at("rotate(-16deg)", 0.3), at("rotate(16deg)", 0.3), {}],
  shake: [at("translate(-9%,9%) rotate(-4deg)", 0.35), at("translate(9%,-10%) rotate(4deg)", 0.35), {}],
  blink: [{ o: 0.22 }, { css: { clipPath: "inset(0 50% 0 0)" } }],
  jelly: [at("scale(1.24,.74)", 0.35), at("scale(.8,1.28)", 0.35), {}],
  orbit: [at("translate(0,-40%) scale(.8)", 0.28), at("translate(32%,0) scale(.8)", 0.28), at("translate(0,40%) scale(.8)", 0.28), at("translate(-32%,0) scale(.8)")],
};

/** Leaving, what goes somewhere is drawn the other way round. */
const REST_OUT: Partial<Record<MoveCard, Layer[]>> = {
  fade: [{ css: { WebkitMaskImage: FADE_OUT, maskImage: FADE_OUT } }],
  slide: [at("translateX(-48%)", 0.2), at("translateX(-18%)", 0.42), at("translateX(14%)")],
  grow: [at("scale(.74)"), ring(1.05, 0.6), ring(1.4, 0.35)],
  drop: [at("translateY(52%)", 0.2), at("translateY(22%)", 0.42), at("translateY(-20%)")],
};

const COMP = { width: 160, height: 90, fps: 30 };
/** Frames of a card's turn: what moves, and the shot still before or after it. */
const MOVE = 22;
const STILL = 24;

function motionOf(side: MoveSide, card: MoveCard): ClipMotion {
  const kind = kindOfCard(card);
  if (side === "loop") return { loop: { kind, strength: 1 } } as ClipMotion;
  return { [side]: { kind, strength: 0.6, durationInFrames: MOVE } } as ClipMotion;
}

const Shot = ({ className, style }: { className?: string; style?: CSSProperties }) => (
  <span className={cn("absolute inset-0 overflow-hidden rounded-[2px] bg-[linear-gradient(180deg,#5377a3_0%,#ea9a68_58%,#4a403a_58%,#332f2c_100%)]", className)} style={style}>
    <b className="absolute left-[58%] top-[22%] aspect-square w-[18%] rounded-full bg-[#f8d79f]" />
    <b className="absolute bottom-[42%] left-[12%] h-[28%] w-[30%] bg-[#2a2c33] [clip-path:polygon(0_100%,50%_0,100%_100%)]" />
  </span>
);

/** How a movement goes, drawn with a little shot: its trace at rest, and the movement itself while `playing`. It
 *  fills its box, which gives the size. */
export function MovePicture({ side, card, playing, size = "card" }: { side: MoveSide; card: MoveCard; playing: boolean; size?: keyof typeof SHOT }) {
  const moving = useRef<HTMLSpanElement>(null);
  const [w, h] = SHOT[size];
  const frames = side === "loop" ? 100_000 : MOVE + STILL;
  // Only a card somebody points at works anything out.
  const run = useMemo(
    () => (playing ? { motion: prepareMotion({ id: "card", type: "shape", from: 0, durationInFrames: frames, motion: motionOf(side, card) } as Clip, COMP)!, now: stillFrame() } : null),
    [playing, side, card, frames],
  );
  useCardClock(playing, (tick) => {
    const el = moving.current;
    if (!el || !run || tick === null) return;
    const m = motionAt(run.motion, tick % frames, null, run.now);
    const k = w / SHOT.card[0];
    el.style.transform = `translate(${m.x * k}px, ${m.y * k}px) rotate(${m.rotation}deg) scale(${m.scaleX}, ${m.scaleY})`;
    el.style.opacity = String(m.opacity);
    el.style.filter = m.blur > 0.05 ? `blur(${m.blur}px)` : "";
  });
  const layers = (side === "out" && REST_OUT[card]) || REST[card];
  return (
    <span aria-hidden className="absolute inset-0 overflow-hidden bg-[#1a1a1a]">
      <span className="absolute left-1/2 top-1/2" style={{ width: w, height: h, marginLeft: -w / 2, marginTop: -h / 2 }}>
        {playing ? (
          <span ref={moving} className="absolute inset-0">
            <Shot />
          </span>
        ) : (
          layers.map((l, i) => {
            const style = { transform: l.t, opacity: l.o, ...l.css };
            return l.ring ? <span key={i} className={cn("absolute inset-0 rounded-[2px] border border-white", l.ring === "dashed" && "border-dashed")} style={style} /> : <Shot key={i} style={style} />;
          })
        )}
      </span>
    </span>
  );
}
