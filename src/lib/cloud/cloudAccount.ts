import { useEffect, useSyncExternalStore } from "react";
import { accountKey } from "@/lib/accountScope";
import { AUTH_CHANGED_EVENT } from "@/lib/auth";
import { onBeforeClose } from "@/lib/beforeClose";
import { cloudCopies } from "./cloudCopies";
import { CloudSessions, type CloudAccess, type CloudList } from "./cloudSessions";
import { cloudSessionsApi } from "./cloudSessionsApi";
import { deviceName } from "./deviceName";
import { returnUnmade } from "./returned";

// The sessions in the cloud of the account in use, for the whole app. An account lasts as long as
// the page: signing out or into another one reloads it.

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const KNOWN = "nyxs.cloudSessions.access.v1";
const known = {
  read: (): CloudAccess => {
    try {
      return localStorage.getItem(accountKey(KNOWN)) === "yes" ? "yes" : "unknown";
    } catch {
      return "unknown";
    }
  },
  write: (access: CloudAccess) => {
    try {
      localStorage.setItem(accountKey(KNOWN), access);
    } catch {
      // Known for this run.
    }
  },
};

let store: CloudSessions | null = null;

export function cloudSessions(): CloudSessions {
  store ??= new CloudSessions({ api: cloudSessionsApi, copies: cloudCopies, device: deviceName, known, unmade: returnUnmade });
  return store;
}

/** For tests: the store the app uses. */
export function setCloudSessions(next: CloudSessions | null): void {
  store = next;
}

/** Whether `id` is a session in the cloud: nothing of the local sessions is for it. */
export const isCloudSession = (id: string | null | undefined): boolean => !!store && store.has(id);

/** Follows the account's sessions while the app is open. */
export function useCloudSessionsStart(): void {
  useEffect(() => {
    if (!isTauri) return;
    const sessions = cloudSessions();
    const stop = sessions.start();
    const events = ["online", "focus"];
    for (const e of events) window.addEventListener(e, sessions.kick);
    window.addEventListener(AUTH_CHANGED_EVENT, sessions.askAgain);
    const closing = onBeforeClose(() => sessions.flush());
    return () => {
      stop();
      for (const e of events) window.removeEventListener(e, sessions.kick);
      window.removeEventListener(AUTH_CHANGED_EVENT, sessions.askAgain);
      closing();
    };
  }, []);
}

export function useCloudList(): CloudList {
  const sessions = cloudSessions();
  return useSyncExternalStore(sessions.subscribeList, sessions.getList);
}
