import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Diamond } from "lucide-react";
import { cn } from "@/lib/utils";
import { runVideoCommandHere } from "@/lib/video/commands";
import { shortcutAction } from "@/lib/video/shortcuts";

export const INPUT =
  "h-7 w-full min-w-0 rounded-[6px] border border-[var(--studio-line,var(--bg-300))] bg-[var(--studio-well,var(--bg-0))] px-2 text-[12px] text-text-100 tabular-nums outline-none transition-colors focus:border-accent/70 hover:border-text-400/50";

/** A collapsible group of the inspector. Remembers whether it was open per title. */
export function Section({ title, children, actions, summary, defaultOpen = true, open: held, onOpenChange }: { title: string; children: ReactNode; actions?: ReactNode; /** What it's set to, shown in the actions' place while it's closed. */ summary?: string; defaultOpen?: boolean; /** Held open or closed from outside: one of a set that takes turns. */ open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [own, setOpen] = useState(() => sectionOpen.get(title) ?? defaultOpen);
  const open = held ?? own;
  const ref = useRef<HTMLElement>(null);
  // Opening one of a set closes another, maybe a tall one above: the one just opened stays in sight.
  const wasHeld = useRef(held);
  useEffect(() => {
    if (held && wasHeld.current === false) ref.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    wasHeld.current = held;
  }, [held]);
  return (
    <section ref={ref} className="border-b border-bg-300/50 px-3 last:border-b-0">
      <div className="group/section flex h-10 items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            if (held !== undefined) return onOpenChange?.(!open);
            sectionOpen.set(title, !open);
            setOpen(!open);
          }}
          className="flex min-w-0 flex-1 items-center gap-1 rounded-[6px] py-1 text-left text-[12px] font-semibold text-text-100"
        >
          <span className="truncate">{title}</span>
          <ChevronDown
            className={cn(
              "h-3.5 w-3.5 shrink-0 text-text-400 transition",
              open ? "opacity-0 group-focus-within/section:opacity-100 group-hover/section:opacity-100" : "-rotate-90",
            )}
          />
        </button>
        {!open && summary !== undefined ? <span className="min-w-0 shrink truncate text-[11.5px] tabular-nums text-text-400">{summary}</span> : actions}
      </div>
      {open && <div className="space-y-1.5 pb-3.5">{children}</div>}
    </section>
  );
}

/** A quiet text button at the end of a section's title. */
export function SectionAction({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="-mr-1.5 h-6 shrink-0 rounded-[6px] px-1.5 text-[11.5px] font-medium text-text-400 hover:bg-bg-200 hover:text-text-100">
      {label}
    </button>
  );
}

const sectionOpen = new Map<string, boolean>();

/** Label on the left, control(s) on the right. */
export function Row({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid grid-cols-[84px_minmax(0,1fr)] items-center gap-2", className)}>
      <div className="truncate text-[12px] text-text-300">{label}</div>
      <div className="flex min-w-0 items-center gap-1">{children}</div>
    </div>
  );
}

interface NumberInputProps {
  value: number;
  onChange: (v: number, phase: "drag" | "commit") => void;
  min?: number;
  max?: number;
  step?: number;
  /** Digits after the point shown and kept. */
  precision?: number;
  suffix?: string;
  className?: string;
  "aria-label"?: string;
  disabled?: boolean;
}

function clampRound(v: number, min: number | undefined, max: number | undefined, precision: number) {
  let n = v;
  if (min !== undefined) n = Math.max(min, n);
  if (max !== undefined) n = Math.min(max, n);
  const f = 10 ** precision;
  return Math.round(n * f) / f;
}

/** The text of a number field: what is being typed, committed on Enter or blur, and the arrows
 *  (Shift ×10). */
function useNumberText({ value, onChange, min, max, step = 1, precision = 0, show }: Pick<NumberInputProps, "value" | "onChange" | "min" | "max" | "step" | "precision"> & { show?: (v: number) => string }) {
  const [text, setText] = useState<string | null>(null);
  const commit = (raw: string) => {
    setText(null);
    const n = Number(raw.replace(",", "."));
    if (raw.trim() === "" || !Number.isFinite(n)) return;
    const v = clampRound(n, min, max, precision);
    if (v !== value) onChange(v, "commit");
  };
  return {
    type: "text" as const,
    inputMode: "decimal" as const,
    value: text ?? (show ?? ((v: number) => formatNum(v, precision)))(value),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setText(e.target.value),
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => e.currentTarget.select(),
    onBlur: (e: React.FocusEvent<HTMLInputElement>) => {
      // Only what was typed: a field that was just visited keeps its exact value.
      if (text !== null) commit(e.currentTarget.value);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") {
        if (text !== null) commit(e.currentTarget.value);
        e.currentTarget.blur();
      } else if (e.key === "Escape") {
        setText(null);
        e.currentTarget.blur();
        e.stopPropagation();
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const delta = (e.key === "ArrowUp" ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
        setText(null);
        onChange(clampRound(value + delta, min, max, precision), "commit");
      }
      // The editor's own shortcuts (Space, arrows, J/K/L) must not fire while typing.
      e.stopPropagation();
    },
  };
}

