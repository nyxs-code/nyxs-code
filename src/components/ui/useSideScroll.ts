import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A row that scrolls sideways with its bar hidden: whether there is more on each side (for its arrows),
 * a mask that fades the edges where there is, and `move` to go a screen that way. The wheel scrolls it too.
 * Used by the video home's quick actions and the Transitions tab's categories.
 */
export function useSideScroll<T extends HTMLElement>(opts: { step?: number; fadePx?: number } = {}) {
  // The row may appear after the component (once its content loads): it's watched from when it's there.
  const [el, setEl] = useState<T | null>(null);
  const node = useRef<T | null>(null);
  const ref = useCallback((n: T | null) => {
    node.current = n;
    setEl(n);
  }, []);
  const [more, setMore] = useState({ left: false, right: false });
  const fadePx = opts.fadePx ?? 72;
  useEffect(() => {
    if (!el) return;
    const measure = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
    };
    // A vertical wheel or a touchpad's sideways swipe moves the row, never the page under it.
    const wheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!d) return;
      e.preventDefault();
      el.scrollLeft += d;
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    el.addEventListener("wheel", wheel, { passive: false });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    return () => {
      el.removeEventListener("scroll", measure);
      el.removeEventListener("wheel", wheel);
      ro?.disconnect();
    };
  }, [el]);
  const move = (dir: 1 | -1) => {
    const row = node.current;
    if (!row) return;
    const step = opts.step ?? 212;
    row.scrollBy({ left: dir * Math.max(step, row.clientWidth - step), behavior: "smooth" });
  };
  /** Brings the child that matches `selector` into sight, if it's hidden past an edge. */
  const reveal = useCallback((selector: string) => {
    const row = node.current;
    const child = row?.querySelector<HTMLElement>(selector);
    if (!row || !child) return;
    const left = child.offsetLeft - row.offsetLeft;
    if (left < row.scrollLeft) row.scrollLeft = left - 8;
    else if (left + child.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = left + child.offsetWidth - row.clientWidth + 24;
  }, []);
  const fade = `linear-gradient(90deg, ${more.left ? `transparent, #000 ${fadePx}px` : "#000 0"}, ${more.right ? `#000 calc(100% - ${fadePx}px), transparent` : "#000 100%"})`;
  return { ref, more, move, fade, reveal };
}
