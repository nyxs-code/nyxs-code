// The providers' settings (keys, models, enabled ones) are saved by every window that changes them:
// Nyxs' and Nyxs Video's. Each keeps its own copy in memory and saves it whole, so one that didn't
// hear of the other's change would write its old copy over it. A save that changed something is
// announced; the other windows read the settings and keys again.

import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { hydrateProviderKeys, loadSettings, setSettingsSavedListener, type Settings } from "@/lib/settings";

export const SETTINGS_SAVED_EVENT = "nyxs:provider-settings-saved";

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** This window's label, or "" outside Tauri. */
function windowLabel(): string {
  try {
    return getCurrentWindow().label;
  } catch {
    return "";
  }
}

/**
 * Tells the other windows when this one saves changed settings, and hands `apply` the settings
 * another window saved (with its keys read again from the keychain). Returns how to stop.
 */
export function syncSettingsAcrossWindows(apply: (settings: Settings) => void): () => void {
  if (!isTauri) return () => undefined;
  const me = windowLabel();
  setSettingsSavedListener(() => void emit(SETTINGS_SAVED_EVENT, { from: me }).catch(() => undefined));
  let alive = true;
  const off = listen<{ from: string }>(SETTINGS_SAVED_EVENT, async ({ payload }) => {
    if (payload?.from === me) return;
    // The keys live in the keychain; this window's copy of them is read again.
    await hydrateProviderKeys({ tokenRead: true }).catch(() => undefined);
    if (alive) apply(loadSettings());
  });
  return () => {
    alive = false;
    setSettingsSavedListener(null);
    void off.then((fn) => fn(), () => undefined);
  };
}
