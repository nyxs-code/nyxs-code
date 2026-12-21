import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** The name field that replaces a project's name while renaming: Enter saves, Escape cancels. */
export function RenameInput({ initial, label, onCommit, onCancel, className }: { initial: string; label: string; onCommit: (name: string) => void; onCancel: () => void; className?: string }) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) onCommit(value);
    else onCancel();
  };
  return (
    <input
      autoFocus
      value={value}
      aria-label={label}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(true);
        else if (e.key === "Escape") finish(false);
      }}
      className={cn("h-6 rounded-[6px] border border-accent/70 bg-bg-0 px-1.5 text-[12.5px] font-medium text-text-100 outline-none", className)}
    />
  );
}
