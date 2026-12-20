import { useEffect, useRef } from "react";
import { micLevel, subscribeLevel } from "@/lib/video/recorder";
import { cn } from "@/lib/utils";

const BARS = 24;
const HIGH = 17;
const TOO_HIGH = 21;

/** How loud it is, in steps that turn yellow and red. It paints itself: the level changes many times a second. */
export function LevelBar({ label }: { label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const paint = () => {
      // -54 dB to 0: a normal voice fills a little over half.
      const db = 20 * Math.log10(Math.max(micLevel(), 1e-5));
      const on = Math.round(Math.max(0, Math.min(1, (db + 54) / 54)) * BARS);
      ref.current?.childNodes.forEach((bar, i) => {
        (bar as HTMLElement).dataset.on = String(i < on);
      });
    };
    paint();
    return subscribeLevel(paint);
  }, []);
  return (
    <div ref={ref} role="img" aria-label={label} className="flex h-2 w-full gap-[3px]">
      {Array.from({ length: BARS }, (_, i) => (
        <span
          key={i}
          className={cn(
            "flex-1 rounded-[2px] bg-bg-300",
            i >= TOO_HIGH ? "data-[on=true]:bg-red-500" : i >= HIGH ? "data-[on=true]:bg-amber-400" : "data-[on=true]:bg-green-500",
          )}
        />
      ))}
    </div>
  );
}
