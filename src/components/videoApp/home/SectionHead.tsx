import type { ReactNode } from "react";

/** A section's heading on the start and its pages: the name, and its buttons at the right. */
export function SectionHead({ id, title, right }: { id?: string; title: string; right?: ReactNode }) {
  return (
    <div className="mb-2.5 flex h-7 items-center justify-between gap-3">
      <h2 id={id} className="min-w-0 truncate text-[13.5px] font-semibold text-text-100">{title}</h2>
      {right && <div className="flex shrink-0 items-center gap-1.5">{right}</div>}
    </div>
  );
}
