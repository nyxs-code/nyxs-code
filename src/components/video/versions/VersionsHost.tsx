import { useEffect } from "react";
import { AlertTriangle, Check, History, Loader2, X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { dismissFilesLeft, useTimelineStore } from "@/lib/video/timelineStore";
import { useVideoAgentActivity } from "@/lib/video/videoControl";
import { Button } from "@/components/ui/button";
import { bringBack, closeVersions, dismissRestored, openVersions, resetVersions, stopLooking, undoRestored, useVersions } from "./versionsStore";
import { VersionsPanel } from "./VersionsPanel";
import { capital, dayText, timeText, titleOf } from "./words";

const BAR = "mx-2 mb-2 flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 rounded-[8px] border bg-[var(--studio-card)] py-[7px] pl-3 pr-2 text-[12.5px] text-text-100";

/** The clock of the header. */
export function VersionsButton({ disabled }: { disabled: boolean }) {
  const t = useTranslations().videoPanel;
  const open = useVersions().at !== null;
  return (
    <button
      type="button"
      data-versions-toggle
      disabled={disabled}
      aria-label={t.verTitle}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-tooltip={open ? undefined : t.verTitle}
      onClick={(e) => {
        if (open) return closeVersions();
        const r = e.currentTarget.getBoundingClientRect();
        openVersions({ x: r.left, y: r.bottom + 4 });
      }}
      className={cn(
        "flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] transition-colors disabled:pointer-events-none disabled:opacity-40",
        open ? "bg-bg-200 text-text-100" : "text-text-300 hover:bg-bg-200 hover:text-text-100",
      )}
    >
      <History className="h-[15px] w-[15px]" />
    </button>
  );
}

/** Over the editor: the version being looked at, what was just restored, and the scenes an undo left as they were. */
export function VersionsHost({ workspace, slug, visible }: { workspace: string; slug: string; visible: boolean }) {
  const t = useTranslations().videoPanel;
  const { at, viewing, busy, restored, error, now } = useVersions();
  const shown = useTimelineStore((s) => s.viewing?.id);
  const timeline = useTimelineStore((s) => s.timeline);
  const filesLeft = useTimelineStore((s) => s.filesLeft);
  const agent = useVideoAgentActivity(workspace, slug);
  useEffect(() => resetVersions, [workspace, slug]);
  useEffect(() => {
    if (!visible) closeVersions();
  }, [visible]);
  // Space plays the version: with the focus on one of these buttons it would press it.
  useEffect(() => {
    document.querySelector<HTMLElement>("[data-video-keys]")?.focus();
  }, [shown]);
  // Any other change makes "Undo" undo something else.
  const stale = !!restored && restored.timeline !== timeline;
  useEffect(() => {
    if (stale) dismissRestored();
  }, [stale]);

  const when = (ms: number) => `${dayText(ms, now)}, ${timeText(ms)}`;
  const close = (onClick: () => void) => (
    <button type="button" onClick={onClick} aria-label={t.dismiss} className="rounded-[6px] p-1 text-text-300 hover:bg-bg-200 hover:text-text-100">
      <X className="h-3.5 w-3.5" />
    </button>
  );
  return (
    <>
      {at && visible && <VersionsPanel workspace={workspace} slug={slug} />}
      {viewing && shown === viewing.id && (
        <div role="status" className={cn(BAR, "border-accent")}>
          <History className="h-[15px] w-[15px] shrink-0 text-accent" />
          <span className="min-w-0 flex-1 basis-52">
            <b className="font-semibold">{capital(when(viewing.at))}</b>
            <span className="text-text-300"> · {titleOf(viewing, t)}</span>
            {viewing.scenes && <span className="block text-[11.5px] leading-snug text-text-400">{t.verScenesNote}</span>}
            {error && <span role="alert" className="block text-[11.5px] leading-snug text-red-600 dark:text-red-400">{error}</span>}
            {busy && agent && <span className="block text-[11.5px] leading-snug text-text-400">{t.verWaiting}</span>}
          </span>
          <span className="ml-auto flex shrink-0 gap-2">
            <Button variant="secondary" onClick={stopLooking}>{t.verBack}</Button>
            <Button variant="primary" disabled={!!busy} onClick={() => void bringBack(viewing)}>
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t.verRestore}
            </Button>
          </span>
        </div>
      )}
      {restored && !stale && (
        <div role="status" className={cn(BAR, "border-bg-300")}>
          <Check className="h-[15px] w-[15px] shrink-0 text-success" />
          <span className="min-w-0 flex-1 basis-52">{t.verRestored.replace("{when}", when(restored.at))}</span>
          <span className="ml-auto flex shrink-0 items-center gap-2">
            <Button variant="secondary" onClick={undoRestored}>{t.undo}</Button>
            {close(dismissRestored)}
          </span>
        </div>
      )}
      {filesLeft && (
        <div role="status" className={cn(BAR, "border-amber-500/40")}>
          <AlertTriangle className="h-[15px] w-[15px] shrink-0 text-amber-500" />
          <span className="min-w-0 flex-1 break-words">{filesLeft.skipped.length ? t.verFilesLeft.replace("{names}", filesLeft.skipped.join(", ")) : t.verFilesGone}</span>
          {close(dismissFilesLeft)}
        </div>
      )}
    </>
  );
}
