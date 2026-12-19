import type { ReactNode } from "react";
import { CircleAlert, Hourglass, Loader2, Moon, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCloudPanel, wakeCloudComputer, type CloudPanelState } from "@/lib/cloud/cloudPanel";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** A panel of a folder that may be in the cloud. With the computer asleep, on its way or out of
 *  reach it says so: in the middle when the panel has nothing to show (`empty`), or in a line over
 *  what it has, which stays. The panel under it stays mounted either way. */
export function CloudPanel({ path, empty, className, children }: {
  path: string | null | undefined;
  empty: boolean;
  className?: string;
  children: ReactNode;
}) {
  const state = useCloudPanel(path);
  const covered = !!state && empty;
  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      {state && !empty && <CloudPanelNotice state={state} compact />}
      <div className="relative min-h-0 flex-1">
        <div className="h-full" inert={covered}>{children}</div>
        {covered && (
          <div className="absolute inset-0 z-10 bg-bg-100">
            <CloudPanelNotice state={state} />
          </div>
        )}
      </div>
    </div>
  );
}

function useNotice({ view, progress }: CloudPanelState) {
  const tr = useTranslations();
  const c = tr.cloud;
  const wake = <Button onClick={() => void wakeCloudComputer()}>{view === "failed" || view === "diskMissing" ? c.pcRetry : c.pcWake}</Button>;
  switch (view) {
    case "asleep":
      return { Icon: Moon, title: c.panelAsleep, desc: c.panelAsleepDesc, action: wake };
    case "waking":
      return { Icon: Loader2, title: tr.cloudSessions.waking, desc: c.pcWakingDesc };
    case "restoring":
      return { Icon: Loader2, title: c.pcRestoring.replace("{n}", String(progress)), desc: c.panelRestoringDesc };
    case "waiting":
      return { Icon: Hourglass, title: c.pcWaiting, desc: c.pcWaitingDesc };
    case "failed":
      return { Icon: CircleAlert, title: c.pcFailed, desc: c.pcFailedDesc, action: wake };
    case "diskMissing":
      return { Icon: CircleAlert, title: c.pcFailed, desc: c.pcDiskMissingDesc, action: wake };
    case "diskFull":
      return { Icon: CircleAlert, title: c.pcDiskFull, desc: c.pcDiskFullDesc, action: wake };
    case "boxDisk":
      return { Icon: Moon, title: c.panelAsleep, desc: c.pcBoxDiskDesc, action: wake };
    case "offline":
      return { Icon: WifiOff, title: c.panelOffline, desc: c.panelOfflineDesc };
  }
}

export function CloudPanelNotice({ state, compact = false }: { state: CloudPanelState; compact?: boolean }) {
  const { Icon, title, desc, action } = useNotice(state);
  const icon = cn("shrink-0", Icon === Loader2 && "animate-spin", Icon === CircleAlert ? "text-warning" : "text-text-400");
  if (compact) {
    return (
      <div role="status" data-cloud-panel="line" className="flex min-h-9 shrink-0 items-center gap-2 border-b border-bg-300 bg-bg-100 py-1 pl-3 pr-1.5 text-[12.5px]">
        <Icon aria-hidden className={cn("h-4 w-4", icon)} />
        <p className="min-w-0 flex-1 truncate text-text-400">
          <span className="text-text-200">{title}</span>
          {/* A title of its own already ends its sentence ("Waking up…"). */}
          {` ${/[.…]$/.test(title) ? "" : "· "}${desc}`}
        </p>
        {action}
      </div>
    );
  }
  return (
    <div role="status" data-cloud-panel="center" className="flex h-full flex-col items-center justify-center px-8 text-center">
      <Icon aria-hidden className={cn("mb-3 h-5 w-5", icon)} strokeWidth={1.5} />
      <p className="text-[13px] font-medium tabular-nums text-text-100">{title}</p>
      <p className="mt-1 max-w-[300px] text-[12px] leading-snug text-text-400">{desc}</p>
      {action && <div className="mt-3.5">{action}</div>}
    </div>
  );
}
