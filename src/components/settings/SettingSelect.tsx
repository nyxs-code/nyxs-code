import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { ChevronDown as CaretDown } from "@/components/artifacts/design/claudeIconsBasic";

/** Space kept between the menu and the window's edge. */
const EDGE = 8;
/** The tallest the menu gets before it scrolls (18 rem). */
const MENU_MAX = 288;

/** Where the open menu goes, fixed to the window: under the button, or over it when there's more
 *  room above; its height fits the side it opens on. */
function menuPlacement(button: DOMRect, menuHeight: number, align: "left" | "right"): CSSProperties {
  const below = window.innerHeight - button.bottom - 6 - EDGE;
  const above = button.top - 6 - EDGE;
  const up = menuHeight > below && above > below;
  const x = align === "left" ? { left: Math.max(EDGE, button.left) } : { right: Math.max(EDGE, window.innerWidth - button.right) };
  return up
    ? { ...x, bottom: window.innerHeight - button.top + 6, maxHeight: Math.min(MENU_MAX, above) }
    : { ...x, top: button.bottom + 6, maxHeight: Math.min(MENU_MAX, below) };
}

export interface SettingSelectOption<T extends string> {
  id: T;
  label: string;
  description?: string;
  /** Draws the label in this font (a font picker shows each font in itself). */
  font?: string;
  /** Why it can't be picked now, shown dimmed after the label. */
  disabledNote?: string;
}

/** Compact value button for a settings row that opens a menu of options, each with an optional
 *  description. Every choice in Settings uses it, never a native `<select>` (skill
 *  `nyxs-setting-select`). The menu opens under the button's right edge, or its left with
 *  `align="left"` (a button at the start of a column), and over it when there's no room below.
 *  It is drawn over the whole window, outside any scrolling pane. */
