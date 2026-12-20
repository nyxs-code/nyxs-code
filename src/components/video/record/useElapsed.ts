import { useEffect, useState } from "react";
import { useRecorder } from "@/lib/video/recorder";
import { formatDuration } from "../timecode";

/** How long it has been recording, as a clock reads it. */
export function useElapsed(): string {
  const { phase, since } = useRecorder();
  const [now, setNow] = useState(0);
  const on = phase === "recording";
  useEffect(() => {
    if (!on) return;
    const tick = () => setNow(Date.now());
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [on, since]);
  return formatDuration(Math.floor(Math.max(0, on && now > since ? now - since : 0) / 1000), 1);
}
