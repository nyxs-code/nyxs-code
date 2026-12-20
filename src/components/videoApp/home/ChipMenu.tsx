import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ChipOption<T extends string | number> {
  id: T;
  label: string;
  /** Drawn before the label, in the chip and in the menu. */
  icon?: ReactNode;
  /** Dimmed at the right of the row (a format's size). */
  note?: string;
}

/** A chip under the composer that picks one value from a menu: the chat composer's permission
 *  chip, opening downwards because the start's composer sits at the top of the page. */
export function ChipMenu<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: ChipOption<T>[]; onChange: (v: T) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.id === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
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

  return (
    <div className="relative flex" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${label}: ${current.label}`}
        className={cn(
          "inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-[5px] px-2 text-[12px] font-medium transition-colors duration-[120ms]",
          open ? "bg-bg-200 text-text-100" : "text-text-300 hover:bg-bg-200 hover:text-text-100",
        )}
      >
        {current.icon}
        <span className="leading-none">{current.label}</span>
      </button>
      {open && (
        <div data-mod-menu role="menu" aria-label={label} className="absolute left-0 top-full z-50 mt-2 w-56 rounded-[5px] border border-bg-300 bg-bg-100 p-1 shadow-2xl">
          <div className="px-2 pb-1 pt-0.5 text-[12px] text-text-400">{label}</div>
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="menuitemradio"
              aria-checked={o.id === value}
              onClick={() => {
                onChange(o.id);
                setOpen(false);
              }}
              className="flex w-full items-center gap-2 whitespace-nowrap rounded-[5px] px-2 py-1 text-left transition-colors hover:bg-bg-200"
            >
              {o.icon && <span className="flex shrink-0 text-text-300">{o.icon}</span>}
              <span className="min-w-0 flex-1 truncate text-[13px] leading-5 text-text-100">{o.label}</span>
              {o.note && <span className="shrink-0 text-[11px] tabular-nums text-text-400">{o.note}</span>}
              <Check className={cn("h-4 w-4 shrink-0 text-accent", o.id !== value && "invisible")} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
