import { accountKey } from "@/lib/accountScope";

// What the user last chose to start sessions with: a folder, or none. "New session" goes back to it,
// whatever project the session on screen is from.

const KEY = "nyxs.newSessionFolder.v1";

export function rememberNewSessionFolder(folder: string | null): void {
  try {
    localStorage.setItem(accountKey(KEY), JSON.stringify(folder));
  } catch {
    // Not kept: the next one starts in the open folder.
  }
}

/** Undefined when nothing was chosen yet. */
export function lastNewSessionFolder(): string | null | undefined {
  try {
    const raw = localStorage.getItem(accountKey(KEY));
    if (raw === null) return undefined;
    const value = JSON.parse(raw) as unknown;
    return value === null || typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}
