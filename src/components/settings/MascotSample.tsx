import { useEffect, useState } from "react";
import type { MascotMood } from "@/lib/mascotMood";
import { useReducedMotion } from "@/lib/appearance";
import { MascotPerch } from "@/components/NyxsMascot";

const MOODS: readonly MascotMood[] = ["wave", "think", "code", "celebrate"];
const EACH_MS = 3500;

/** The chosen mascot standing on a message box, going through a few of its gestures. */
export function MascotSample() {
  const still = useReducedMotion();
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (still) return;
    const id = setInterval(() => setAt((i) => (i + 1) % MOODS.length), EACH_MS);
    return () => clearInterval(id);
  }, [still]);
  return (
    <div className="pb-3 pt-[84px]" aria-hidden>
      <div className="relative max-w-md">
        <MascotPerch mood={MOODS[at]} />
        <div className="relative z-10 h-10 rounded-[8px] border border-black/[0.22] dark:border-white/[0.14] bg-bg-100" />
      </div>
    </div>
  );
}
