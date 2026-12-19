import { useEffect, useState, useSyncExternalStore } from "react";
import { accountKey } from "@/lib/accountScope";
import { AUTH_CHANGED_EVENT, isSessionEnded } from "@/lib/auth";
import { subscribeSourceChange } from "@/lib/fsWatch";
import { invoke } from "@/lib/ipc";
import { isCloudPath, isRemotePath } from "@/lib/remote";
import { chosenFolder } from "@/lib/scratch";
import { pageInUse } from "@/lib/windowInFront";
import { useCloudList } from "./cloudAccount";

// Where the next session works: here, or in the account's computer in the cloud. And what it would
// start from there: a repository (the open folder's, or one this PC doesn't have) or nothing.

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
const REPO_KEY = "nyxs.newSessionRepo.v1";
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

let chosen: boolean | null = null;
/** The address of the repository chosen for the cloud; undefined until it's read. */
let repo: string | null | undefined;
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

function cloudRepo(): string | null {
  if (repo === undefined) {
    try {
      repo = localStorage.getItem(accountKey(REPO_KEY)) || null;
    } catch {
      repo = null;
    }
  }
  return repo;
}

/** Picks the repository the next session in the cloud starts from, when this PC has no folder of
 *  it. An open folder goes before it. Null: from scratch. */
export function setCloudRepo(url: string | null): void {
  repo = url;
  try {
    if (url) localStorage.setItem(accountKey(REPO_KEY), url);
    else localStorage.removeItem(accountKey(REPO_KEY));
  } catch {
    // Kept for this run.
  }
  tell();
}

export const useCloudRepo = (): string | null => useSyncExternalStore(subscribe, cloudRepo);

/** The repository the next session starts from, when it goes to the cloud and no folder is open. */
export const useNextRepo = (): string | null => useSyncExternalStore(subscribe, () => (cloudChosen() ? cloudRepo() : null));

/** A repository this PC doesn't have has nothing unsent, and starts from its default branch. */
const startOfRepo = (url: string): CloudStart => ({ url, branch: null, unsent: 0, secrets: 0 });

export function setCarrying(workspace: string | null): void {
  carrying = workspace;
  tell();
}

export const isCarrying = (workspace: string) => carrying === workspace;
export const useCarrying = (workspace: string | null | undefined) => useSyncExternalStore(subscribe, () => !!workspace && carrying === workspace);

/** For tests: as if Nyxs had just opened. */
export function resetCloudPlace(): void {
  chosen = null;
  repo = undefined;
  carrying = null;
  starts.clear();
  tell();
}

/** The last answer about each folder: the one open in the chat box has it when a message goes. */
const starts = new Map<string, CloudStart | null>();

export type CloudReason = "noRemote" | "signIn";

export interface CloudPlace {
  /** The account has the cloud: there is something to choose. */
  offered: boolean;
  /** The open folder is in the cloud's computer: there is nowhere else to work in it. */
  only?: boolean;
  /** The next session goes there. */
  chosen: boolean;
  /** Why this folder's sessions can't: picking the cloud signs in, or leaves the folder. */
  reason: CloudReason | null;
  /** What it starts from. Undefined until it's known, and for one that starts from scratch. */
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
  const url = useCloudRepo();
  const offered = access === "yes";
  const local = workspace && !isRemotePath(workspace) ? workspace : null;
  const start = useCloudStart(offered && !signedOut ? local : null, offered && wanted);
  if (isCloudPath(workspace)) return { offered: true, only: true, chosen: true, reason: null, start: undefined };
  if (!offered) return NOT_OFFERED;
  // A folder of another machine isn't a reason: choosing the cloud leaves it.
  const reason = signedOut ? "signIn" : local && start === null ? "noRemote" : null;
  const fits = !workspace || (!!local && start !== null);
  return { offered, chosen: wanted && !signedOut && fits, reason, start: local ? start : !workspace && url ? startOfRepo(url) : undefined };
}

/** Whether the next session of `workspace` goes to the cloud, as the chat box says. Where it said
 *  "here" it is here, whatever the folder has by now. */
export function nextInCloud(workspace: string | null, offered: boolean): boolean {
  if (!offered || !cloudChosen() || isSessionEnded()) return false;
  const folder = chosenFolder(workspace);
  return !folder || (!isRemotePath(folder) && starts.get(folder) !== null);
}

/** What it starts from there: undefined from scratch, and null when its remote can't be read. */
export async function nextCloudStart(workspace: string | null): Promise<CloudStart | null | undefined> {
  const folder = chosenFolder(workspace);
  if (folder) return readStart(folder).catch(() => starts.get(folder) ?? null);
  const url = cloudRepo();
  return url ? startOfRepo(url) : undefined;
}
