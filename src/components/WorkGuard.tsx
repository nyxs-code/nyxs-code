import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { TopCard } from "@/components/ui/top-card";
import { useTranslations } from "@/lib/i18n";
import { finishBeforeClose } from "@/lib/beforeClose";
import { answerGuard, endWaiting, guardWork, isBusy, useWorkGuard } from "@/lib/workGuard";
import { isQuitAgreed, isQuitting, trayEnabled } from "@/lib/desktopSettings";
import { otherAppName, tellWorking, thisAppName } from "@/lib/otherApp";

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Closing the window, or an update's restart, with work in progress: asks whether to go ahead,
 *  wait for it to end or cancel, and while it waits says so in a card under the title bar. An
 *  update also says that the other app, if it's open, closes with it, and the runs without a window it would cut. How many sessions are working
 *  comes from useStreamingChats, and Nyxs Video's exports from useVideoJobs. */
export function WorkGuard() {
  const t = useTranslations();
  const tw = t.workGuard;
  const g = useWorkGuard();
  const working = g.busy > 0 || g.jobs > 0;
  useEffect(() => tellWorking(working), [working]);

  // Every way to close the window (its X, Alt+F4, the taskbar) asks for it first. With the tray
  // icon on, closing only hides the window and Nyxs keeps running there; quitting on purpose
  // (the menu's or the tray's Quit) closes it for real.
  useEffect(() => {
    if (!isTauri) return;
    let alive = true;
    let off: (() => void) | undefined;
    let allowed = false;
    void (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      const unlisten = await win.onCloseRequested(async (e) => {
        // Never throws: a failing handler would leave the window impossible to close.
        try {
          if (!allowed && !isQuitting() && trayEnabled()) {
            e.preventDefault();
            void win.hide();
            return;
          }
          if (allowed || isQuitAgreed() || !isBusy()) {
            // The window goes once this answers: what was waiting to be saved is saved first.
            await finishBeforeClose();
            return;
          }
          e.preventDefault();
          // Quitting from the tray with the window hidden: the question needs it on screen.
          if (!(await win.isVisible())) await win.show();
          guardWork("quit", () => {
            allowed = true;
            void win.close();
          });
        } catch (err) {
          console.warn("asking before closing failed", err);
        }
      });
      if (alive) off = unlisten;
      else unlisten();
    })().catch(() => undefined);
    return () => {
      alive = false;
      off?.();
    };
  }, []);

  const other = otherAppName();
  const fill = (text: string, n: number) => text.replace("{count}", String(n));
  const update = g.asking === "update";
  const otherWorks = update && g.other.working;
  const runs = (update && g.other.runs) || 0;
  /** Only the other app's closing to tell: nothing to wait for. */
  const onlyOther = update && !working && !otherWorks && !runs;
  const onlyTurns = g.busy > 0 && !g.jobs && !otherWorks && !runs;
  const body = [
    g.busy > 0 && fill(update ? tw.updateBody : tw.quitBody, g.busy),
    g.jobs > 0 && fill(update ? tw.updateJobs : tw.quitJobs, g.jobs),
    runs > 0 && fill(tw.updateRuns, runs),
    update && g.other.running && (otherWorks ? tw.otherWorking : tw.otherOpen).replace("{app}", other),
  ].filter(Boolean).join(" ");
  const waitingText =
    g.busy > 0 && !g.jobs && !(g.waiting === "update" && (g.other.working || g.other.runs))
      ? fill(g.waiting === "quit" ? tw.waitingQuit : tw.waitingUpdate, g.busy)
      : (g.waiting === "quit" ? tw.waitingQuitWork : tw.waitingUpdateWork).replace("{app}", thisAppName());
  return (
    <>
      {g.asking && (
        <ConfirmDialog
          title={onlyOther ? tw.otherTitle.replace("{app}", other) : onlyTurns ? tw.title : tw.workTitle}
          message={body}
          cancelLabel={t.modals.cancel}
          alternative={onlyOther ? undefined : { label: update ? tw.updateNow : tw.quitAnyway, onClick: () => answerGuard("now") }}
          confirmLabel={onlyOther ? tw.updateNow : update ? tw.updateWhenFree : tw.waitAndQuit}
          onConfirm={() => answerGuard(onlyOther ? "now" : "wait")}
          onCancel={() => answerGuard("cancel")}
        />
      )}
      {g.waiting && (
        <TopCard role="status">
          <Loader2 className="w-4 h-4 shrink-0 text-accent animate-spin" aria-hidden />
          <span className="text-[12px] text-text-200 leading-snug">
            {waitingText}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button variant="ghost" onClick={() => endWaiting(false)}>
              {t.modals.cancel}
            </Button>
            <Button onClick={() => endWaiting(true)}>{g.waiting === "quit" ? tw.quitNow : tw.updateNow}</Button>
          </div>
        </TopCard>
      )}
    </>
  );
}
