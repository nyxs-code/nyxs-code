import { TriangleAlert } from "lucide-react";
import { isVideoApp } from "@/lib/appKind";
import { useShellEnd } from "@/lib/commandBackground";
import { useTranslations } from "@/lib/i18n";
import { StillInBackground } from "./BackgroundMoveNote";

/**
 * A command that printed an error and only waited after it, so Nyxs moved it to the background and
 * told the agent: what it said and how it is now. It shows with the work folded too, as it's news
 * the user would otherwise have to look for.
 */
export function StuckNote({ shellId, error, title }: { shellId: string; error: string; title: string }) {
  const t = useTranslations().commandBackground;
  return (
    <div role="status" className="mt-0.5 mb-1 flex gap-[7px] text-[12.5px] leading-[19px] text-text-400">
      <TriangleAlert className="mt-[3px] h-[13px] w-[13px] shrink-0 text-warning" aria-hidden />
      <div className="min-w-0">
        <span className="font-medium text-text-200">{t.stuck}</span> <StuckState shellId={shellId} title={title} />
        <span className="block truncate font-mono text-[11.5px] leading-[18px] text-text-300">{error}</span>
      </div>
    </div>
  );
}

/** How that command is now: still there (with a link to it), stopped or ended. */
export function StuckState({ shellId, title }: { shellId: string; title: string }) {
  const t = useTranslations().commandBackground;
  const end = useShellEnd(shellId);
  if (end === "gone") return null;
  if (end === "killed") return <>{t.stuckStopped}</>;
  if (end === "done") return <>{t.stuckDone}</>;
  if (end === "failed") return <>{t.stuckFailed}</>;
  // Nyxs Video has no such view to go to.
  return isVideoApp() ? <>{t.stuckRunning}</> : <StillInBackground shellId={shellId} title={title} />;
}
