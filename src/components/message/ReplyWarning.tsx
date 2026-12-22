import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/** The strip under a reply that didn't end as it should: a warning, or a quieter note (`quiet`)
 *  when nothing was lost. */
export function ReplyWarning({ quiet, children }: { quiet?: boolean; children: ReactNode }) {
  return (
    <div
      role="status"
      className={cn(
        "mt-2 flex items-start gap-2 rounded-[8px] px-3 py-1.5 text-[13px]",
        quiet ? "bg-bg-100 text-text-400" : "bg-amber-500/10 text-amber-800 dark:text-amber-300",
      )}
    >
      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </div>
  );
}
