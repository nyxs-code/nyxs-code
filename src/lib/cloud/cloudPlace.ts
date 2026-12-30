import { useEffect, useState, useSyncExternalStore } from "react";
import { accountKey } from "@/lib/accountScope";
import { AUTH_CHANGED_EVENT, isSessionEnded } from "@/lib/auth";
import { subscribeSourceChange } from "@/lib/fsWatch";
import { invoke } from "@/lib/ipc";
import { isCloudPath, isRemotePath } from "@/lib/remote";
import { chosenFolder } from "@/lib/scratch";
import { pageInUse } from "@/lib/windowInFront";
import { useCloudList } from "./cloudAccount";
import { repoKey } from "./repoKey";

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
const ADDED_KEY = "nyxs.newSessionRepos.v1";
/** Repositories in one session, as the server takes them. */
export const MAX_REPOS = 10;

/** Another repository for the next session in the cloud. */
export interface AddedRepo {
  url: string;
  /** This PC's folder of it, whose changes can go along. */
  folder?: string;
}
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

let chosen: boolean | null = null;
/** The address of the repository chosen for the cloud; undefined until it's read. */
let repo: string | null | undefined;
let added: readonly AddedRepo[] | undefined;
const NO_ADDED: readonly AddedRepo[] = Object.freeze([]);
/** The folders whose changes go along with the next session, when the user asked for it. */
const carrying = new Set<string>();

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

function addedRepos(): readonly AddedRepo[] {
  if (added === undefined) {
    try {
      const kept = JSON.parse(localStorage.getItem(accountKey(ADDED_KEY)) ?? "[]") as unknown;
      added = Array.isArray(kept) ? kept.filter((r): r is AddedRepo => typeof (r as AddedRepo | null)?.url === "string") : NO_ADDED;
    } catch {
      added = NO_ADDED;
    }
  }
  return added;
}

/** The repositories the next session in the cloud works with besides the one it starts from. Kept, as
 *  that one is. */
export function setAddedRepos(repos: readonly AddedRepo[]): void {
  added = repos.length ? repos : NO_ADDED;
  try {
    if (repos.length) localStorage.setItem(accountKey(ADDED_KEY), JSON.stringify(repos));
    else localStorage.removeItem(accountKey(ADDED_KEY));
  } catch {
    // Kept for this run.
  }
  tell();
}

export const useAddedRepos = (): readonly AddedRepo[] => useSyncExternalStore(subscribe, addedRepos);

/** Without the one it starts from, which the user may have chosen some other way since. */
const besides = (repos: readonly AddedRepo[], url: string | undefined) => (url ? repos.filter((r) => repoKey(r.url) !== repoKey(url)) : repos);

export function setCarrying(workspace: string, on: boolean): void {
  if (on) carrying.add(workspace);
  else carrying.delete(workspace);
  tell();
}

export const isCarrying = (workspace: string) => carrying.has(workspace);
export const useCarrying = (workspace: string | null | undefined) => useSyncExternalStore(subscribe, () => !!workspace && carrying.has(workspace));

/** For tests: as if Nyxs had just opened. */
export function resetCloudPlace(): void {
  chosen = null;
  repo = undefined;
  added = undefined;
  carrying.clear();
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
  /** The other repositories it works with, with what there is of their folders in the remote. */
  more?: PlaceRepo[];
}

export interface PlaceRepo extends AddedRepo {
  start: CloudStart | null | undefined;
}

const NOT_OFFERED: CloudPlace = { offered: false, chosen: false, reason: null, start: undefined };

/** Files change many times while something works on them. */
const SETTLE_MS = 1500;

/** What there is of the folder in its remote: read once to offer the cloud, and again as its files
 *  change while it is chosen. */
export function useCloudStart(workspace: string | null, live: boolean): CloudStart | null | undefined {
  return useCloudStarts(workspace ? [workspace] : [], live)[0];
}

/** The same of several folders, in their order. */
function useCloudStarts(workspaces: readonly string[], live: boolean): (CloudStart | null | undefined)[] {
  const [read, setRead] = useState<ReadonlyMap<string, CloudStart | null>>(new Map());
  const key = workspaces.join("\n");
  useEffect(() => {
    if (!key) return;
    const offs = key.split("\n").map((workspace) => watchStart(workspace, live, (start) => setRead((was) => new Map(was).set(workspace, start))));
    return () => {
      for (const off of offs) off();
    };
  }, [key, live]);
  return workspaces.map((w) => read.get(w));
}

function watchStart(workspace: string, live: boolean, tellIt: (start: CloudStart | null) => void): () => void {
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
        if (alive) tellIt(start);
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
  const mainUrl = local ? start?.url : (!workspace && url) || undefined;
  const others = besides(useAddedRepos(), mainUrl);
  const reads = useCloudStarts(offered && !signedOut && wanted ? others.flatMap((r) => (r.folder ? [r.folder] : [])) : [], true);
  const folders = others.filter((r) => r.folder);
  const more = others.map((r): PlaceRepo => ({ ...r, start: r.folder ? reads[folders.indexOf(r)] : startOfRepo(r.url) }));
  if (isCloudPath(workspace)) return { offered: true, only: true, chosen: true, reason: null, start: undefined, more };
  if (!offered) return NOT_OFFERED;
  // A folder of another machine isn't a reason: choosing the cloud leaves it.
  const reason = signedOut ? "signIn" : local && start === null ? "noRemote" : null;
  const fits = !workspace || (!!local && start !== null);
  return { offered, chosen: wanted && !signedOut && fits, reason, start: local ? start : !workspace && url ? startOfRepo(url) : undefined, more };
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

/** The other repositories it works with there, with where each one starts. One whose folder can't be
 *  read any more starts from its default branch. */
export async function nextAddedStarts(mainUrl: string | undefined): Promise<{ workspace: string | null; start: CloudStart }[]> {
  const read = await Promise.all(
    besides(addedRepos(), mainUrl).map(async ({ url, folder }) => {
      const start = folder ? await readStart(folder).catch(() => null) : null;
      return start && folder && repoKey(start.url) === repoKey(url) ? { workspace: folder, start } : { workspace: null, start: startOfRepo(url) };
    }),
  );
  return read.slice(0, MAX_REPOS - (mainUrl ? 1 : 0));
}
