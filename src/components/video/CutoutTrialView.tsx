import { useEffect } from "react";
import { useTranslations } from "@/lib/i18n";
import { closeCutoutTrial, useCutoutTrial } from "@/lib/video/cutoutJobs";
import { subscribePlayhead, useSelection } from "@/lib/video/timelineStore";
import { usePlayerKeys } from "./playerKeys";

const CHECKS = "repeating-conic-gradient(#3a3036 0 25%, #261e23 0 50%) 0 0 / 24px 24px";

/** The frame on screen with only its people, over the video, until the user goes on to something else. */
export function CutoutTrialView() {
  const t = useTranslations().videoPanel;
  const trial = useCutoutTrial();
  const selection = useSelection();
  const on = !!trial?.url;
  const elsewhere = on && !(selection.clipIds.length === 1 && selection.clipIds[0] === trial.clipId);
  useEffect(() => {
    if (elsewhere) closeCutoutTrial();
  }, [elsewhere]);
  useEffect(() => {
    if (!on) return;
    // Another frame isn't the one that was tried.
    const off = subscribePlayhead(() => closeCutoutTrial());
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      closeCutoutTrial();
    };
    window.addEventListener("keydown", key, true);
    return () => {
      off();
      window.removeEventListener("keydown", key, true);
    };
  }, [on]);
  usePlayerKeys("over", (action) => {
    if (action !== "escape") return false;
    closeCutoutTrial();
    return true;
  }, on);
  if (!trial?.url) return null;
  return (
    <div className="absolute inset-0 z-20" style={{ background: CHECKS }}>
      <img src={trial.url} alt={t.cutoutTrial} draggable={false} className="absolute inset-0 h-full w-full object-contain" />
      <div className="absolute bottom-2.5 left-1/2 flex h-8 max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-2.5 whitespace-nowrap rounded-[8px] bg-[var(--studio-card,var(--bg-100))] pl-3 pr-1 text-[12px] font-medium text-text-200 shadow-lg">
        <span className="truncate">{t.cutoutTrial}</span>
        <button type="button" onClick={closeCutoutTrial} className="flex h-6 shrink-0 items-center rounded-[6px] bg-text-100 px-2.5 font-semibold text-bg-100 transition-opacity hover:opacity-85">
          {t.cutoutTrialClose}
        </button>
      </div>
    </div>
  );
}
