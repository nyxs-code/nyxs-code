import { useEffect, useState, useSyncExternalStore } from "react";
import { accountKey } from "@/lib/accountScope";
import { AUTH_CHANGED_EVENT, isSessionEnded } from "@/lib/auth";
import { subscribeSourceChange } from "@/lib/fsWatch";
import { invoke } from "@/lib/ipc";
import { isCloudPath, isRemotePath } from "@/lib/remote";
import { pageInUse } from "@/lib/windowInFront";
import { useCloudList } from "./cloudAccount";

// Where the next session works: here, or in the account's computer in the cloud. And what it would
// start from there, which is the folder's remote and not the folder.

/** The folder's remote as the cloud would use it (src-tauri/src/worktree/carry.rs). */
export interface CloudStart {
  url: string;
  /** Missing when this branch isn't in the remote: the session starts from its default one. */
  branch: string | null;
  /** Files with changes that aren't there: not committed, not pushed or new. */
  unsent: number;
  /** New ones that look like they hold keys: they stay. */
  secrets: number;
}

const readStart = (workspace: string) => invoke<CloudStart | null>("cloud_repo_start", { workspace });

const KEY = "nyxs.newSessionPlace.v1";
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

let chosen: boolean | null = null;
/** The folder whose changes go along with the next session, when the user asked for it. */
let carrying: string | null = null;

function cloudChosen(): boolean {
  if (chosen === null) {
    try {
      chosen = localStorage.getItem(accountKey(KEY)) === "cloud";
    } catch {
      chosen = false;
    }
  }
  return chosen;
}

/** Picks where new sessions work. Kept: the next ones start there too. */
export function setCloudChosen(cloud: boolean): void {
  chosen = cloud;
  try {
    localStorage.setItem(accountKey(KEY), cloud ? "cloud" : "here");
  } catch {
    // Kept for this run.
  }
  tell();
}

export function setCarrying(workspace: string | null): void {
  carrying = workspace;
  tell();
}

export const isCarrying = (workspace: string) => carrying === workspace;
export const useCarrying = (workspace: string | null | undefined) => useSyncExternalStore(subscribe, () => !!workspace && carrying === workspace);

/** For tests: as if Nyxs had just opened. */
export function resetCloudPlace(): void {
  chosen = null;
  carrying = null;
  starts.clear();
  tell();
}

/** The last answer about each folder: the one open in the chat box has it when a message goes. */
const starts = new Map<string, CloudStart | null>();

export type CloudReason = "noFolder" | "noRemote" | "signIn";

export interface CloudPlace {
  /** The account has the cloud: there is something to choose. */
  offered: boolean;
  /** The open folder is in the cloud's computer: there is nowhere else to work in it. */
  only?: boolean;
  /** The next session goes there. */
  chosen: boolean;
  /** Why it can't. */
  reason: CloudReason | null;
  /** Undefined until it's known. */
  start: CloudStart | null | undefined;
}

const NOT_OFFERED: CloudPlace = { offered: false, chosen: false, reason: null, start: undefined };

/** Files change many times while something works on them. */
const SETTLE_MS = 1500;

/** What there is of the folder in its remote: read once to offer the cloud, and again as its files
 *  change while it is chosen. */
export function useCloudStart(workspace: string | null, live: boolean): CloudStart | null | undefined {
  const [read, setRead] = useState<{ workspace: string; start: CloudStart | null } | null>(null);
  useEffect(() => {
    if (!workspace) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stale = false;
    const look = () => {
      clearTimeout(timer);
      stale = false;
      void readStart(workspace)
        .catch(() => null)
        .then((start) => {
          starts.set(workspace, start);
          if (alive) setRead({ workspace, start });
        });
    };
    const later = () => {
      // Seen when the user comes back: nobody looks at it meanwhile.
      if (!pageInUse()) {
        stale = true;
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(look, SETTLE_MS);
    };
    const back = () => {
      if (stale) look();
    };
    look();
    if (!live) return () => void (alive = false);
    const off = subscribeSourceChange(workspace, later);
    window.addEventListener("focus", back);
    return () => {
      alive = false;
      clearTimeout(timer);
      off();
      window.removeEventListener("focus", back);
    };
  }, [workspace, live]);
  return read && read.workspace === workspace ? read.start : undefined;
}

export const subscribeAuth = (fn: () => void) => {
  window.addEventListener(AUTH_CHANGED_EVENT, fn);
  return () => window.removeEventListener(AUTH_CHANGED_EVENT, fn);
};

/** Whether a new session of this folder can work in the cloud, and whether it will. */
export function useCloudPlace(workspace: string | null | undefined): CloudPlace {
  const { access } = useCloudList();
  const wanted = useSyncExternalStore(subscribe, cloudChosen);
  const signedOut = useSyncExternalStore(subscribeAuth, isSessionEnded);
  const offered = access === "yes";
  const local = workspace && !isRemotePath(workspace) ? workspace : null;
  const start = useCloudStart(offered && !signedOut ? local : null, offered && wanted);
  if (isCloudPath(workspace)) return { offered: true, only: true, chosen: true, reason: null, start: undefined };
  if (!offered) return NOT_OFFERED;
  // A folder of another machine isn't a reason: choosing the cloud goes back to this PC's last one.
  const reason = signedOut ? "signIn" : !workspace ? "noFolder" : local && start === null ? "noRemote" : null;
  return { offered, chosen: wanted && !!local && !signedOut && start !== null, reason, start: local ? start : undefined };
}

/** Whether the next session of `workspace` goes to the cloud, as the chat box says. Where it said
 *  "here" it is here, whatever the folder has by now. */
export const nextInCloud = (workspace: string | null, offered: boolean): workspace is string =>
  !!workspace && offered && cloudChosen() && !isRemotePath(workspace) && !isSessionEnded() && starts.get(workspace) !== null;

/** What it starts from there; null when its remote can't be read. */
export const nextCloudStart = (workspace: string): Promise<CloudStart | null> => readStart(workspace).catch(() => starts.get(workspace) ?? null);
