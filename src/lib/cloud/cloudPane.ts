import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { EffortLevel } from "@/lib/effort";
import { clearCloudLiveMessages, setCloudLiveMessage } from "@/lib/liveMessages";
import type { PermissionMode } from "@/lib/configSchema";
import { cloudSessions } from "./cloudAccount";
import type { CloudOpenSession, CloudSessions } from "./cloudSessions";
import type { SessionView } from "./sessionEvents";

// A session in the cloud on screen. Words arrive up to twenty times a second: they go to the row
// being written alone, as a local reply's do (liveMessages.ts), and the pane gets them now and then
// and at once when anything else changes.

const COMMIT_MS = 1000;

/** Whether all that changed is the reply being written. */
function onlyWriting(was: CloudOpenSession, now: CloudOpenSession): boolean {
  for (const key of Object.keys({ ...was, ...now }) as (keyof CloudOpenSession)[]) if (key !== "view" && was[key] !== now[key]) return false;
  const [a, b] = [was.view, now.view];
  for (const key of Object.keys({ ...a, ...b }) as (keyof SessionView)[]) if (key !== "messages" && key !== "seq" && a[key] !== b[key]) return false;
  const last = b.messages.length - 1;
  return last >= 0 && a.messages.length === b.messages.length && !!a.messages[last].streaming && !!b.messages[last].streaming && b.messages.every((m, i) => i === last || m === a.messages[i]);
}

export interface SettledSession {
  subscribe: (fn: () => void) => () => void;
  get: () => CloudOpenSession | null;
}

export function settledSession(sessions: CloudSessions, id: string): SettledSession {
  let shown = sessions.getSession(id);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  let off = () => {};
  const commit = () => {
    clearTimeout(timer);
    timer = undefined;
    shown = sessions.getSession(id);
    for (const fn of [...listeners]) fn();
  };
  const changed = () => {
    const now = sessions.getSession(id);
    if (now === shown) return;
    const last = now?.view.messages.at(-1);
    // Also when the pane gets it: the row would go back to an older copy until it is drawn.
    if (last?.streaming) setCloudLiveMessage(id, last);
    if (!now || !shown || !onlyWriting(shown, now)) return commit();
    timer ??= setTimeout(commit, COMMIT_MS);
  };
  return {
    get: () => shown,
    subscribe(fn) {
      if (!listeners.size) {
        off = sessions.subscribe(id, changed);
        shown = sessions.getSession(id);
      }
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
        if (listeners.size) return;
        off();
        clearTimeout(timer);
        timer = undefined;
        clearCloudLiveMessages(id);
      };
    },
  };
}

/** The session while it is on screen: this is what keeps it open for the other devices too. */
export function useOpenCloudSession(id: string | null): CloudOpenSession | null {
  const sessions = cloudSessions();
  const settled = useMemo(() => (id ? settledSession(sessions, id) : null), [sessions, id]);
  useEffect(() => (id ? sessions.watch(id) : undefined), [sessions, id]);
  return useSyncExternalStore(settled?.subscribe ?? noSubscription, settled?.get ?? nothing);
}
const noSubscription = () => () => {};
const nothing = () => null;

/** What the user picked in a session's box for its next messages; until then, what it runs with. */
export interface CloudPicks {
  model?: string;
  effort?: EffortLevel;
  mode?: PermissionMode;
}
const NO_PICKS: CloudPicks = {};
const picks = new Map<string, CloudPicks>();
const pickListeners = new Set<() => void>();

export const cloudPicksOf = (id: string): CloudPicks => picks.get(id) ?? NO_PICKS;

export function pickForCloud(id: string, pick: CloudPicks): void {
  picks.set(id, { ...picks.get(id), ...pick });
  for (const fn of [...pickListeners]) fn();
}

const subscribePicks = (fn: () => void) => {
  pickListeners.add(fn);
  return () => void pickListeners.delete(fn);
};
export const useCloudPicks = (id: string): CloudPicks => useSyncExternalStore(subscribePicks, () => cloudPicksOf(id));
