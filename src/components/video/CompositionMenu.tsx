import { useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Pencil, Trash2 } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { runVideoCommandHere } from "@/lib/video/commands";
import { removalProblem } from "@/lib/video/compositions";
import { isShort } from "@/lib/video/shorts";
import type { Composition, Timeline } from "@/lib/video/timelineSchema";
import { AspectGlyph } from "./AspectGlyph";
import { formatDuration } from "./timecode";
import { RenameInput } from "./ProjectPicker";

const WIDTH = 320;
const EDGE = 8;

/** The project's videos, in the editor's header when there is more than one: the original and the shorts
 *  taken out of it. What can be done with the one on screen stays in sight under the list. */
export function CompositionMenu({ timeline, comp, compact }: { timeline: Timeline; comp: Composition; compact: boolean }) {
  const t = useTranslations().videoPanel;
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const close = () => setAt(null);
  if (timeline.compositions.length < 2) return null;
  const name = (c: Composition) => c.name || c.id;
  if (renaming) {
    return (
      <RenameInput
        initial={name(comp)}
        label={t.compositionRename}
        onCommit={(next) => {
          setRenaming(false);
          if (next.trim()) void runVideoCommandHere("composition.rename", { composition_id: comp.id, name: next });
        }}
        onCancel={() => setRenaming(false)}
        className="ml-1 w-[180px]"
      />
    );
  }
  const shorts = timeline.compositions.filter(isShort);
  const others = timeline.compositions.filter((c) => !isShort(c));
  const row = (c: Composition) => {
    const on = c.id === comp.id;
    return (
      <button
        key={c.id}
        type="button"
        role="menuitemradio"
        aria-checked={on}
        onClick={() => {
          close();
          if (!on) void runVideoCommandHere("composition.show", { composition_id: c.id });
        }}
        className={cn("flex w-full items-center gap-2.5 rounded-[6px] px-2 py-1.5 text-left text-[13px] outline-none hover:bg-bg-200 focus-visible:bg-bg-200", on ? "text-accent" : "text-text-200")}
      >
        <AspectGlyph width={c.width} height={c.height} size={14} />
        <span className="min-w-0 flex-1 truncate">{name(c)}</span>
        <span className="pl-2 text-[11.5px] tabular-nums text-text-400">{formatDuration(c.durationInFrames, c.fps)}</span>
      </button>
    );
  };
  return (
    <>
      <button
        type="button"
        aria-label={t.composition}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const width = Math.min(WIDTH, window.innerWidth - EDGE * 2);
          setAt({ x: Math.max(EDGE, Math.min(r.left, window.innerWidth - width - EDGE)), y: r.bottom + 4 });
        }}
        className={cn("ml-1 flex h-7 min-w-0 items-center gap-1.5 rounded-[6px] px-2 text-[12.5px] font-medium", at ? "bg-bg-200 text-text-100" : "text-text-200 hover:bg-bg-200 hover:text-text-100")}
      >
        <AspectGlyph width={comp.width} height={comp.height} size={14} className="text-text-300" />
        {!compact && <span className="max-w-[200px] truncate">{name(comp)}</span>}
        <ChevronDown className="h-3 w-3 shrink-0 text-text-400" />
      </button>
      {at &&
        createPortal(
          <>
            <div className="fixed inset-0 z-[90]" onPointerDown={close} aria-hidden />
            <div
              role="menu"
              data-mod-menu
              data-webview-hole
              ref={(el) => {
                if (el && !el.contains(document.activeElement)) el.querySelector<HTMLElement>("[aria-checked=true]")?.focus();
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") close();
                if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                e.preventDefault();
                const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[role^=menuitem]")];
                const i = items.indexOf(document.activeElement as HTMLElement);
                items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
              }}
              className="fixed z-[91] flex flex-col rounded-[8px] border border-bg-300 bg-bg-100 p-1 shadow-xl"
              style={{ left: at.x, top: at.y, width: `min(${WIDTH}px, calc(100vw - ${EDGE * 2}px))`, maxHeight: `calc(100vh - ${at.y + EDGE}px)` }}
            >
              {/* With many, only the list scrolls. */}
              <div className="min-h-0 overflow-y-auto custom-scrollbar">
                {others.map(row)}
                {others.length > 0 && shorts.length > 0 && <div className="mx-1 my-1 h-px bg-bg-300" />}
                {shorts.map(row)}
              </div>
              <div className="mx-1 my-1 h-px shrink-0 bg-bg-300" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  close();
                  setRenaming(true);
                }}
                className="flex w-full shrink-0 items-center gap-2.5 rounded-[6px] px-2 py-1.5 text-left text-[13px] text-text-200 outline-none hover:bg-bg-200 focus-visible:bg-bg-200"
              >
                <Pencil className="h-4 w-4 text-text-400" />
                {t.compositionRename}
              </button>
              {!removalProblem(timeline, comp.id) && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    close();
                    void runVideoCommandHere("composition.delete", { composition_id: comp.id });
                  }}
                  className="flex w-full shrink-0 items-center gap-2.5 rounded-[6px] px-2 py-1.5 text-left text-[13px] text-danger outline-none hover:bg-bg-200 focus-visible:bg-bg-200"
                >
                  <Trash2 className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 truncate">{(isShort(comp) ? t.compositionDeleteShort : t.compositionDelete).replace("{name}", name(comp))}</span>
                </button>
              )}
            </div>
          </>,
          document.body,
        )}
    </>
  );
}
