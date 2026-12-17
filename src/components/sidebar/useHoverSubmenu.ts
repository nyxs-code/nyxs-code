import { useEffect, useRef, useState, type MouseEvent } from "react";

/** How long a submenu stays open while the pointer travels toward it across the gap. */
const CLOSE_DELAY = 200;

type Point = { x: number; y: number };

/** Whether `p` lies inside the triangle `a b c` (edges included). */
function inTriangle(p: Point, a: Point, b: Point, c: Point) {
  const side = (u: Point, v: Point) => (p.x - v.x) * (u.y - v.y) - (u.x - v.x) * (p.y - v.y);
  const d1 = side(a, b);
  const d2 = side(b, c);
  const d3 = side(c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

/**
 * Whether a pointer that moved from `from` to `to` is heading into `panel`: `to` falls in the
 * triangle between `from` and the panel's near edge. Moving up or down along the menu isn't.
 */
export function headsInto(from: Point, to: Point, panel: DOMRect) {
  if (panel.width === 0 || panel.height === 0) return false;
  const edge = panel.left >= to.x ? panel.left : panel.right <= to.x ? panel.right : null;
  if (edge === null || (from.x === to.x && from.y === to.y)) return false;
  return inTriangle(to, from, { x: edge, y: panel.top }, { x: edge, y: panel.bottom });
}

/**
 * Which of a menu's submenus is open on hover. Only one at a time: entering another one's row
 * switches at once. Leaving a submenu's row (whose element holds the `data-submenu` panel)
 * closes it at once, unless the pointer is heading into the panel: then it waits a moment, and
 * entering the panel cancels the close. Waiting always made the next row feel stuck.
 */
export function useHoverSubmenu<T extends string>() {
  const [open, setOpen] = useState<T | null>(null);
  const timer = useRef<number | null>(null);
  const trail = useRef<Point[]>([]);
  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);
  const isOpen = open !== null;
  useEffect(() => {
    if (!isOpen) return;
    const onMove = (e: globalThis.MouseEvent) => {
      trail.current.push({ x: e.clientX, y: e.clientY });
      if (trail.current.length > 4) trail.current.shift();
    };
    window.addEventListener("mousemove", onMove, { passive: true });
    return () => {
      window.removeEventListener("mousemove", onMove);
      trail.current = [];
    };
  }, [isOpen]);
  const show = (id: T) => {
    cancel();
    setOpen(id);
  };
  const close = () => {
    cancel();
    setOpen(null);
  };
  /** Mouse-leave of a submenu's row wrapper (the panel inside it counts as inside). */
  const hide = (e?: MouseEvent<HTMLElement>) => {
    cancel();
    const to = e ? { x: e.clientX, y: e.clientY } : null;
    const from = to && trail.current.find((p) => p.x !== to.x || p.y !== to.y);
    const panel = e?.currentTarget.querySelector<HTMLElement>(":scope > [data-submenu]");
    if (to && from && panel && headsInto(from, to, panel.getBoundingClientRect())) {
      timer.current = window.setTimeout(() => {
        timer.current = null;
        setOpen(null);
      }, CLOSE_DELAY);
      return;
    }
    setOpen(null);
  };
  return { open, show, hide, close };
}
