import { CircleAlert, CircleCheck, CircleHelp, CirclePause, CircleSlash, Loader2, type LucideIcon } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { routineState, type NotRunReason, type RoutineRun, type RoutineState } from "@/lib/routineStatus";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";
import { formatWhen } from "./when";

const LOOK: Record<RoutineState, { icon: LucideIcon; tone: string }> = {
  running: { icon: Loader2, tone: "text-accent" },
  needsYou: { icon: CircleHelp, tone: "text-amber-700 dark:text-amber-400" },
  failed: { icon: CircleAlert, tone: "text-red-500" },
  notRun: { icon: CircleSlash, tone: "text-amber-700 dark:text-amber-400" },
  stopped: { icon: CirclePause, tone: "text-text-400" },
  done: { icon: CircleCheck, tone: "text-text-400" },
};

/** Under a task: how its last run went, and its session a click away (`onOpen`). */
export function LastRun({ run, working, blocked, onOpen }: { run: RoutineRun; working: boolean; blocked: boolean; onOpen?: () => void }) {
  const t = useTranslations().scheduled;
  const now = useNow(run.outcome === "running");
  const state = routineState(run, { working, blocked }, now);
  const notRun: Record<NotRunReason, string> = { folder: t.notRunFolder, paused: t.notRunPaused, skipped: t.notRunSkipped };
  const words: Record<RoutineState, string> = {
    running: t.runRunning,
    needsYou: t.runNeedsYou,
    failed: t.runFailed,
    notRun: notRun[run.notRun ?? "skipped"],
    stopped: t.runStopped,
    done: t.runDone,
  };
  const { icon: Icon, tone } = LOOK[state];
  return (
    <span className={cn("mt-1 flex min-w-0 items-center gap-1.5 text-[13px]", tone)}>
      <Icon className={cn("h-3.5 w-3.5 shrink-0", state === "running" && "animate-spin")} />
      <span className="min-w-0 truncate">
        {words[state].replace("{when}", formatWhen(run.at))}
        {state === "failed" && run.error && ` · ${run.error}`}
      </span>
      {onOpen && (
        <button
          type="button"
          onClick={(e) => {
            // The row itself opens the task's form.
            e.stopPropagation();
            onOpen();
          }}
          onKeyDown={(e) => e.stopPropagation()}
          className="shrink-0 rounded-[4px] px-1 text-text-300 underline-offset-2 hover:text-text-100 hover:underline"
        >
          {t.openRun}
        </button>
      )}
    </span>
  );
}
