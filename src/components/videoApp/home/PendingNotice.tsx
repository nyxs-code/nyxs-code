import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PendingProject } from "@/components/video/ProjectPicker";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** The video being made, or why it couldn't be, at the foot of whichever page asked for it. */
export function PendingNotice({ pending, onDismiss }: { pending: PendingProject; onDismiss: () => void }) {
  const t = useTranslations().videoPanel;
  const { error, name } = pending;
  return (
    <div role={error ? "alert" : "status"} className={cn("absolute inset-x-4 bottom-4 z-20 mx-auto flex max-w-md items-start gap-2 rounded-[8px] border bg-bg-100 px-3 py-2 shadow-2xl", error ? "border-red-500/40" : "border-bg-300")}>
      {error ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" /> : <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-accent" />}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-medium leading-5 text-text-100">{error ? name : t.creating.replace("{name}", name)}</p>
        {error && <p className="mt-0.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[11.5px] leading-snug text-red-600 custom-scrollbar dark:text-red-400">{error}</p>}
      </div>
      {error && (
        <Button variant="ghost" className="h-6 px-1.5 text-[11.5px]" onClick={onDismiss}>
          {t.dismiss}
        </Button>
      )}
    </div>
  );
}
