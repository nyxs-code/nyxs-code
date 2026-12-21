import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";
import type { Translations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Easing } from "@/lib/video/timelineSchema";
import { INPUT } from "./fields";
import { CURVE_ORDER, curvePath, curveX, curveY, FIRST_BEZIER, HIGH, LOW, moveHandle, type Bezier } from "./keyCurve";

type T = Translations["videoPanel"];

const CARD = { width: 86, wide: 181, height: 46 };
const GRAPH = { width: 276, height: 126, pad: 22 };
const MENU_WIDTH = 292;
const ACCENT = "var(--accent)";

/** The plain ones never change: their paths are worked out once. */
const PATHS = new Map(CURVE_ORDER.map((e) => [e as Easing, curvePath(e, CARD.width, CARD.height, 9)]));

function CurveDrawing({ d, width, color }: { d: string; width: number; color: string }) {
  const [low, high] = [curveY(0, CARD.height), curveY(1, CARD.height)];
  return (
    <svg aria-hidden width={width} height={CARD.height} viewBox={`0 0 ${width} ${CARD.height}`} className="mx-auto block">
      <path d={`M4 ${low}H${width - 4}M4 ${high}H${width - 4}`} stroke="var(--bg-300)" opacity={0.6} />
      <path d={d} fill="none" stroke={color} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={9} cy={low} r={2} fill={color} />
      <circle cx={width - 9} cy={high} r={2} fill={color} />
    </svg>
  );
}

function CurveCard({ name, on, wide, onPick, children }: { name: string; on: boolean; wide?: boolean; onPick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick} className={cn("group min-w-0 text-[11px] outline-none", wide && "col-span-2", on ? "text-text-100" : "text-text-300 hover:text-text-100")}>
      <span className={cn("mb-[5px] block h-[46px] overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-0))] group-focus-visible:ring-2 group-focus-visible:ring-accent", on && "outline-2 outline-offset-1 outline-accent")}>{children}</span>
      <span className="block truncate">{name}</span>
    </button>
  );
}

