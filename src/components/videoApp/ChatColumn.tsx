import { useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { NARROW_INSPECTOR } from "@/components/video/layoutBounds";
import { accountKey } from "@/lib/accountScope";
import { useTranslations } from "@/lib/i18n";

/** The column's width when nothing was chosen, as the approved design has it. */
const DEFAULT_WIDTH = 400;
/** Narrower, the messages and the composer's chips stop reading well. */
const MIN_WIDTH = 320;
/** What the editor keeps at least: its inspector still fits beside the player (layoutBounds). */
const EDITOR_MIN = NARROW_INSPECTOR;
const STEP = 16;
const WIDTH_KEY = "nyxs.videoChatWidth";

const subscribeWindow = (cb: () => void) => {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
};
const windowWidth = () => window.innerWidth;

/** The widest the column gets in a window this wide: the editor keeps its own minimum. */
const maxWidth = (win: number) => Math.max(MIN_WIDTH, win - EDITOR_MIN);
const clamp = (w: number, win: number) => Math.round(Math.min(maxWidth(win), Math.max(MIN_WIDTH, w)));

/** Kept per account, as Nyxs keeps its sidebar's width. */
function loadWidth(): number {
  const v = Number.parseInt(localStorage.getItem(accountKey(WIDTH_KEY)) ?? "", 10);
  return Number.isNaN(v) ? DEFAULT_WIDTH : v;
}

function saveWidth(w: number): void {
  try {
    localStorage.setItem(accountKey(WIDTH_KEY), String(w));
  } catch {
    /* storage full: the width just isn't kept */
  }
}

/**
 * An open project's chat column, at the left of the editor, with the edge between them to resize
 * it: dragged, with the arrow keys, or double-clicked back to its default width. As Nyxs' sidebar
 * and side panel do, the width goes straight to the element once a frame while dragging, and to
 * the state (and storage) only on release, so the window doesn't render again on every frame; the
 * editor follows the edge live, laying itself out as a resized window does.
 */
export function ChatColumn({ children }: { children: ReactNode }) {
  const t = useTranslations().videoApp;
  const win = useSyncExternalStore(subscribeWindow, windowWidth, windowWidth);
  const [chosen, setChosen] = useState(loadWidth);
  const [dragging, setDragging] = useState(false);
  const ref = useRef<HTMLElement>(null);
  // A narrower window shrinks the column without forgetting the width the user chose.
  const width = clamp(chosen, win);

  const choose = (w: number) => {
    const next = clamp(w, window.innerWidth);
    setChosen(next);
    saveWidth(next);
  };

  const startDrag = (e: MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    let next = width;
    let frame = 0;
    let moved = false;
    const paint = () => {
      frame = 0;
      if (ref.current) ref.current.style.width = `${next}px`;
    };
    const onMove = (ev: globalThis.MouseEvent) => {
      // Only once it really moves: the double click that resets it isn't a drag.
      if (!moved) {
        moved = true;
        setDragging(true);
      }
      next = clamp(width + ev.clientX - startX, window.innerWidth);
      frame ||= requestAnimationFrame(paint);
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.userSelect = "";
      if (frame) cancelAnimationFrame(frame);
      if (!moved) return;
      paint();
      setDragging(false);
      choose(next);
    };
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  const onKey = (e: KeyboardEvent) => {
    const step = e.shiftKey ? STEP * 4 : STEP;
    const next =
      e.key === "ArrowLeft" ? width - step : e.key === "ArrowRight" ? width + step : e.key === "Home" ? MIN_WIDTH : e.key === "End" ? maxWidth(win) : null;
    if (next === null) return;
    e.preventDefault();
    choose(next);
  };

  return (
    // Above the editor beside it (z-10), so the half of the handle over the editor's edge is still the handle.
    <section ref={ref} data-video-chat className="relative isolate z-10 flex shrink-0 flex-col" style={{ width }}>
      <div aria-hidden className="video-chat-ground" />
      {children}
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={t.resizeChat}
        aria-valuenow={width}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={maxWidth(win)}
        onMouseDown={startDrag}
        onDoubleClick={() => choose(DEFAULT_WIDTH)}
        onKeyDown={onKey}
        // Over the edge between the chat and the editor, as the side panel's handle sits on its own.
        className="absolute -right-[3px] top-0 z-40 h-full w-1.5 cursor-col-resize outline-none focus-visible:bg-accent/40"
      />
      {/* The player's page and the timeline would take the mouse as it crosses them: this keeps the
          resize cursor and the events with the drag. On the body, over the editor's own layers. */}
      {dragging && createPortal(<div data-drag-shield className="fixed inset-0 z-[60] cursor-col-resize" />, document.body)}
    </section>
  );
}
