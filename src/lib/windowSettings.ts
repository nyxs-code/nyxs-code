import { useSyncExternalStore, type SetStateAction } from "react";
import { loadSettings, saveSettings, type Settings } from "@/lib/settings";

// The providers' settings in Nyxs Video, where App's state doesn't run: one copy for every model
// menu and dialog of the window, saved on each change.

let current: Settings | null = null;
const listeners = new Set<() => void>();

function read(): Settings {
  return (current ??= loadSettings());
}

/** Changes the window's settings and saves them. */
export function setWindowSettings(action: SetStateAction<Settings>): void {
  const next = typeof action === "function" ? action(read()) : action;
  if (next === current) return;
  current = next;
  for (const fn of [...listeners]) fn();
  saveSettings(next);
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The window's settings, as `[settings, setSettings]`: what the model menus list and the
 *  providers' dialogs change. */
export function useWindowSettings(): [Settings, (action: SetStateAction<Settings>) => void] {
  return [useSyncExternalStore(subscribe, read), setWindowSettings];
}

/** Test hook: forgets the window's copy. */
export function resetWindowSettingsForTests(): void {
  current = null;
}