/** Drags a value sideways from where it is; `perPx` is what one pixel is worth. A press that
 *  never moves is a click (`onClick`). Shift goes ten times faster and Alt ten times slower. */
function startScrub(e: React.PointerEvent<HTMLElement>, o: { value: number; perPx: number; min?: number; max?: number; precision: number; onChange: NumberInputProps["onChange"]; onClick?: () => void }) {
  if (e.button !== 0) return;
  e.preventDefault();
  const el = e.currentTarget;
  // The press doesn't take the focus, so the editor gets it: Ctrl+Z must undo the drag.
  el.closest<HTMLElement>("[data-video-keys]")?.focus({ preventScroll: true });
  el.setPointerCapture(e.pointerId);
  const startX = e.clientX;
  let moved = false;
  let last = o.value;
  const move = (ev: PointerEvent) => {
    if (!moved && Math.abs(ev.clientX - startX) < 3) return;
    moved = true;
    const mult = ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1;
    last = clampRound(o.value + (ev.clientX - startX) * o.perPx * mult, o.min, o.max, o.precision);
    o.onChange(last, "drag");
  };
  const up = (ev: PointerEvent) => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
    if (moved && last !== o.value) o.onChange(last, "commit");
    else if (!moved && ev.type === "pointerup") o.onClick?.();
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}

/** A number field: type and press Enter, arrows step (Shift ×10), or drag the small handle
 *  sideways to scrub, like the value fields of every video editor. */
export function NumberInput({ value, onChange, min, max, step = 1, precision = 0, suffix, className, disabled, ...rest }: NumberInputProps) {
  const field = useNumberText({ value, onChange, min, max, step, precision });
  return (
    <div className={cn("relative flex min-w-0 flex-1 items-center", className)}>
      <span
        aria-hidden
        onPointerDown={disabled ? undefined : (e) => startScrub(e, { value, perPx: step / 2, min, max, precision, onChange })}
        className={cn("absolute inset-y-0 left-0 z-[1] w-2.5 rounded-l-[6px]", disabled ? "cursor-default" : "cursor-ew-resize hover:bg-accent/15")}
      />
      <input {...field} disabled={disabled} aria-label={rest["aria-label"]} className={cn(INPUT, "pl-3", suffix && "pr-7", disabled && "opacity-50")} />
      {suffix && <span className="pointer-events-none absolute right-1.5 text-[11px] text-text-400">{suffix}</span>}
    </div>
  );
}

export interface SliderFieldProps extends Omit<NumberInputProps, "aria-label" | "className"> {
  label: string;
  /** The two ends of the slider; typing and dragging can go past them, up to `min` and `max`.
   *  Without it the field has no fill and a drag only scrubs. */
  range?: [number, number];
  /** Shows a plus in front of a positive value. */
  signed?: boolean;
  /** Controls before the value (the keyframe diamond). */
  trailing?: ReactNode;
}

