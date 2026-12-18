import { useEffect, useRef, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import { AUTH_CHANGED_EVENT } from "@/lib/auth";
import type { Settings } from "@/lib/settings";
import { afterStartup } from "@/lib/splash";
import { cloudSyncState, onCloudSync, startKeySync, syncNow, type CloudSyncState } from "./keySync";

/** Keeps the provider keys the user shares between their computers up to date while Nyxs is open.
 *  It starts once the window has settled. */
export function useCloudSync(settings: Settings, setSettings: Dispatch<SetStateAction<Settings>>): void {
  const current = useRef(settings);
  useEffect(() => {
    current.current = settings;
  }, [settings]);
  useEffect(() => {
    let stop: (() => void) | null = null;
    const cancel = afterStartup(() => {
      stop = startKeySync({ get: () => current.current, set: setSettings });
    });
    const onAuth = () => void syncNow();
    window.addEventListener(AUTH_CHANGED_EVENT, onAuth);
    return () => {
      cancel();
      stop?.();
      window.removeEventListener(AUTH_CHANGED_EVENT, onAuth);
    };
  }, [setSettings]);
}

export const useCloudSyncState = (): CloudSyncState => useSyncExternalStore(onCloudSync, cloudSyncState);
