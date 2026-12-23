import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { invoke } from "@/lib/ipc";
import { subscribeTrustAsks, trustAsks } from "@/lib/cliTrust";
import { clearDiagnosticsCache } from "@/lib/diagnostics";
import {
  dismissOnboarding,
  getOnboardingSeenCount,
  isWorkspaceTrusted,
  markOnboardingSeen,
  ONBOARDING_MAX_SHOWS,
  trustWorkspace,
} from "@/lib/globalConfig";
import {
  getProjectTrustSnapshot,
  inspectProjectSettings,
  setSettingsWorkspace,
  subscribeSettings,
  trustProjectSettings,
  type ProjectTrustState,
  type TrustFinding,
} from "@/lib/settingsRuntime";
import { sameFolder } from "@/lib/sameFolder";
import { chosenFolder, isScratchFolder, newScratchFolder } from "@/lib/scratch";
import { loadProjectMemory } from "@/lib/skills";
import { clearSystemPromptCache } from "@/lib/systemPrompt";
import { closeViewGuarded, leaveViewGuarded } from "@/lib/viewCloseGuard";
import {
  addRecentWorkspace,
  allowWorkspaceAccess,
  loadRecentWorkspaces,
  loadWorkspace,
  noteOpenedWorkspace,
  pickWorkspace,
  removeRecentWorkspace,
  saveWorkspace,
  workspaceExists,
  workspaceName,
} from "@/lib/workspace";

export interface PendingTrust {
  path: string;
  kind: "workspace" | "settings";
  status?: ProjectTrustState["status"];
  findings: TrustFinding[];
  resolve: (ok: boolean) => void;
}

/** The open folder and the recent ones: opening a folder (asking to trust it the first time,
 *  and again when its project settings change), dropping folders that no longer exist, and
 *  offering to create NYXS.md in a project without one. `onSwitch` runs when the folder
 *  picker opens a different folder. */
