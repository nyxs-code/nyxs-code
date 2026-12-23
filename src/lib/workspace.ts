import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@/lib/ipc";
import type { PermissionMode } from "@/components/ui/claude-style-chat-input";
import { accountKey } from "@/lib/accountScope";
import { getLanguage } from "@/lib/i18n";
import { translationsNow } from "@/lib/i18nLocales";
import { getMergedSnapshot } from "@/lib/settingsRuntime";
import { rememberModePerFolder } from "@/lib/featureSettings";
import { forgetNewSessionFolder } from "@/lib/newSessionFolder";
import { folderKey as sameFolderKey, sameFolder } from "@/lib/sameFolder";
import { isScratchFolder } from "@/lib/scratch";

const STORAGE_KEY = "optimicer.workspace.v1";

const MODE_KEY = "optimicer.permissionMode.v1";
const LAST_MODE_KEY = "optimicer.permissionMode.last.v1";
const DEFAULT_PERMISSION_MODE: PermissionMode = "ask";

function readModeMap(): Record<string, PermissionMode> {
  try {
    return JSON.parse(localStorage.getItem(accountKey(MODE_KEY)) || "{}");
  } catch {
    return {};
  }
}

const KNOWN_MODES: readonly string[] = ["auto", "ask", "acceptEdits", "plan", "skip"];

export function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === "string" && KNOWN_MODES.includes(value);
}

/** One key per folder, whatever slashes or case it was opened with. */
const folderKey = (workspace: string) => {
  const p = workspace.replace(/[\\/]+$/, "").replace(/\\/g, "/");
  return /^[A-Za-z]:\//.test(p) ? p.toLowerCase() : p;
};

/** `permissions.defaultMode` from settings.json, in Nyxs' names or Claude Code's. */
function settingsDefaultMode(): PermissionMode | null {
  const raw = (getMergedSnapshot().permissions as { defaultMode?: string } | undefined)?.defaultMode;
  if (raw === "default") return "ask";
  if (raw === "bypassPermissions") return "skip";
  return isPermissionMode(raw) ? raw : null;
}

/** The mode a new chat in `workspace` starts in: the one last chosen in
 *  that folder, else settings' `defaultMode`, else the last one chosen anywhere (what this used
 *  to remember for every folder), else Manual. */
export function loadPermissionMode(workspace: string | null): PermissionMode {
  const map = readModeMap();
  const own = workspace && rememberModePerFolder() ? map[folderKey(workspace)] ?? map[workspace] : undefined;
  if (isPermissionMode(own)) return own;
  const fromSettings = settingsDefaultMode();
  if (fromSettings) return fromSettings;
  let last: string | null;
  try {
    last = localStorage.getItem(accountKey(LAST_MODE_KEY));
  } catch {
    last = null;
  }
  return isPermissionMode(last) ? last : DEFAULT_PERMISSION_MODE;
}

/** Remembers the mode chosen in a folder. Plan isn't remembered: like in Desktop it lasts the
 *  session it was picked in, and a new chat goes back to the folder's mode. */
export function savePermissionMode(mode: PermissionMode, workspace: string | null): void {
  if (mode === "plan") return;
  try {
    localStorage.setItem(accountKey(LAST_MODE_KEY), mode);
    if (!workspace) return;
    const map = readModeMap();
    map[folderKey(workspace)] = mode;
    localStorage.setItem(accountKey(MODE_KEY), JSON.stringify(map));
  } catch {
    return;
  }
}

export function loadWorkspace(): string | null {
  try {
    return localStorage.getItem(accountKey(STORAGE_KEY));
  } catch {
    return null;
  }
}

export async function allowWorkspaceAccess(path: string | null): Promise<void> {
  if (!path || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  try {
    await invoke("agent_allow_ui_path", { path });
  } catch {
    return;
  }
}

export function saveWorkspace(path: string | null): void {
  if (path) localStorage.setItem(accountKey(STORAGE_KEY), path);
  else localStorage.removeItem(accountKey(STORAGE_KEY));
}

const RECENTS_KEY = "optimicer.recentWorkspaces.v1";
const MAX_RECENTS = 12;

export function loadRecentWorkspaces(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(accountKey(RECENTS_KEY)) || "[]");
    return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function saveRecentWorkspaces(list: string[]): void {
  try {
    localStorage.setItem(accountKey(RECENTS_KEY), JSON.stringify(list.slice(0, MAX_RECENTS)));
  } catch {
    /* almacenamiento no disponible */
  }
}

// The folders the user took off the list. One comes back only when they choose it or start a session
// there: opening an old session or running a scheduled task in it leaves it off.
const REMOVED_KEY = "nyxs.removedWorkspaces.v1";
const MAX_REMOVED = 200;

function removedWorkspaces(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(accountKey(REMOVED_KEY)) || "[]");
    return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function markRemoved(path: string, removed: boolean): void {
  const key = sameFolderKey(path);
  const before = removedWorkspaces();
  if (!removed && !before.includes(key)) return;
  const rest = before.filter((k) => k !== key);
  try {
    localStorage.setItem(accountKey(REMOVED_KEY), JSON.stringify((removed ? [key, ...rest] : rest).slice(0, MAX_REMOVED)));
  } catch {
    // Not kept: the folder is only off the list as it is now.
  }
}

/** Lists a folder the app opened by itself (an old session's, a scheduled task's), unless the user
 *  took it off. */
export function noteOpenedWorkspace(path: string): string[] {
  return removedWorkspaces().includes(sameFolderKey(path)) ? loadRecentWorkspaces() : addRecentWorkspace(path);
}

/** Lists a folder the user chose, also one they had taken off. */
export function addRecentWorkspace(path: string): string[] {
  markRemoved(path, false);
  const next = [path, ...loadRecentWorkspaces().filter((p) => !sameFolder(p, path))].slice(0, MAX_RECENTS);
  saveRecentWorkspaces(next);
  return next;
}

/** `missing`: the folder isn't there any more, the user didn't take it off. */
export function removeRecentWorkspace(path: string, { missing = false } = {}): string[] {
  if (!missing) markRemoved(path, true);
  const next = loadRecentWorkspaces().filter((p) => !sameFolder(p, path));
  saveRecentWorkspaces(next);
  forgetNewSessionFolder(path);
  return next;
}

export async function workspaceExists(path: string | null): Promise<boolean> {
  if (!path) return false;
  try {
    return await invoke<boolean>("path_is_dir", { path });
  } catch {
    return true;
  }
}

export async function pickWorkspace(): Promise<string | null> {
  const selected = await open({
    directory: true,
    multiple: false,
    title: translationsNow(getLanguage()).chatUi.pickFolderTitle,
  });
  if (typeof selected === "string") return selected;
  return null;
}

export function workspaceName(path: string): string {
  if (isScratchFolder(path)) return translationsNow(getLanguage()).recentsGroups.noFolder;
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || path;
}
