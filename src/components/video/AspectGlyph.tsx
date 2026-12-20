import { cn } from "@/lib/utils";

/** The aspect of a size as a small outline, so the choice reads at a glance. */
export function AspectGlyph({ width, height, size = 22, className }: { width: number; height: number; size?: number; className?: string }) {
  const w = width >= height ? size : Math.round((size * width) / height);
  const h = height >= width ? size : Math.round((size * height) / width);
  return (
    <span aria-hidden className={cn("flex shrink-0 items-center justify-center", className)} style={{ width: size + 2, height: size + 2 }}>
      <span className="rounded-[2px] border-[1.5px] border-current" style={{ width: w, height: h }} />
    </span>
  );
}