/** A number whose name, value and slider are one control: drag anywhere on it, or click to type. */
export function SliderField({ label, value, onChange, range, min, max, step = 1, precision = 0, suffix, signed, disabled, trailing }: SliderFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const field = useNumberText({ value, onChange, min, max, step, precision, show: (v) => `${signed && v > 0 ? "+" : ""}${formatNum(v, precision)}` });
  const share = range ? Math.min(1, Math.max(0, (value - range[0]) / (range[1] - range[0]))) : 0;
  return (
    <div className={cn("group/slider relative flex h-8 min-w-0 flex-1 items-center overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-200))] text-[12px] font-medium focus-within:ring-1 focus-within:ring-inset focus-within:ring-accent/70", disabled && "opacity-50")}>
      {range && (
        <span
          aria-hidden
          className={cn("absolute inset-y-0 left-0 bg-[var(--studio-fill,var(--bg-300))]", share < 1 && "border-r-2 border-accent")}
          style={{ width: `${share * 100}%` }}
        />
      )}
      <span
        className="absolute inset-0 cursor-ew-resize touch-none"
        onPointerDown={
          disabled
            ? undefined
            : (e) =>
                startScrub(e, {
                  value,
                  perPx: range ? (range[1] - range[0]) / Math.max(1, e.currentTarget.clientWidth) : step / 2,
                  min,
                  max,
                  precision,
                  onChange,
                  onClick: () => inputRef.current?.focus(),
                })
        }
      />
      <span className="pointer-events-none relative min-w-0 flex-1 truncate pl-2.5 text-text-200">{label}</span>
      <span className="pointer-events-none relative flex shrink-0 items-center pr-2.5 text-text-100">
        {trailing && <span className="pointer-events-auto flex">{trailing}</span>}
        <input
          {...field}
          ref={inputRef}
          disabled={disabled}
          aria-label={label}
          style={{ width: `${Math.max(1, field.value.length) + 0.6}ch` }}
          className="pointer-events-auto min-w-[2ch] cursor-text bg-transparent text-right tabular-nums outline-none"
        />
        {suffix && <span className={cn("text-text-300", suffix !== "°" && suffix !== "×" && "ml-[3px]")}>{suffix}</span>}
      </span>
    </div>
  );
}

/** A length or a moment kept in frames and read in seconds; its arrows still move one frame. */
export function SecondsField({ value, fps, onChange, min = 0, ...rest }: { label: string; value: number; fps: number; onChange: (frames: number, phase: "drag" | "commit") => void; min?: number; disabled?: boolean }) {
  return (
    <SliderField
      {...rest}
      value={value / fps}
      min={min / fps}
      step={1 / fps}
      precision={2}
      suffix="s"
      onChange={(v, phase) => onChange(Math.max(min, Math.round(v * fps)), phase)}
    />
  );
}

/** Two fields side by side. */
/** Two fields on a row. `second` gives a longer name on the right the room it needs. */
export function Pair({ children, second }: { children: ReactNode; second?: "wide" }) {
  return <div className={cn("grid gap-1.5", second ? "grid-cols-[minmax(0,1fr)_minmax(0,1.18fr)]" : "grid-cols-2")}>{children}</div>;
}

function formatNum(v: number, precision: number) {
  if (!Number.isFinite(v)) return "";
  return precision > 0 ? String(Math.round(v * 10 ** precision) / 10 ** precision) : String(Math.round(v));
}

/** A text field that commits on Enter or blur. */
export function TextInput({ value, onCommit, placeholder, className, multiline, "aria-label": ariaLabel }: { value: string; onCommit: (v: string) => void; placeholder?: string; className?: string; multiline?: boolean; "aria-label"?: string }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? value;
  const commit = () => {
    if (text !== null && text !== value) onCommit(text);
    setText(null);
  };
  const common = {
    value: shown,
    placeholder,
    "aria-label": ariaLabel,
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        setText(null);
        e.currentTarget.blur();
      } else if (e.key === "Enter" && (!multiline || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        commit();
      } else if (text === null) {
        // Nothing typed yet, so there is nothing of its own to undo: a title just added is taken back.
        const action = shortcutAction(e);
        if (action !== "undo" && action !== "redo") return;
        e.preventDefault();
        void runVideoCommandHere(action === "undo" ? "history.undo" : "history.redo");
      }
    },
  };
  return multiline ? (
    <textarea
      {...common}
      rows={3}
      onChange={(e) => setText(e.target.value)}
      className={cn(INPUT, "h-auto resize-y py-1 leading-snug custom-scrollbar", className)}
    />
  ) : (
    <input {...common} type="text" onChange={(e) => setText(e.target.value)} className={cn(INPUT, className)} />
  );
}

/** A CSS color: a swatch opening the system picker plus the text value. Accepts any CSS color
 *  in the text; the swatch only edits hex. */
export function ColorInput({ value, onChange, allowEmpty, "aria-label": ariaLabel }: { value: string | undefined; onChange: (v: string | undefined) => void; allowEmpty?: boolean; "aria-label"?: string }) {
  const hex = toHex(value);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <label className="relative h-7 w-7 shrink-0 cursor-pointer overflow-hidden rounded-[6px] border border-bg-300" style={{ background: value || "transparent" }}>
        {!value && <span aria-hidden className="absolute inset-0 bg-[linear-gradient(135deg,transparent_45%,var(--color-red-500,#ef4444)_45%,var(--color-red-500,#ef4444)_55%,transparent_55%)]" />}
        <input
          type="color"
          aria-label={ariaLabel}
          value={hex ?? "#000000"}
          onChange={(e) => onChange(e.target.value)}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
      </label>
      <TextInput value={value ?? ""} aria-label={ariaLabel} placeholder={allowEmpty ? "—" : undefined} onCommit={(v) => onChange(v.trim() || (allowEmpty ? undefined : value))} />
    </div>
  );
}

