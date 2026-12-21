import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Translations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { shortcutGroups, type ShortcutRow } from "@/lib/video/shortcuts";

export interface MenuItem {
  label: string;
  icon?: ComponentType<{ className?: string }>;
  kbd?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect(): void;
  /** Draws the row as a label followed by small choice buttons (e.g. speed presets). */
  chips?: { label: string; active: boolean; onSelect(): void }[];
  /** Draws the row as a label and a slider that works with the menu open. */
  slider?: { value: number; max: number; onChange(value: number): void };
}

/** A right-click menu at the pointer; `null` entries draw a separator. */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: (MenuItem | null)[]; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Keep the menu inside the window once its size is known.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px`;
  }, [x, y]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Before the timeline, which would take it to clear the selection.
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <>
      <div
        className="fixed inset-0 z-[90]"
        onPointerDown={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
        aria-hidden
      />
      <div
        data-mod-menu
        ref={ref}
        role="menu"
        data-webview-hole
        className="fixed z-[91] min-w-[200px] max-w-[320px] rounded-[8px] border border-bg-300 bg-bg-100 p-1 shadow-lg"
        style={{ left: x, top: y }}
      >
        {items.map((item, i) =>
          item === null ? (
            <div key={`sep-${i}`} className="mx-1 my-1 h-px bg-bg-300" />
          ) : item.slider ? (
            <label key={item.label} className="flex items-center gap-2.5 px-2 py-1.5 text-[13px] text-text-200">
              {item.icon ? <item.icon className="h-4 w-4 shrink-0 text-text-400" /> : <span className="w-4" />}
              <span className="sr-only">{item.label}</span>
              <input
                type="range"
                min={0}
                max={item.slider.max}
                step={0.01}
                value={item.slider.value}
                onChange={(e) => item.slider?.onChange(Number(e.target.value))}
                className="h-1 min-w-0 flex-1 cursor-pointer accent-[var(--accent)]"
              />
              <span className="w-10 shrink-0 text-right text-[11.5px] tabular-nums text-text-400">{Math.round(item.slider.value * 100)} %</span>
            </label>
          ) : item.chips ? (
            <div key={item.label} className={cn("flex items-center gap-2.5 px-2 py-1 text-[13px] text-text-200", item.disabled && "pointer-events-none opacity-40")}>
              {item.icon ? <item.icon className="h-4 w-4 text-text-400" /> : <span className="w-4" />}
              <span className="flex-1">{item.label}</span>
              <span className="flex gap-0.5">
                {item.chips.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    role="menuitemradio"
                    aria-checked={chip.active}
                    onClick={() => {
                      onClose();
                      chip.onSelect();
                    }}
                    className={cn(
                      "rounded-[5px] px-1.5 py-0.5 font-mono text-[11px] tabular-nums hover:bg-bg-200",
                      chip.active ? "bg-accent/12 text-accent" : "text-text-300",
                    )}
                  >
                    {chip.label}
                  </button>
                ))}
              </span>
            </div>
          ) : (
            <button
              // Two rows can say the same: projects with one name.
              key={`${i}-${item.label}`}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                onClose();
                item.onSelect();
              }}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-[6px] px-2 py-1.5 text-left text-[13px] hover:bg-bg-200 disabled:pointer-events-none disabled:opacity-40",
                item.danger ? "text-danger" : "text-text-200",
              )}
            >
              {item.icon ? <item.icon className={cn("h-4 w-4 shrink-0", item.danger ? "text-danger" : "text-text-400")} /> : <span className="w-4" />}
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.kbd && <span className="text-[11px] text-text-400">{item.kbd}</span>}
            </button>
          ),
        )}
      </div>
    </>
  );
}

function ShortcutLine({ row, t }: { row: ShortcutRow; t: Translations["videoTimeline"] }) {
  return (
    <div className="flex items-center justify-between gap-3 px-1 py-[3px]">
      <span className="min-w-0 text-[12px] leading-tight text-text-300">{t[row.label]}</span>
      <kbd className="shrink-0 rounded-[4px] border border-bg-300 bg-bg-200 px-1.5 py-[1px] font-mono text-[10.5px] text-text-200">
        {row.keys}
      </kbd>
    </div>
  );
}

/** Every shortcut of the editor, from `shortcuts.ts`, over the button the options open from. */
export function ShortcutsPopover({ t, anchorRef: buttonRef, open, onOpenChange }: { t: Translations["videoTimeline"]; anchorRef: RefObject<HTMLElement | null>; open: boolean; onOpenChange(open: boolean): void }) {
  const [playback, edit, timeline] = shortcutGroups();
  // Drawn over the whole window, anchored above its button: inside the timeline, whose box
  // clips what goes past its top, the panel opened hidden behind the player and the inspector.
  const [anchor, setAnchor] = useState<{ right: number; bottom: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = buttonRef.current?.getBoundingClientRect();
      if (r) setAnchor({ right: Math.max(8, window.innerWidth - r.right), bottom: window.innerHeight - r.top + 4 });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onOpenChange(false);
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, buttonRef, onOpenChange]);
  if (!open || !anchor) return null;
  return createPortal(
        <>
          <div className="fixed inset-0 z-[90]" onPointerDown={() => onOpenChange(false)} aria-hidden />
          <div
            data-mod-menu
            data-webview-hole
            style={{ right: anchor.right, bottom: anchor.bottom }}
            className="fixed z-[91] max-h-[70vh] w-[360px] overflow-auto rounded-[8px] border border-bg-300 bg-bg-100 p-2 shadow-lg [scrollbar-width:thin]"
          >
            <p className="px-1 pb-1.5 text-[12px] font-medium text-text-200">{t.shortcutsTitle}</p>
            <div className="grid grid-cols-2 gap-x-3.5">
              {[playback, edit].map(({ label, rows }) => (
                <div key={label}>
                  <p className="mx-1 mb-1 text-[10.5px] uppercase tracking-wide text-text-400">{t[label]}</p>
                  {rows.map((row) => (
                    <ShortcutLine key={row.keys} row={row} t={t} />
                  ))}
                </div>
              ))}
              <div className="col-span-2">
                <p className="mx-1 mb-1 mt-2 text-[10.5px] uppercase tracking-wide text-text-400">{t[timeline.label]}</p>
                <div className="grid grid-cols-2 gap-x-3.5">
                  {timeline.rows.map((row) => (
                    <ShortcutLine key={row.keys} row={row} t={t} />
                  ))}
                </div>
              </div>
            </div>
          </div>
        </>,
    document.body,
  );
}
