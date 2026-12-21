import { useEffect, useRef, useState } from "react";
import { addRecentWorkspace, allowWorkspaceAccess, loadWorkspace, pickWorkspace, saveWorkspace } from "@/lib/workspace";

/** Where `saveWorkspace` keeps the open folder (per account, `::<uid>` after it). */
const FOLDER_KEY = "optimicer.workspace.v1";

/**
 * The folder whose videos this window shows: Nyxs' open folder, shared with it. It follows Nyxs
 * when the folder changes there, but never under an open project (switching would close it): then
 * the change waits until the project closes. A folder picked here becomes Nyxs' too, saved the way
 * Nyxs saves it. `setWorkspace` moves only this window (a request for another folder's project).
 */
export function useFolder() {
  const [workspace, setWorkspace] = useState<string | null>(() => {
    const initial = loadWorkspace();
    // As Nyxs' window does at start: its files (posters, media) can be shown.
    void allowWorkspaceAccess(initial);
    return initial;
  });
  const busy = useRef(false);
  const later = useRef<string | null>(null);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== null && !e.key.startsWith(FOLDER_KEY)) return;
      const next = loadWorkspace();
      if (!next) return;
      if (busy.current) later.current = next;
      else setWorkspace(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const switchTo = async (path: string) => {
    await allowWorkspaceAccess(path);
    saveWorkspace(path);
    addRecentWorkspace(path);
    setWorkspace(path);
  };

  return {
    workspace,
    setWorkspace,
    /** Whether a project is open, so a change made in Nyxs waits for it to close. */
    projectOpen: (open: boolean) => {
      busy.current = open;
      if (open || !later.current) return;
      const next = later.current;
      later.current = null;
      setWorkspace(next);
    },
    /** Another folder, kept as Nyxs' too. */
    switchTo,
    /** Nyxs' folder picker; the folder picked, or null when the user cancelled. */
    choose: async (): Promise<string | null> => {
      const path = await pickWorkspace().catch(() => null);
      if (path) await switchTo(path);
      return path;
    },
  };
}
