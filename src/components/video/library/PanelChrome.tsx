import type { ReactNode } from "react";
import { Search } from "lucide-react";
import { cn } from "@/lib/utils";

/** The top of every tab of the library: its name, and its main action if it has one. */
export function PanelHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-1 pl-3.5 pr-2">
      <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-text-100">{title}</span>
      {children}
    </div>
  );
}

export function PanelSearch({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-400" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-8 w-full rounded-[6px] border border-transparent bg-[var(--studio-well,var(--bg-0))] pl-8 pr-2 text-[12px] text-text-100 outline-none placeholder:text-text-400 focus:border-accent/70"
      />
    </div>
  );
}

/** One filter of a tab. */
export function FilterChip({ on, label, count, onClick }: { on: boolean; label: string; count?: number; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn("h-[26px] rounded-[6px] px-2 text-[12px] font-medium transition-colors", on ? "bg-bg-200 text-text-100" : "text-text-300 hover:bg-bg-200/60 hover:text-text-100")}
    >
      {label}
      {count !== undefined && <span className="ml-1 font-normal tabular-nums text-text-400">{count}</span>}
    </button>
  );
}
