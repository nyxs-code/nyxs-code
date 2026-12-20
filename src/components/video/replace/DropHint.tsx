import { Replace } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Clip } from "@/lib/video/timelineSchema";
import { CLIP_INSET } from "../timeline/geometry";

/** Over the clip a dragged file would replace: what letting go will do, before it's done. */
export function ReplaceTarget({ clip, zoom, height }: { clip: Clip; zoom: number; height: number }) {
  const t = useTranslations().videoPanel;
  const width = clip.durationInFrames * zoom;
  return (
    <div
      className="pointer-events-none absolute z-[4] flex items-center justify-center gap-[7px] overflow-hidden rounded-[6px] bg-[color-mix(in_srgb,var(--bg-0)_62%,transparent)] text-[12.5px] font-semibold text-text-100 ring-2 ring-accent"
      style={{ left: clip.from * zoom, top: CLIP_INSET, width: width - 1, height: height - CLIP_INSET * 2 }}
    >
      <Replace className="h-[15px] w-[15px] shrink-0 text-accent" aria-hidden />
      <span className={cn("truncate", width < 120 && "sr-only")}>{t.replace}</span>
    </div>
  );
}
