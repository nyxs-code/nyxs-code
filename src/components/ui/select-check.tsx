import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/** The box of a row picked in selection mode (the sidebar's Recents, the Sessions page). It only
 *  draws: the row around it is what the user clicks and what carries the checked state. */
export function SelectCheck({ checked, mixed = false, className }: { checked: boolean; mixed?: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "w-3.5 h-3.5 shrink-0 rounded-[3px] border flex items-center justify-center",
        checked || mixed ? "bg-accent border-accent" : "border-text-500",
        className,
      )}
    >
      {checked ? <Check className="w-3 h-3 text-bg-0" strokeWidth={3} /> : mixed && <span className="w-2 h-[2px] rounded-[1px] bg-bg-0" />}
    </span>
  );
}
