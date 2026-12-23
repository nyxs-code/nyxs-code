import type { SVGProps } from "react";
import { arrowShape, type ArrowPoint } from "@/lib/arrowShape";

/** The arrow of `arrowShape`, inside an <svg>. `line`: what else its body takes (dashes, an open head). */
export function ArrowSvg({ from, to, width, color, start, end, line, ...group }: {
  from: ArrowPoint;
  to: ArrowPoint;
  width: number;
  color: string;
  /** Which ends have a filled head: only the last one, unless said. */
  start?: boolean;
  end?: boolean;
  line?: SVGProps<SVGLineElement>;
} & Omit<SVGProps<SVGGElement>, "from" | "to" | "width" | "color" | "start" | "end">) {
  const { width: w, line: [a, b], heads } = arrowShape(from, to, width, { start, end });
  return (
    <g {...group}>
      <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={color} strokeWidth={w} strokeLinecap="round" {...line} />
      {heads.map((h, i) => <polygon key={i} points={h.map((p) => p.join(",")).join(" ")} fill={color} />)}
    </g>
  );
}