export function useWorkspace(onSwitch: () => void) {
  const [workspace, setWorkspace] = useState<string | null>(() => {
    const initial = loadWorkspace();
    void allowWorkspaceAccess(initial);
    return initial;
  });
  const [recentWorkspaces, setRecentWorkspaces] = useState<string[]>(() => loadRecentWorkspaces());
  const onSwitchRef = useRef(onSwitch);
  useLayoutEffect(() => { onSwitchRef.current = onSwitch; });

  useEffect(() => saveWorkspace(workspace), [workspace]);
  useEffect(() => {
    setSettingsWorkspace(workspace);
    clearDiagnosticsCache();
    // The folder left keeps its LSP servers while a turn still works there: useLspFoldersInUse
    // closes them once nothing uses it.
  }, [workspace]);

  const [pendingTrust, setPendingTrust] = useState<PendingTrust | null>(null);
  const projectTrust = useSyncExternalStore(subscribeSettings, getProjectTrustSnapshot, getProjectTrustSnapshot);
  const dismissedTrustRef = useRef<Set<string>>(new Set());
  const [pendingOnboarding, setPendingOnboarding] = useState<{ name: string } | null>(null);

  const confirmTrust = useCallback(async (path: string): Promise<string | null> => {
    await allowWorkspaceAccess(path);
    const info = await inspectProjectSettings(path).catch(() => ({ digest: "", findings: [] as TrustFinding[] }));
    const ok = await new Promise<boolean>((resolve) =>
      setPendingTrust({ path, kind: "workspace", findings: info.findings, resolve }),
    );
    return ok ? info.digest : null;
  }, []);

  useEffect(() => {
    if (!projectTrust || projectTrust.status === "trusted" || projectTrust.workspace !== workspace) return;
    if (pendingTrust || dismissedTrustRef.current.has(projectTrust.digest)) return;
    const { workspace: path, digest, findings, status } = projectTrust;
    setPendingTrust({
      path,
      kind: "settings",
      status,
      findings,
      resolve: (ok) => {
        if (ok) void trustProjectSettings(path, digest);
        else dismissedTrustRef.current.add(digest);
      },
    });
  }, [projectTrust, workspace, pendingTrust]);

  // A turn waiting to know whether it may load config of its folder, one at a time.
  const trustAsk = useSyncExternalStore(subscribeTrustAsks, trustAsks, trustAsks)[0];
  const shownTrust: PendingTrust | null =
    pendingTrust ??
    (trustAsk
      ? { path: trustAsk.trust.workspace, kind: "settings", status: trustAsk.trust.status, findings: trustAsk.trust.findings, resolve: trustAsk.resolve }
      : null);

  const respondTrust = (ok: boolean) => {
    if (!pendingTrust) {
      trustAsk?.resolve(ok);
      return;
    }
    setPendingTrust((prev) => {
      prev?.resolve(ok);
      return null;
    });
  };

  /** Makes `path` the open folder, asking to trust it first if needed. False when it no
   *  longer exists or the user declined. `chosen` false: it opens for a session or a task of it, so
   *  one the user took off the list stays off. */
  const ensureWorkspaceActive = useCallback(async (path: string, { chosen = true } = {}): Promise<boolean> => {
    if (path === loadWorkspace()) return true;
    if (!(await workspaceExists(path))) {
      setRecentWorkspaces(removeRecentWorkspace(path, { missing: true }));
      return false;
    }
    // Files would close on another folder: an unsaved file there asks first.
    if (!(await leaveViewGuarded("files"))) return false;
    // A session's own folder is Nyxs': there is nothing to trust, nor a project to list.
    if (isScratchFolder(path)) {
      await allowWorkspaceAccess(path);
      if (!(await isWorkspaceTrusted(path))) await trustWorkspace(path, (await inspectProjectSettings(path).catch(() => null))?.digest ?? "");
      setWorkspace(path);
      clearSystemPromptCache();
      return true;
    }
    if (!(await isWorkspaceTrusted(path))) {
      const digest = await confirmTrust(path);
      if (digest === null) return false;
      await trustWorkspace(path, digest);
    }
    await allowWorkspaceAccess(path);
    setWorkspace(path);
    setRecentWorkspaces(chosen ? addRecentWorkspace(path) : noteOpenedWorkspace(path));
    clearSystemPromptCache();
    return true;
  }, [confirmTrust]);

  const openForSession = useCallback((path: string) => ensureWorkspaceActive(path, { chosen: false }), [ensureWorkspaceActive]);

  /** The user started a session in `path`: its folder is on the list, also one they had taken off. */
  const listWorkspace = useCallback((path: string | null | undefined) => {
    const folder = chosenFolder(path);
    if (folder) setRecentWorkspaces((prev) => (prev.some((p) => sameFolder(p, folder)) ? prev : addRecentWorkspace(folder)));
  }, []);

  /** No folder open: the next session starts from scratch. False when the user stays, for an
   *  unsaved file. */
  const leaveWorkspace = useCallback(async (): Promise<boolean> => {
    if (!loadWorkspace()) return true;
    if (!(await leaveViewGuarded("files"))) return false;
    setWorkspace(null);
    saveWorkspace(null);
    clearSystemPromptCache();
    return true;
  }, []);

  /** Makes the folder of a session that starts from scratch and opens it. */
  const openScratch = useCallback(async (): Promise<string | null> => {
    const path = await newScratchFolder();
    return (await ensureWorkspaceActive(path)) ? path : null;
  }, [ensureWorkspaceActive]);

  const pickAndTrustWorkspace = useCallback(async (): Promise<string | null> => {
    let picked: string | null;
    try {
      picked = await pickWorkspace();
    } catch (e) {
      console.error("Couldn't open the folder picker", e);
      return null;
    }
    if (!picked) return null;
    if (picked !== loadWorkspace() && !(await leaveViewGuarded("files"))) return null;

    if (!(await isWorkspaceTrusted(picked))) {
      const digest = await confirmTrust(picked);
      if (digest === null) return null;
      await trustWorkspace(picked, digest);
    }
    const prev = loadWorkspace();
    await allowWorkspaceAccess(picked);
    setWorkspace(picked);
    setRecentWorkspaces(addRecentWorkspace(picked));

    if (prev !== picked) { clearSystemPromptCache(); onSwitchRef.current(); }
    return picked;
  }, [confirmTrust]);

  /** Takes a folder off the list. The open one closes too, for the next on the list or for none:
   *  still open, it was listed again as soon as the window got the focus back. False when the user
   *  stays in it, for an unsaved file. */
  const forgetWorkspace = useCallback(async (path: string): Promise<boolean> => {
    const now = loadWorkspace();
    if (!now || !sameFolder(now, path)) {
      setRecentWorkspaces(removeRecentWorkspace(path));
      return true;
    }
    if (!(await leaveViewGuarded("files"))) return false;
    const rest = removeRecentWorkspace(path);
    setRecentWorkspaces(rest);
    for (const next of rest) if (await ensureWorkspaceActive(next)) return true;
    setWorkspace(null);
    saveWorkspace(null);
    clearSystemPromptCache();
    return true;
  }, [ensureWorkspaceActive]);

  /** Drops a folder from the recent ones; returns whether it was the open folder (now closed). */
  const closeWorkspace = useCallback((path: string): boolean => {
    if (path !== workspace) {
      setRecentWorkspaces(removeRecentWorkspace(path));
      return false;
    }
    // Closing the open folder closes Files too: an unsaved file there asks first, and the folder
    // stays open when the user keeps it.
    closeViewGuarded("files", () => {
      setRecentWorkspaces(removeRecentWorkspace(path));
      setWorkspace(null);
      saveWorkspace(null);
    });
    return true;
  }, [workspace]);

  useEffect(() => {
    if (!workspace || isScratchFolder(workspace)) return;
    let alive = true;
    (async () => {
      if (!(await isWorkspaceTrusted(workspace))) return;
      if ((await getOnboardingSeenCount(workspace)) >= ONBOARDING_MAX_SHOWS) return;
      const memory = await loadProjectMemory(workspace);
      if (memory.trim()) return;
      if (!alive) return;
      setPendingOnboarding({ name: workspaceName(workspace) });
      await markOnboardingSeen(workspace);
    })();
    return () => { alive = false; };
  }, [workspace]);

  // Folders deleted or moved since they were opened leave the recent list, checked at start
  // and whenever the window regains focus.
  useEffect(() => {
    let alive = true;
    const check = async () => {
      const ws = chosenFolder(loadWorkspace());
      if (ws) setRecentWorkspaces((prev) => (prev.some((p) => sameFolder(p, ws)) ? prev : noteOpenedWorkspace(ws)));

      const recents = loadRecentWorkspaces();
      const checks = await Promise.all(recents.map(async (p) => [p, await workspaceExists(p)] as const));
      if (!alive) return;
      const missing = checks.filter(([, ok]) => !ok).map(([p]) => p);
      if (missing.length) {
        let next = loadRecentWorkspaces();
        for (const p of missing) next = removeRecentWorkspace(p, { missing: true });
        setRecentWorkspaces(next);
        if (ws && missing.includes(ws)) {
          setWorkspace(null);
          saveWorkspace(null);
        }
      }
    };
    void check();
    window.addEventListener("focus", check);
    return () => { alive = false; window.removeEventListener("focus", check); };
  }, []);

  const createProjectMemory = useCallback(async () => {
    if (!workspace) return;
    const root = workspace.replace(/[\\/]+$/, "");
    const name = workspaceName(workspace);
    const starter =
      `# ${name}\n\n` +
      `## Overview\n<!-- What this project is and what it does. -->\n\n` +
      `## Conventions\n<!-- Code style, patterns and naming the agent should follow. -->\n\n` +
      `## Notes\n<!-- Anything else the agent should remember across sessions. -->\n`;
    try {
      await invoke("agent_write_file", { path: `${root}/NYXS.md`, content: starter });
      await dismissOnboarding(workspace);
    } catch (e) {
      console.error("Couldn't create NYXS.md", e);
    }
    setPendingOnboarding(null);
  }, [workspace]);
  const dismissProjectOnboarding = useCallback(() => setPendingOnboarding(null), []);

  return {
    workspace,
    recentWorkspaces,
    ensureWorkspaceActive,
    openForSession,
    listWorkspace,
    pickAndTrustWorkspace,
    closeWorkspace,
    forgetWorkspace,
    pendingTrust: shownTrust,
    respondTrust,
    leaveWorkspace,
    openScratch,
    pendingOnboarding,
    createProjectMemory,
    dismissProjectOnboarding,
  };
}
