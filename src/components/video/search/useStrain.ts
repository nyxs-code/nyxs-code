import { useEffect, useState } from "react";
import { invoke } from "@/lib/ipc";

/** With this much of the memory in use (per cent), the 600 MB of looking at the pictures are felt. */
const FULL = 88;

/** Whether looking at the pictures would be hard on this computer now, to say it before. */
export function useStrain(): "battery" | "memory" | null {
  const [strain, setStrain] = useState<"battery" | "memory" | null>(null);
  useEffect(() => {
    let alive = true;
    const nav = navigator as Navigator & { getBattery?: () => Promise<{ charging: boolean }> };
    void Promise.all([invoke<number | null>("system_memory_load").catch(() => null), nav.getBattery?.().catch(() => null)]).then(([load, battery]) => {
      if (alive) setStrain((load ?? 0) >= FULL ? "memory" : battery?.charging === false ? "battery" : null);
    });
    return () => {
      alive = false;
    };
  }, []);
  return strain;
}
