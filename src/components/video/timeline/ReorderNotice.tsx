import { useEffect } from "react";
import { X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { undo, useTimeline } from "@/lib/video/timelineStore";
import { Button } from "@/components/ui/button";
import { forgetReordered, useReorderTold } from "./reorderTold";

/** Each name once, with how many share it. */
function namesOf(stays: string[]): string {
  const times = new Map<string, number>();
  for (const name of stays) times.set(name, (times.get(name) ?? 0) + 1);
  return [...times].map(([name, n]) => (n > 1 ? `${name} (${n})` : name)).join(", ");
}

/** Said over the timeline after clips changed places: what couldn't go with them, and the transitions that
 *  had nothing to come from. Nothing gets out of step without a word. */
export function ReorderNotice() {
  const { videoTimeline: t, videoPanel: tp } = useTranslations();
  const now = useReorderTold();
  const timeline = useTimeline();
  const stale = !!now && now.timeline !== timeline;
  useEffect(() => {
    if (stale) forgetReordered();
  }, [stale]);
  if (!now || stale) return null;
  const parts = [
    now.stays.length ? t.reorderStays.replace("{names}", namesOf(now.stays)) : "",
    now.lost ? (now.lost === 1 ? t.reorderLostOne : t.reorderLostMany).replace("{n}", String(now.lost)) : "",
  ];
  return (
    <div role="status" className="absolute bottom-3 left-1/2 z-50 flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-2 rounded-[8px] border border-bg-300 bg-bg-100 py-1.5 pl-3 pr-1.5 text-[12px] leading-snug text-text-200 shadow-lg">
      <span className="min-w-0 break-words">{parts.filter(Boolean).join(" ")}</span>
      <Button
        variant="secondary"
        className="h-[26px] px-2.5 text-[12px]"
        onClick={() => {
          forgetReordered();
          undo();
          document.querySelector<HTMLElement>("[data-video-keys]")?.focus();
        }}
      >
        {tp.undo}
      </Button>
      <button type="button" onClick={() => forgetReordered()} aria-label={tp.dismiss} className="rounded-[6px] p-1 text-text-400 hover:bg-bg-200 hover:text-text-100">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
