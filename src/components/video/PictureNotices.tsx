import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Composition } from "@/lib/video/timelineSchema";
import type { PlayerZoom } from "./usePlayer";

/** Zoomed in, the player's page scrolls with a margin of 24 px around the picture, and its scroll bar takes some
 *  more: this far from each side it's the picture wherever it is scrolled to. */
const SCROLL_MARGIN = 80;

/** The part of the stage (a size container) that shows the picture for sure. */
function pictureSize(comp: Composition, zoom: PlayerZoom) {
  const ratio = comp.width / comp.height;
  if (zoom === "fit") return { width: `min(100cqw, calc(100cqh * ${ratio}))`, height: `min(100cqh, calc(100cqw / ${ratio}))` };
  return { width: `min(${comp.width * zoom}px, calc(100cqw - ${SCROLL_MARGIN}px))`, height: `min(${comp.height * zoom}px, calc(100cqh - ${SCROLL_MARGIN}px))` };
}

/** Along the bottom of the picture, never over what is around it. In a narrow one they go one over the other. */
export function PictureNotices({ comp, zoom, children }: { comp: Composition | null; zoom: PlayerZoom; children: ReactNode }) {
  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 m-auto flex flex-wrap content-end items-end gap-1 overflow-hidden p-2"
      style={comp ? pictureSize(comp, zoom) : undefined}
    >
      {children}
    </div>
  );
}

export function PictureNotice({ busy = true, end, children }: { busy?: boolean; /** On the right. */ end?: boolean; children: ReactNode }) {
  return (
    <div role="status" className={cn("flex min-w-0 max-w-full items-center gap-1.5 rounded-[6px] bg-black/55 px-2 py-1 text-[11px] leading-snug text-white/85", end && "ml-auto")}>
      {busy && <Loader2 className="h-3 w-3 shrink-0 animate-spin" />}
      <span className="min-w-0 tabular-nums">{children}</span>
    </div>
  );
}
