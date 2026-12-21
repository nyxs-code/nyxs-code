import { useState, type ReactNode, type Ref } from "react";
import { Search, X } from "lucide-react";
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

/** `clearLabel`: with it, a button empties the field, and so does Escape. */
export function PanelSearch({ value, onChange, placeholder, clearLabel, inputRef }: { value: string; onChange: (v: string) => void; placeholder: string; clearLabel?: string; inputRef?: Ref<HTMLInputElement> }) {
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-400" />
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key !== "Escape" || !clearLabel || !value) return;
          e.preventDefault();
          onChange("");
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className={cn("h-8 w-full rounded-[6px] border border-transparent bg-[var(--studio-well,var(--bg-0))] pl-8 text-[12px] text-text-100 outline-none placeholder:text-text-400 focus:border-accent/70", clearLabel && value ? "pr-8" : "pr-2")}
      />
      {clearLabel && value && (
        <button type="button" onClick={() => onChange("")} aria-label={clearLabel} className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-[5px] text-text-400 hover:bg-bg-200 hover:text-text-100">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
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

/** What went wrong with the last card, over the cards. */
export function PanelNotice({ text, onDismiss, dismissLabel }: { text: string; onDismiss: () => void; dismissLabel: string }) {
  return (
    <div role="status" className="mx-2 mb-2 flex items-start gap-1 rounded-[6px] bg-red-500/10 px-2 py-1.5 text-[11.5px] leading-snug text-red-600 dark:text-red-400">
      <span className="min-w-0 flex-1 break-words">{text}</span>
      <button type="button" onClick={onDismiss} aria-label={dismissLabel} className="shrink-0 rounded-[4px] p-0.5 hover:bg-red-500/10">
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

/** The cards of a tab, two in a row, with how they're used under them. */
export function PanelCards({ empty, hint, children }: { /** Said instead of the cards when none matches. */ empty: string | null; hint: string; children: ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-2.5 custom-scrollbar">
      {empty ? <p className="px-0.5 py-2 text-[11.5px] text-text-400">{empty}</p> : <div className="grid grid-cols-2 gap-2">{children}</div>}
      <p className="mx-0.5 mt-2 text-[11px] leading-[1.35] text-text-400">{hint}</p>
    </div>
  );
}

/** A card to drop on the timeline: its picture plays only under the pointer. */
export function PanelCard({ label, note, onDragStart, onUse, picture }: { label: string; /** A word beside the name; `accent` for "new". */ note?: { text: string; accent?: boolean } | null; onDragStart: (dt: DataTransfer) => void; onUse: () => void; picture: (playing: boolean) => ReactNode }) {
  const [hovered, setHovered] = useState(false);
  return (
    <div
      draggable
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onDragStart={(e) => onDragStart(e.dataTransfer)}
      onDoubleClick={onUse}
      className={cn("cursor-grab overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-0))] active:cursor-grabbing", hovered && "ring-1 ring-text-400")}
    >
      {picture(hovered)}
      <div className="flex items-center gap-1 px-1.5 py-1 text-[11.5px] text-text-200">
        <span className="min-w-0 truncate">{label}</span>
        {note && <span className={cn("shrink-0 text-[10.5px]", note.accent ? "text-accent" : "text-text-400")}>{note.text}</span>}
      </div>
    </div>
  );
}