export function SettingSelect<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  align = "right",
  pill = false,
  pane = false,
  filled = false,
  compact = false,
  placeholder,
  field,
  face,
  tooltip,
  trailing,
  onOpenChange,
}: {
  value: T;
  options: SettingSelectOption<T>[];
  onChange: (v: T) => void;
  ariaLabel?: string;
  align?: "left" | "right";
  /** A filled gray button, for a row of choices side by side (a scheduled task's trigger). */
  pill?: boolean;
  /** The settings pane's look: 14 px text and a caret, no fill (an empty value shows dimmed). */
  pane?: boolean;
  /** With `pane`: a full-width button on a translucent fill (a code theme over its preview). */
  filled?: boolean;
  /** A 24 px button and 28 px options, for a panel denser than Settings (the context panel). */
  compact?: boolean;
  /** Shown dimmed while `value` matches no option. */
  placeholder?: string;
  /** The button's whole look, in place of a row's: a field of a denser panel (the video editor's inspector),
   *  as wide as its place. The menu is at least as wide. */
  field?: string;
  /** Drawn on the button in place of the value and its caret: a plus that adds one of the options. */
  face?: ReactNode;
  tooltip?: string;
  /** Something at the right of an option, before its check (a voice's play button). The row is a
   *  `group`, so it can show only on hover. */
  trailing?: (option: SettingSelectOption<T>) => ReactNode;
  /** Told each time the menu opens or closes. */
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const told = useRef(open);
  const tell = useRef(onOpenChange);
  useEffect(() => {
    tell.current = onOpenChange;
  });
  useEffect(() => {
    if (told.current === open) return;
    told.current = open;
    tell.current?.(open);
  }, [open]);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties | null>(null);
  // The menu is drawn outside the Settings dialog, so it has to carry the mark that gives it the
  // dialog's color instead of the theme's glass (index.css).
  const [overSettings, setOverSettings] = useState(false);

  // The menu lives over the whole window, so a scrolling pane neither cuts it nor grows a
  // scrollbar for it. It is measured before it shows, to open on the side with room.
  // Opened again, it is measured again before it paints, so an old place never shows.
  useLayoutEffect(() => {
    if (!open) return;
    const button = buttonRef.current;
    const menu = menuRef.current;
    if (!button || !menu) return;
    setOverSettings(!!button.closest("[data-settings-pane]"));
    const at = button.getBoundingClientRect();
    setPlace({ ...menuPlacement(at, Math.min(menu.scrollHeight, MENU_MAX), align), ...(field && !face ? { minWidth: at.width } : {}) });
  }, [open, align, options.length, field, face]);

  // The chosen option has the focus, in sight, once the menu shows: the arrows go on from there.
  const shown = open && !!place;
  useEffect(() => {
    if (!shown) return;
    const items = menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]");
    (Array.from(items ?? []).find((el) => el.getAttribute("aria-checked") === "true") ?? items?.[0])?.focus();
  }, [shown]);

  const close = () => {
    setOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  };
  const typed = useRef({ text: "", at: 0 });
  /** The keys of a list: arrows, Home, End and the first letters of an option. */
  const onMenuKey = (e: ReactKeyboardEvent) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]") ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    let to = -1;
    if (e.key === "ArrowDown") to = Math.min(items.length - 1, at + 1);
    else if (e.key === "ArrowUp") to = Math.max(0, at - 1);
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = items.length - 1;
    else if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : "") + e.key.toLowerCase(), at: now };
      to = options.findIndex((o) => o.label.toLowerCase().startsWith(typed.current.text));
    } else return;
    e.preventDefault();
    items[to]?.focus();
  };

  useEffect(() => {
    if (!open) return;
    // Scrolling what holds the button, or resizing the window, would leave the menu behind.
    const onScroll = (e: Event) => {
      // Something else scrolling (a timeline that follows its playhead) leaves the button where it was.
      if ((e.target as Node).contains(buttonRef.current)) setOpen(false);
    };
    const onResize = () => setOpen(false);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const match = options.find((o) => o.id === value);
  const current = match ?? (placeholder ? undefined : options[0]);
  const wide = options.some((o) => o.description);

  return (
    <div
      className={`relative ${(pane && filled) || (field && !face) ? "w-full min-w-0" : "w-fit"}`}
      ref={ref}
      onKeyDown={(e) => {
        // Its keys are its own: Space opens it, it doesn't play the video it is an option of.
        if (!open) {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
          } else if (e.key !== "Enter" && e.key !== " ") return;
          e.stopPropagation();
          return;
        }
        if (e.key === "Tab") return setOpen(false);
        e.stopPropagation();
        // Inside a dialog, Escape closes the menu first; the dialog, with the next one.
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        } else onMenuKey(e);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        data-tooltip={open ? undefined : tooltip}
        className={
          field
            ? field
            : pane
            ? filled
              ? `flex w-full items-center justify-between gap-1.5 h-7 pl-2 pr-1.5 rounded-[8px] text-[14px] whitespace-nowrap text-text-100 transition-colors ${open ? "bg-text-100/10" : "bg-text-100/[0.06] hover:bg-text-100/10"}`
              : `inline-flex max-w-[26rem] items-center gap-1.5 h-[27px] pl-2 pr-1 rounded-[8px] text-[14px] whitespace-nowrap transition-colors ${current ? "text-text-100" : "text-text-300"} ${open ? "bg-text-100/[0.05]" : "hover:bg-text-100/[0.05]"}`
            : `inline-flex items-center gap-1.5 ${compact ? "h-6 pl-2 pr-1.5" : "h-8 px-3"} rounded-md text-[13px] text-text-100 transition-colors whitespace-nowrap ${
                pill ? (open ? "bg-bg-300" : "bg-bg-200 hover:bg-bg-300") : open ? "bg-bg-200" : "hover:bg-bg-200"
              }`
        }
      >
        {/* A long name (a microphone's) is cut, not let past the row. */}
        {face ?? <span className="min-w-0 truncate" style={current?.font ? { fontFamily: current.font } : undefined}>{current?.label ?? placeholder}</span>}
        {face ? null : pane ? (
          <CaretDown className="size-4 shrink-0 text-text-300" />
        ) : (
          <ChevronDown className={`w-3.5 h-3.5 text-text-400 transition-transform ${open ? "rotate-180" : ""}`} />
        )}
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          data-mod-menu
          data-over-settings={overSettings || undefined}
          role="menu"
          // Over dialogs (z-50/60), hidden for the moment it is measured.
          style={place ?? { top: 0, left: 0, visibility: "hidden" }}
          className={`fixed z-[70] p-1.5 rounded-[8px] border border-bg-300 bg-bg-100 shadow-2xl max-h-72 overflow-y-auto custom-scrollbar ${wide ? "w-80" : "w-max min-w-[11rem] max-w-[26rem]"}`}
        >
          {options.map((o) => {
            const active = o.id === value;
            return (
              <button
                key={o.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                aria-disabled={o.disabledNote ? true : undefined}
                onClick={() => {
                  if (o.disabledNote) return;
                  onChange(o.id);
                  close();
                }}
                className={`group w-full text-left px-2.5 ${compact ? "py-1" : "py-2"} rounded-md flex items-start justify-between gap-3 outline-none transition-colors focus-visible:bg-bg-200 ${o.disabledNote ? "cursor-default" : "hover:bg-bg-200"} ${active && wide ? "bg-bg-200/60" : ""}`}
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className={`text-[13px] ${o.disabledNote ? "text-text-400" : "text-text-100"}`} style={o.font ? { fontFamily: o.font } : undefined}>
                    {o.label}
                    {o.disabledNote && <span className="ml-2 text-[12px]">{o.disabledNote}</span>}
                  </span>
                  {o.description && <span className="text-[11px] leading-snug text-text-400">{o.description}</span>}
                </span>
                {trailing && <span className="-my-1 flex shrink-0 items-center">{trailing(o)}</span>}
                {active && <Check className={`w-4 h-4 shrink-0 text-accent ${wide ? "self-center" : ""}`} />}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
}
