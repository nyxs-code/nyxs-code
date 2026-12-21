import { useEffect, useRef, useState } from "react";
import { ANNOT_COLORS } from "@/lib/annotations";
import { setCompare, useCompare } from "@/lib/video/compare";
import { setFrameEdit, useFrameEdit } from "@/lib/video/frameTarget";
import type { MarkTool } from "@/lib/video/marks";
import { getMarks, removeLastMark } from "@/lib/video/marksStore";
import { shortcutAction, type ShortcutAction } from "@/lib/video/shortcuts";
import { usePlayerKeys } from "../playerKeys";
import { useMarkPlace } from "./useMarkPlace";

/** Drawing over the video to point at something: whether it's on, and with what. `ready`: the player shows the video. */
export function useDrawing(ready: boolean) {
  const place = useMarkPlace();
  const compare = useCompare();
  const edit = useFrameEdit();
  const [wanted, setWanted] = useState(false);
  const [tool, setTool] = useState<MarkTool>("arrow");
  const [color, setColor] = useState<string>(ANNOT_COLORS[0]);
  const possible = ready && !!place;
  // The curtain and the handles of a crop take the same presses: whichever is asked for last stays.
  const on = wanted && possible && !compare && !edit;
  if (wanted && !on) setWanted(false);

  const toggle = () => {
    if (!on) {
      setCompare(null);
      setFrameEdit(null);
    }
    setWanted(!on);
  };

  /** Escape leaves; undo takes the last mark off while there is one, and is the timeline's after that. */
  const act = (action: ShortcutAction | null): boolean => {
    if (action === "escape") {
      setWanted(false);
      return true;
    }
    if (action !== "undo" || !getMarks().length) return false;
    removeLastMark();
    return true;
  };
  const latest = useRef(act);
  useEffect(() => { latest.current = act; });
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true'], [role='dialog'], [role='alertdialog']")) return;
      // Before the timeline, whose Escape clears the selection.
      if (!latest.current(e.key === "Escape" ? "escape" : shortcutAction(e))) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [on]);
  usePlayerKeys("over", act, on);

  return { on, possible, place, tool, setTool, color, setColor, toggle, stop: () => setWanted(false) };
}

export type Drawing = ReturnType<typeof useDrawing>;
