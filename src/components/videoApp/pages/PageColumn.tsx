import type { ReactNode } from "react";

/** A page's column: 920 px of content, with room at the sides in a narrow window. */
export function PageColumn({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[968px] px-6 pb-12 pt-10">
      <div className="mb-5 flex min-h-9 flex-wrap items-center justify-between gap-3">
        <h1 className="min-w-0 truncate text-[28px] font-medium leading-[35px] tracking-[-0.01em] text-text-100">{title}</h1>
        {right && <div className="flex shrink-0 items-center gap-1.5">{right}</div>}
      </div>
      {children}
    </div>
  );
}
