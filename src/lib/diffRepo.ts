import { useSyncExternalStore } from "react";

/** The repository the changes view shows in a session that works with several, when it isn't the
 *  session's own: by that one's folder, so each session has its own. */
export interface DiffRepo {
  dir: string;
  name: string;
}

const chosen = new Map<string, DiffRepo>();
const listeners = new Set<() => void>();

export function setDiffRepo(workspace: string, repo: DiffRepo | null): void {
  if (repo) chosen.set(workspace, repo);
  else chosen.delete(workspace);
  for (const l of [...listeners]) l();
}

export function useDiffRepo(workspace: string | null): DiffRepo | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => (workspace && chosen.get(workspace)) || null,
  );
}
