import { cn } from "@/lib/utils";
import type { TreeRow } from "@/lib/sessionTree";

const LINE = "pointer-events-none absolute top-0 border-text-500/50";
/** The centre of a top-level row's status icon: its 8 px of padding and half the icon's 16 px. */
const ICON_CENTER = 16;

/** The lines joining a nested session of Recents to the one that started it: down from the centre
 *  of the parent's icon and bending into this row, on to the parent's next session unless this is
 *  the last one. The lines of the levels above that still have sessions below pass through, so a
 *  nested session doesn't cut them. Goes in a `relative` row padded by `depth * indent`. */
export function NestLines({ depth, last, through, indent }: Pick<TreeRow<unknown>, "depth" | "last" | "through"> & { indent: number }) {
  if (depth === 0) return null;
  const left = (level: number) => (level - 1) * indent + ICON_CENTER;
  return (
    <>
      {through.map((level) => (
        <span key={level} aria-hidden className={cn(LINE, "h-full border-l")} style={{ left: left(level) }} />
      ))}
      {!last && <span aria-hidden className={cn(LINE, "h-full border-l")} style={{ left: left(depth) }} />}
      <span aria-hidden className={cn(LINE, "h-1/2 w-1.5 border-b", last && "rounded-bl-[4px] border-l")} style={{ left: left(depth) }} />
    </>
  );
}
