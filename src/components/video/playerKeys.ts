import { useEffect, useRef } from "react";
import { shortcutAction, type ShortcutAction, type ShortcutEvent } from "@/lib/video/shortcuts";

/** Runs one of the editor's shortcuts. False when it isn't its own. */
type Runner = (action: ShortcutAction) => boolean;

// Who answers first. The arrows are the player's frames here, though in the timeline they move the selected clip.
const ORDER = ["over", "editor", "timeline", "player"] as const;
type Area = (typeof ORDER)[number];
let runners: readonly { area: Area; run: Runner }[] = [];

/** What an area of the editor does with the keys pressed inside the player's page, which the window never sees.
 *  `over` is what covers the video and takes Escape first. */
export function usePlayerKeys(area: Area, run: Runner, on = true): void {
  const latest = useRef(run);
  useEffect(() => { latest.current = run; });
  useEffect(() => {
    if (!on) return;
    const mine = { area, run: (action: ShortcutAction) => latest.current(action) };
    runners = [...runners, mine].sort((a, b) => ORDER.indexOf(a.area) - ORDER.indexOf(b.area));
    return () => { runners = runners.filter((r) => r !== mine); };
  }, [area, on]);
}

/** The same keys while nothing of the editor has the focus: what had it is gone, or the last click was on the
 *  window's bar. On a button only undo and redo, since its own keys (space, enter) are for pressing it. */
export function useStrayKeys(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.defaultPrevented || !el?.closest || el.closest("[data-video-keys], input, textarea, select, [contenteditable='true'], [role='menu']")) return;
      if (document.querySelector("[aria-modal='true']")) return;
      const action = shortcutAction(e);
      if (!action || (el !== document.body && action !== "undo" && action !== "redo")) return;
      if (runners.some((r) => r.run(action))) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [on]);
}

/** A key the player's page says was pressed in it. That page runs the project's own code, so only the editor's
 *  shortcuts count, and only while the user is really there: the page has the focus and somebody has just pressed
 *  something. Nothing is dispatched to the window, so no other shortcut of the app can be reached from it. */
export function runPlayerKey(frame: HTMLIFrameElement, key: ShortcutEvent): boolean {
  if (typeof key.key !== "string" || document.activeElement !== frame || !document.hasFocus()) return false;
  const action = shortcutAction(key);
  if (!action) return false;
  if (action === "escape") {
    // Leaving the full screen is the browser's, and it isn't a press that counts for `userActivation`.
    if (document.fullscreenElement) return false;
  } else if (navigator.userActivation && !navigator.userActivation.isActive) {
    return false;
  }
  return runners.some((r) => r.run(action));
}
