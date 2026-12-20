import { useState } from "react";
import { setFrameEdit } from "@/lib/video/frameTarget";

/** The parts of a picture's framing, one open at a time: together they don't fit a short inspector. */
export type FramePart = "framing" | "place" | "mask" | "crop" | "cover" | "cutout";
let lastPart: FramePart | null = "framing";
export function useFramePart(): [FramePart | null, (part: FramePart, open: boolean) => void] {
  const [part, setPart] = useState<FramePart | null>(lastPart);
  return [
    part,
    (next, open) => {
      lastPart = open ? next : null;
      setPart(lastPart);
      setFrameEdit(null);
    },
  ];
}
