import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { fillNodes } from "@/lib/fillNodes";
import { cn } from "@/lib/utils";

/** A line over the message box about the cloud: an icon, what there is to know and at most one
 *  button. `{names}` in `text` are filled with `values`, in bold. */
export function CloudNotice({ icon: Icon, iconClass, text, values = {}, after, action }: {
  icon: LucideIcon;
  iconClass?: string;
  text: string;
  values?: Record<string, ReactNode>;
  after?: string;
  action?: ReactNode;
}) {
  const bold = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === "string" ? <b className="font-semibold text-text-100">{v}</b> : v]));
  return (
    <div role="status" className="mb-2 flex items-center gap-2.5 rounded-[8px] border border-bg-300 bg-bg-100 py-2 pl-3 pr-2 text-[13px] leading-[19px] text-text-200 animate-fade-in">
      <Icon aria-hidden className={cn("h-4 w-4 shrink-0", iconClass ?? "text-text-300")} />
      <p className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">
        {fillNodes(text, bold)}
        {after && <span className="text-text-400"> {after}</span>}
      </p>
      {action}
    </div>
  );
}
