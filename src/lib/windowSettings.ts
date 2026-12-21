import { useSyncExternalStore, type SetStateAction } from "react";
import { loadSettings, saveSettings, type Settings } from "@/lib/settings";
import { syncSettingsAcrossWindows } from "@/lib/settingsSync";

// The providers' settings of a window other than Nyxs' own (Nyxs Video's), where App's state and
// useProviderModels don't run: one copy for every model menu and dialog of the window, saved on
// each change and kept up to date with what the other windows save (settingsSync.ts).

let current: Settings | null = null;
const listeners = new Set<() => void>();
let stopSync: (() => void) | null = null;

function read(): Settings {
  return (current ??= loadSettings());
}

function replace(next: Settings) {
  current = next;
  for (const fn of [...listeners]) fn();
}

/** Changes the window's settings and saves them; the other windows hear of it. */
export function setWindowSettings(action: SetStateAction<Settings>): void {
  const next = typeof action === "function" ? action(read()) : action;
  if (next === current) return;
  replace(next);
  saveSettings(next);
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  // Another window's save comes in as long as something here shows the settings.
  stopSync ??= syncSettingsAcrossWindows(replace);
  return () => {
    listeners.delete(fn);
    if (listeners.size) return;
    stopSync?.();
    stopSync = null;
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
