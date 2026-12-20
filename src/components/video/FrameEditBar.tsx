import { useEffect } from "react";
import { useTranslations } from "@/lib/i18n";
import { getFrameEdit, setFrameEdit, useFrameEdit } from "@/lib/video/frameTarget";
import { usePlayerKeys } from "./playerKeys";

/** What is being adjusted over the video, and the way out: its button, Enter or Escape. */
export function FrameEditBar() {
  const t = useTranslations().videoPanel;
  const edit = useFrameEdit();
  const on = !!edit;
  // Another clip was selected, or the part is gone: choosing that clip again must not bring it back.
  useEffect(() => {
    if (!on && getFrameEdit()) setFrameEdit(null);
  });
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== "Escape") return;
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select, button, [contenteditable='true']")) return;
      // Before the timeline, whose Escape clears the selection.
      e.preventDefault();
      e.stopPropagation();
      setFrameEdit(null);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [on]);
  usePlayerKeys("over", (action) => {
    if (action !== "escape") return false;
    setFrameEdit(null);
    return true;
  }, on);
  if (!edit) return null;
  return (
    <div className="absolute bottom-2.5 left-1/2 z-20 flex h-8 max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-2.5 whitespace-nowrap rounded-[8px] bg-[var(--studio-card,var(--bg-100))] pl-3 pr-1 text-[12px] font-medium text-text-200 shadow-lg">
      <span className="truncate">{edit.target === "crop" ? t.adjustingCrop : edit.target === "mask" ? t.adjustingMask : t.adjustingCover}</span>
      <button type="button" onClick={() => setFrameEdit(null)} className="flex h-6 shrink-0 items-center rounded-[6px] bg-text-100 px-2.5 font-semibold text-bg-100 transition-opacity hover:opacity-85">
        {t.adjustDone}
      </button>
    </div>
  );
}
