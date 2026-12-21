import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { NewBadge } from "./NewBadge";
import { actionsAreNew, QUICK_ACTIONS, type QuickAction } from "./quickTools";
import { SectionHead } from "./SectionHead";

const STRIP_W = 184;
const STRIP_H = 26;

/** A voice's wave as one path, always the same; `gaps` are its silent stretches, in px. */
function wavePath(seed: number, gaps: [number, number][] = []): string {
  let d = "";
  for (let x = 0; x < STRIP_W; x += 3) {
    const noise = Math.abs(Math.sin((x + seed) * 12.9898) * 43758.5453) % 1;
    const loud = gaps.some(([a, b]) => x >= a && x < b) ? 0.04 : 0.25 + 0.75 * noise * (0.55 + 0.45 * Math.sin(x / 17 + seed));
    const dy = Math.max(0.75, loud * (STRIP_H / 2 - 2));
    d += `M${x + 1.5} ${(STRIP_H / 2 - dy).toFixed(1)}V${(STRIP_H / 2 + dy).toFixed(1)}`;
  }
  return d;
}
const VOICE = wavePath(4);
const PAUSES = wavePath(9, [[42, 64], [118, 138]]);
const BEATS = Array.from({ length: 12 }, (_, i) => ({ x: 10 + i * 15, strong: i % 4 === 0 }));

function Strip({ children }: { children: ReactNode }) {
  return (
    <span className="absolute inset-x-2 bottom-[7px] h-[26px] overflow-hidden rounded-[4px] bg-[rgba(16,40,36,.72)]">
      <svg viewBox={`0 0 ${STRIP_W} ${STRIP_H}`} className="block h-full w-full">
        {children}
      </svg>
    </span>
  );
}

const TAG = "absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-[4px] bg-black/60 px-1.5 text-[10.5px] font-semibold leading-[18px] tabular-nums text-white";

/** What the action does, drawn over its picture. */
function Over({ kind }: { kind: NonNullable<QuickAction["over"]> }) {
  const t = useTranslations().videoApp;
  switch (kind) {
    case "crop":
      return <span className="absolute inset-y-1.5 left-1/2 aspect-[9/16] -translate-x-1/2 rounded-[3px] border-[1.5px] border-white shadow-[0_0_0_999px_rgba(0,0,0,.5)]" />;
    case "recording":
      return (
        <span className={TAG}>
          <span className="h-[7px] w-[7px] rounded-full bg-red-600" />
          0:12
        </span>
      );
    case "search":
      return (
        <span className={TAG}>
          <Search className="h-[11px] w-[11px]" />
          {t.qaFindWord}
        </span>
      );
    case "captions":
      return (
        <span className="absolute inset-x-0 bottom-[9px] flex flex-col items-center gap-px [text-shadow:0_1px_3px_rgba(0,0,0,.8)]">
          <span className="text-[12px] font-bold leading-[18px] text-white">{t.qaSubsFirst}</span>
          <span className="text-[10.5px] font-semibold leading-4 text-[#ffe27a]">{t.qaSubsSecond}</span>
        </span>
      );
    case "beats":
      return (
        <Strip>
          {BEATS.map(({ x, strong }) => (
            <rect key={x} x={x} y={strong ? 4 : 10} width={2} height={STRIP_H - (strong ? 8 : 20)} rx={1} className={strong ? "fill-accent" : "fill-white/70"} />
          ))}
        </Strip>
      );
    default:
      return (
        <Strip>
          <path d={kind === "voice" ? VOICE : PAUSES} fill="none" stroke="#7fe0cd" strokeWidth={1.6} strokeLinecap="round" />
        </Strip>
      );
  }
}

/** "Quick actions": one row that scrolls sideways, each card a tool of the editor. */
export function QuickActions({ onAction }: { onAction: (action: QuickAction) => void }) {
  const t = useTranslations().videoApp;
  const row = useRef<HTMLUListElement>(null);
  const [fresh] = useState(() => actionsAreNew());
  const [more, setMore] = useState({ left: false, right: true });
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const measure = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
    };
    el.addEventListener("scroll", measure, { passive: true });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", measure);
      ro.disconnect();
    };
  }, []);
  const move = (dir: 1 | -1) => {
    const el = row.current;
    el?.scrollBy({ left: dir * Math.max(212, el.clientWidth - 212), behavior: "smooth" });
  };
  // The cards fade where there are more of them.
  const fade = `linear-gradient(90deg, ${more.left ? "transparent, #000 72px" : "#000 0"}, ${more.right ? "#000 calc(100% - 72px), transparent" : "#000 100%"})`;
  return (
    <section aria-labelledby="video-home-quick" className="mt-9">
      <SectionHead
        id="video-home-quick"
        title={t.quickTitle}
        right={
          <>
            <Button variant="ghost" icon aria-label={t.quickPrev} disabled={!more.left} onClick={() => move(-1)}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button variant="ghost" icon aria-label={t.quickNext} disabled={!more.right} onClick={() => move(1)}>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </>
        }
      />
      <ul ref={row} className="flex gap-3 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" style={{ maskImage: fade }}>
        {QUICK_ACTIONS.map((a) => (
          <li key={a.tool} className="shrink-0">
            <button
              type="button"
              onClick={() => onAction(a)}
              className="block h-[168px] w-[200px] overflow-hidden rounded-[8px] border border-bg-300 bg-bg-100 text-left transition-colors hover:border-text-400 focus-visible:border-accent focus-visible:outline-none"
            >
              <span
                aria-hidden
                className={cn("relative block h-28 overflow-hidden bg-bg-200 bg-cover bg-center", a.closer && "bg-[length:auto_116%] bg-[position:center_8%]")}
                style={{ backgroundImage: `url(${a.picture})` }}
              >
                {a.over && <Over kind={a.over} />}
                {a.isNew && fresh && <NewBadge onPicture />}
              </span>
              <span className="block px-2.5 pb-[9px] pt-2">
                <span className="block truncate text-[13px] font-medium leading-[18px] text-text-100">{t[a.name]}</span>
                <span className="mt-0.5 block truncate text-[12px] leading-[17px] text-text-400">{t[a.line]}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
