import { useCallback, useState } from "react";
import { addRecentWorkspace, allowWorkspaceAccess, loadWorkspace, pickWorkspace, saveWorkspace } from "@/lib/workspace";

/** The folder whose videos Nyxs Video shows, kept for the next start with the last ones used. */
export function useFolder() {
  const [workspace, setWorkspace] = useState<string | null>(() => {
    const initial = loadWorkspace();
    // Its files (posters, media) can be shown.
    void allowWorkspaceAccess(initial);
    return initial;
  });

  const switchTo = useCallback(async (path: string) => {
    await allowWorkspaceAccess(path);
    saveWorkspace(path);
    addRecentWorkspace(path);
    setWorkspace(path);
  }, []);

  /** The system's folder picker; the folder picked, or null when the user cancelled. */
  const choose = useCallback(async (): Promise<string | null> => {
    const path = await pickWorkspace().catch(() => null);
    if (path) await switchTo(path);
    return path;
  }, [switchTo]);

  return { workspace, switchTo, choose };
}
