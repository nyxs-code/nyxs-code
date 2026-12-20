import { useState } from "react";
import { ChevronDown, Crop } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { runVideoCommandHere } from "@/lib/video/commands";
import type { Composition } from "@/lib/video/timelineSchema";
import { ReframeDialog } from "./inspector/ReframeDialog";
import { AspectGlyph } from "./AspectGlyph";
import { FORMATS, formatLabels, formatOf } from "./formats";

/** The video's format in the editor's header: a click changes it, with every clip kept in its
 *  place relative to the frame; or the vertical version that follows a face. */
export function FormatMenu({ comp, workspace, slug, compact }: { comp: Composition; workspace: string; slug: string; compact: boolean }) {
  const t = useTranslations().videoPanel;
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [reframe, setReframe] = useState(false);
  const labels = formatLabels(t);
  const current = formatOf(comp);
  const video = comp.tracks.flatMap((tr) => tr.clips).find((c) => c.type === "video");
  const close = () => setAt(null);
  return (
    <>
      <button
        type="button"
        aria-label={t.format}
        aria-haspopup="menu"
        aria-expanded={!!at}
        data-tooltip={at || !compact ? undefined : t.format}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.right, y: r.bottom + 4 });
        }}
        className={cn("flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] px-2 text-[12.5px] font-medium text-text-200", at ? "bg-bg-200 text-text-100" : "hover:bg-bg-200 hover:text-text-100")}
      >
        <AspectGlyph width={comp.width} height={comp.height} size={14} className="text-text-300" />
        {!compact && <span className="whitespace-nowrap tabular-nums">{current ? `${labels[current.id]} ${current.ratio}` : `${comp.width}×${comp.height}`}</span>}
        <ChevronDown className="h-3 w-3 text-text-400" />
      </button>
      {at && (
        <>
          <div className="fixed inset-0 z-[90]" onPointerDown={close} aria-hidden />
          <div
            role="menu"
            data-mod-menu
            data-webview-hole
            ref={(el) => el?.querySelector<HTMLElement>("[role^=menuitem]")?.focus()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") close();
            }}
            className="fixed z-[91] w-max min-w-[230px] -translate-x-full rounded-[8px] border border-bg-300 bg-bg-100 p-1 shadow-xl"
            style={{ left: at.x, top: at.y }}
          >
            {FORMATS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="menuitemradio"
                aria-checked={current?.id === f.id}
                onClick={() => {
                  close();
                  void runVideoCommandHere("composition.resize", { width: f.width, height: f.height });
                }}
                className={cn("flex w-full items-center gap-2.5 whitespace-nowrap rounded-[6px] px-2 py-1.5 text-left text-[13px] outline-none hover:bg-bg-200 focus-visible:bg-bg-200", current?.id === f.id ? "text-accent" : "text-text-200")}
              >
                <AspectGlyph width={f.width} height={f.height} size={16} />
                <span className="flex-1">{labels[f.id]}</span>
                <span className="pl-4 text-[11.5px] tabular-nums text-text-400">{f.width}×{f.height}</span>
              </button>
            ))}
            {video?.type === "video" && (
              <>
                <div className="mx-1 my-1 h-px bg-bg-300" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    close();
                    setReframe(true);
                  }}
                  className="flex w-full items-center gap-2.5 whitespace-nowrap rounded-[6px] px-2 py-1.5 text-left text-[13px] text-text-200 outline-none hover:bg-bg-200 focus-visible:bg-bg-200"
                >
                  <Crop className="h-4 w-4 text-text-400" />
                  {t.reframeButton}
                </button>
              </>
            )}
          </div>
        </>
      )}
      {reframe && video?.type === "video" && <ReframeDialog workspace={workspace} slug={slug} comp={comp} clip={video} onClose={() => setReframe(false)} />}
    </>
  );
}
