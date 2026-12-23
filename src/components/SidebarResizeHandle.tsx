import { useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { useShortcutLabel } from "@/lib/keyBindings";
import { clampSidebarWidth, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN } from "@/lib/sidebarWidth";

/** The handle on the sidebar's right edge: drag to resize, double-click for the default width.
 *  Its tooltip follows the cursor along the edge, as in the firm's other app. */
export function SidebarResizeHandle({
  width,
  onResize,
  reset = SIDEBAR_DEFAULT,
  hint,
  dragHint,
  label,
}: {
  width: number;
  onResize: (w: number) => void;
  /** The width a double click goes back to. */
  reset?: number;
  /** What a click on the sidebar's button does, with its shortcut; none where it can't be hidden. */
  hint?: string;
  dragHint: string;
  label: string;
}) {
  const [tip, setTip] = useState<{ x: number; y: number } | null>(null);
  const keys = useShortcutLabel("toggleSidebar");
  const [dragging, setDragging] = useState(false);
  const startResize = (e: ReactMouseEvent) => {
    e.preventDefault();
    setTip(null);
    const startX = e.clientX;
    const startW = width;
    // While dragging, the width goes straight to the sidebar and the title bar once a frame; the
    // state (and with it the whole sidebar's render and the saved width) only on release.
    const aside = e.currentTarget.parentElement;
    // One whose width is the variable already follows it.
    const sized = !!aside?.style.width;
    let next = startW;
    let frame = 0;
    let moved = false;
    const paint = () => {
      frame = 0;
      if (aside && sized) aside.style.width = `${next}px`;
      document.body.style.setProperty("--sidebar-width", `${next}px`);
    };
    const onMove = (ev: MouseEvent) => {
      // Only once it really moves: the shield would take the clicks of the double click that resets it.
      if (!moved) {
        moved = true;
        setDragging(true);
      }
      next = clampSidebarWidth(startW + ev.clientX - startX);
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
      onResize(next);
    };
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };
  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        aria-valuenow={width}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        onMouseDown={startResize}
        onDoubleClick={() => onResize(reset)}
        onMouseMove={(e) => {
          if (dragging) return;
          setTip({ x: e.currentTarget.getBoundingClientRect().right + 16, y: e.clientY });
        }}
        onMouseLeave={() => setTip(null)}
        className="absolute top-0 -right-1.5 z-20 h-full w-2 cursor-col-resize"
      />
      {/* While dragging, the cursor can cross the chat and the browser panel: this keeps the
          resize cursor and the mouse events with the drag. */}
      {dragging && <div data-drag-shield className="fixed inset-0 z-[60] cursor-col-resize" />}
      {tip &&
        createPortal(
          <span
            data-webview-hole
            className="app-tooltip pointer-events-none fixed z-[9999] flex -translate-y-1/2 flex-col gap-0.5 whitespace-nowrap px-2.5 py-1.5 text-left text-[11px] leading-snug shadow-xl"
            style={{ left: tip.x, top: tip.y }}
          >
            {hint && (
              <span className="inline-flex items-center gap-2">
                <span className="font-semibold">{hint}</span>
                {keys && <span className="app-tooltip-muted">{keys}</span>}
              </span>
            )}
            <span className={hint ? "app-tooltip-muted" : undefined}>{dragHint}</span>
          </span>,
          document.body,
        )}
    </>
  );
}