function toHex(c: string | undefined): string | null {
  if (!c) return null;
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (/^#[0-9a-f]{3}$/i.test(c)) return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`;
  if (/^#[0-9a-f]{8}$/i.test(c)) return c.slice(0, 7);
  return null;
}

export function Select<T extends string>({ value, options, onChange, className, "aria-label": ariaLabel }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; className?: string; "aria-label"?: string }) {
  return (
    <div className={cn("relative min-w-0 flex-1", className)}>
      <select
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        onKeyDown={(e) => e.stopPropagation()}
        className={cn(INPUT, "appearance-none pr-6")}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute right-1.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-400" />
    </div>
  );
}

/** A row of exclusive buttons (alignment, fit, …). */
export function Segmented<T extends string>({ value, options, onChange }: { value: T | undefined; options: { value: T; label: string; icon?: ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" className="flex h-8 min-w-0 flex-1 items-center rounded-[6px] bg-[var(--studio-well,var(--bg-200))] p-[3px]">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          aria-label={o.icon ? o.label : undefined}
          data-tooltip={o.icon ? o.label : undefined}
          onClick={() => onChange(o.value)}
          className={cn(
            "flex h-full min-w-0 flex-1 items-center justify-center rounded-[4px] px-1 text-[11.5px] transition-colors",
            value === o.value ? "bg-[var(--studio-fill,var(--bg-300))] font-medium text-text-100" : "text-text-300 hover:text-text-100",
          )}
        >
          {o.icon ?? <span className="truncate">{o.label}</span>}
        </button>
      ))}
    </div>
  );
}

export interface KeyframeLabels {
  add: string;
  remove: string;
  prev: string;
  next: string;
}

/** ‹ ◆ › on an animatable value: jump between keyframes and add/remove one at the playhead. A value
 *  without keyframes shows the diamond only while its row is hovered or focused. */
export function KeyframeControls({ keyed, animated, onToggle, prev, next, onJump, labels }: {
  keyed: boolean;
  animated: boolean;
  onToggle: () => void;
  prev: number | null;
  next: number | null;
  onJump: (frameInClip: number) => void;
  labels: KeyframeLabels;
}) {
  const nav = cn("flex h-6 w-3.5 items-center justify-center text-text-400 hover:text-text-100 disabled:opacity-0", !animated && "hidden");
  return (
    <div className={cn("flex shrink-0 items-center", !animated && "opacity-0 focus-within:opacity-100 group-hover/slider:opacity-100")}>
      <button type="button" className={nav} disabled={prev === null} onClick={() => prev !== null && onJump(prev)} aria-label={labels.prev} data-tooltip={labels.prev}>
        <ChevronLeft className="h-3 w-3" />
      </button>
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={keyed}
        aria-label={keyed ? labels.remove : labels.add}
        data-tooltip={keyed ? labels.remove : labels.add}
        className={cn(
          "flex h-6 w-5 items-center justify-center rounded-[4px] transition-colors hover:bg-bg-200",
          keyed ? "text-accent" : animated ? "text-accent/60" : "text-text-400 hover:text-text-200",
        )}
      >
        <Diamond className={cn("h-3 w-3", keyed && "fill-current")} />
      </button>
      <button type="button" className={nav} disabled={next === null} onClick={() => next !== null && onJump(next)} aria-label={labels.next} data-tooltip={labels.next}>
        <ChevronRight className="h-3 w-3" />
      </button>
    </div>
  );
}

/** A switch at the end of its row, for a name longer than the others' column. */
export function ToggleRow({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex h-7 items-center justify-between gap-2">
      <span className="min-w-0 truncate text-[12px] text-text-300">{label}</span>
      <Toggle on={on} label={label} onChange={onChange} />
    </div>
  );
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={cn("relative h-[18px] w-8 shrink-0 rounded-full transition-colors", on ? "bg-accent" : "bg-bg-300")}
    >
      <span className={cn("absolute left-0.5 top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-transform", on && "translate-x-3.5")} />
    </button>
  );
}