/** A curve of one's own: two handles to drag, or to move with the arrows (Shift ×10). */
function OwnCurve({ bezier, onChange, t }: { bezier: Bezier; onChange: (b: Bezier) => void; t: T }) {
  const box = useRef<SVGSVGElement>(null);
  const { width, height, pad } = GRAPH;
  const x = (v: number) => curveX(v, width, pad);
  // A handle the agent left further out is held at the edge, where it can be reached.
  const y = (v: number) => curveY(Math.min(HIGH, Math.max(LOW, v)), height);
  const ends = [
    { name: t.curveHandleStart, at: 0 },
    { name: t.curveHandleEnd, at: 1 },
  ] as const;

  const drag = (handle: 0 | 1) => (e: React.PointerEvent<SVGCircleElement>) => {
    if (e.button !== 0 || !box.current) return;
    e.preventDefault();
    const el = e.currentTarget;
    const rect = box.current.getBoundingClientRect();
    el.focus();
    el.setPointerCapture(e.pointerId);
    let last = bezier;
    const move = (ev: PointerEvent) => {
      last = moveHandle(last, handle, (ev.clientX - rect.left - pad) / (width - 2 * pad), HIGH - ((ev.clientY - rect.top) / height) * (HIGH - LOW));
      onChange(last);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const press = (handle: 0 | 1) => (e: React.KeyboardEvent) => {
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!way) return;
    e.preventDefault();
    const by = e.shiftKey ? 0.1 : 0.01;
    onChange(moveHandle(bezier, handle, bezier[handle * 2] + way[0] * by, bezier[handle * 2 + 1] + way[1] * by));
  };

  return (
    <svg ref={box} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block touch-none rounded-[6px] bg-[var(--studio-well,var(--bg-0))]">
      <path d={`M10 ${y(0)}H${width - 10}M10 ${y(1)}H${width - 10}`} stroke="var(--bg-300)" />
      <path d={`M${x(0)} ${y(0)}L${x(bezier[0])} ${y(bezier[1])}M${x(1)} ${y(1)}L${x(bezier[2])} ${y(bezier[3])}`} stroke="var(--text-300)" strokeWidth={1.25} />
      <path d={curvePath({ bezier }, width, height, pad)} fill="none" stroke={ACCENT} strokeWidth={2} strokeLinejoin="round" />
      {ends.map(({ at }) => (
        <circle key={at} cx={x(at)} cy={y(at)} r={3} fill={ACCENT} />
      ))}
      {ends.map(({ name, at: handle }) => (
        <circle
          key={name}
          cx={x(bezier[handle * 2])}
          cy={y(bezier[handle * 2 + 1])}
          r={5}
          tabIndex={0}
          role="slider"
          aria-label={name}
          aria-valuemin={0}
          aria-valuemax={1}
          aria-valuenow={bezier[handle * 2]}
          aria-valuetext={`${bezier[handle * 2]}, ${bezier[handle * 2 + 1]}`}
          fill="var(--bg-0)"
          stroke={ACCENT}
          strokeWidth={2}
          className="cursor-grab outline-none focus-visible:[stroke-width:4] active:cursor-grabbing"
          onPointerDown={drag(handle)}
          onKeyDown={press(handle)}
        />
      ))}
    </svg>
  );
}

/** Every curve there is, and one to draw. It opens beside the inspector, over the player. */
function CurveMenu({ easing, onChange, from, to, button, onClose, t }: { easing: Easing; onChange: (e: Easing) => void; /** The moments it goes between. */ from: string; to: string; button: RefObject<HTMLButtonElement | null>; onClose: () => void; t: T }) {
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const own = typeof easing === "object" ? easing.bezier : null;
  // Going to another curve and back finds the one that was drawn.
  const [drawn, setDrawn] = useState<Bezier>(own ?? FIRST_BEZIER);
  const mine = own ?? drawn;
  const drawing = own !== null;

  useLayoutEffect(() => {
    const lay = () => {
      const b = button.current?.getBoundingClientRect();
      const m = menu.current;
      if (!b || !m) return;
      const column = button.current?.closest("section")?.getBoundingClientRect().left ?? b.left;
      setPlace({ left: Math.max(8, column - MENU_WIDTH - 12), top: Math.max(8, Math.min(b.top - m.offsetHeight / 2, window.innerHeight - m.offsetHeight - 8)) });
    };
    lay();
    window.addEventListener("resize", lay);
    return () => window.removeEventListener("resize", lay);
  }, [button, drawing]);

  // Once it's in its place: hidden, it can't take the focus.
  const placed = place !== null;
  useEffect(() => {
    if (placed) menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [placed]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const at = e.target as Node;
      if (!menu.current?.contains(at) && !button.current?.contains(at)) onClose();
    };
    // Before the timeline, which would clear the selection with it.
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
      button.current?.focus();
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [onClose, button]);

  return createPortal(
    <div
      ref={menu}
      data-mod-menu
      role="dialog"
      aria-label={t.curveTitle}
      style={{ width: MENU_WIDTH, left: place?.left ?? 0, top: place?.top ?? 0, visibility: place ? undefined : "hidden" }}
      // The editor's own keys (Space, the arrows) aren't for it; undoing is.
      onKeyDown={(e) => !(e.ctrlKey || e.metaKey) && e.stopPropagation()}
      className="video-studio fixed z-50 rounded-[8px] border border-bg-300 bg-bg-100 px-[7px] pb-[7px] pt-[9px] shadow-2xl"
    >
      <p className="px-0.5 pb-[9px] text-[12px] font-medium text-text-200">{t.curveTitle}</p>
      <div role="radiogroup" aria-label={t.curve} className="grid grid-cols-3 gap-x-[9px] gap-y-2">
        {CURVE_ORDER.map((e) => (
          <CurveCard key={e} name={t.curves[e as keyof T["curves"]]} on={easing === e} onPick={() => onChange(e)}>
            <CurveDrawing d={PATHS.get(e)!} width={CARD.width} color={easing === e ? ACCENT : "var(--text-200)"} />
          </CurveCard>
        ))}
        <CurveCard name={t.curveOwn} on={!!own} wide onPick={() => onChange({ bezier: mine })}>
          <CurveDrawing d={curvePath({ bezier: mine }, CARD.wide, CARD.height, 9)} width={CARD.wide} color={own ? ACCENT : "var(--text-200)"} />
        </CurveCard>
      </div>
      {own && (
        <div className="mt-[9px]">
          <OwnCurve
            bezier={own}
            t={t}
            onChange={(bezier) => {
              setDrawn(bezier);
              onChange({ bezier });
            }}
          />
          <div className="mt-[3px] flex justify-between px-0.5 font-mono text-[10px] leading-[14px] tabular-nums text-text-400">
            <span>{from}</span>
            <span>{to}</span>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}

/** The curve a clip follows from one keyframe to the next, and the menu to change it. */
export function CurveButton({ easing, onChange, from, to, t }: { easing: Easing; onChange: (e: Easing) => void; from: string; to: string; t: T }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const name = typeof easing === "object" ? t.curveOwn : t.curves[easing as keyof T["curves"]];
  return (
    <>
      <button ref={button} type="button" aria-label={`${t.curve}: ${name}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)} className={cn(INPUT, "flex items-center gap-1.5 pl-1 pr-1.5 text-left", open && "border-accent/70 hover:border-accent/70")}>
        <svg aria-hidden width={30} height={20} viewBox="0 0 30 20" className="shrink-0">
          <path d={curvePath(easing, 30, 20, 4)} fill="none" stroke={ACCENT} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
        </svg>
        <span className="min-w-0 flex-1 truncate">{name}</span>
        <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-text-400" />
      </button>
      {open && <CurveMenu easing={easing} onChange={onChange} from={from} to={to} button={button} onClose={() => setOpen(false)} t={t} />}
    </>
  );
}
