import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Square } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { closeMeter, resumePlayer, stopRecording, useRecorder } from "@/lib/video/recorder";
import { useTimelineStore } from "@/lib/video/timelineStore";
import { openRecordPanel } from "./recordPanelState";
import { useElapsed } from "./useElapsed";

function Dot() {
  return <span aria-hidden className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-red-600 motion-reduce:animate-none" />;
}

/** The red dot, the time and Stop: in the editor's header, whatever tab is open. */
export function RecordChip({ floating = false }: { floating?: boolean }) {
  const t = useTranslations().videoRecord;
  const { phase, count } = useRecorder();
  const elapsed = useElapsed();
  if (phase === "idle") return null;
  const text = phase === "recording" ? elapsed : phase === "counting" ? String(count) : phase === "saving" ? t.saving : t.opening;
  const about = (
    <>
      <Dot />
      {floating && phase === "recording" && <span>{t.recording}</span>}
      <span className="tabular-nums">{text}</span>
    </>
  );
  const look = "flex h-6 items-center gap-1.5 rounded-[6px] px-1.5";
  return (
    <div
      data-webview-hole={floating ? "" : undefined}
      className={cn(
        "flex shrink-0 items-center gap-0.5 rounded-[6px] bg-red-500/12 p-0.5 text-[12px] font-medium text-text-100",
        floating && "fixed left-1/2 top-2 z-[95] -translate-x-1/2 border border-red-500/40 bg-bg-100 shadow-lg",
      )}
    >
      {floating ? (
        <span className={look}>{about}</span>
      ) : (
        <button type="button" aria-label={`${t.recording} ${text}`} onClick={() => openRecordPanel()} className={cn(look, "hover:bg-bg-200")}>
          {about}
        </button>
      )}
      {phase !== "saving" && (
        <button type="button" aria-label={phase === "recording" ? t.stop : t.cancel} onClick={() => void stopRecording()} className="flex h-6 w-6 items-center justify-center rounded-[5px] hover:bg-bg-200">
          <Square className="h-2.5 w-2.5 fill-current" />
        </button>
      )}
    </div>
  );
}

/** Keeps a recording honest: it is always in sight, also from another view, and it ends with the editor. */
export function RecordHost({ workspace, slug, visible }: { workspace: string; slug: string; visible: boolean }) {
  const { phase, kind, compositionId } = useRecorder();
  const shown = useTimelineStore((s) => (s.viewing ? null : s.compositionId));
  const on = phase !== "idle";

  // Closing the video, or opening another, stops and saves.
  useEffect(
    () => () => {
      closeMeter();
      void stopRecording();
    },
    [workspace, slug],
  );

  // Another composition or an old version in the player: the voice isn't over this video any more.
  useEffect(() => {
    if (on && kind === "voice" && compositionId && shown !== compositionId) void stopRecording();
  }, [on, kind, compositionId, shown]);

  const before = useRef(visible);
  useEffect(() => {
    if (visible && !before.current) resumePlayer();
    if (!visible) closeMeter();
    before.current = visible;
  }, [visible]);

  return on && !visible ? createPortal(<RecordChip floating />, document.body) : null;
}
