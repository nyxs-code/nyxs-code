import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { Chat, SessionRepo } from "@/lib/chatStore";
import type { SessionSummary } from "@/lib/sessionStorage";
import { allowWorkspaceAccess } from "@/lib/workspace";
import { createSessionWorktree, removeSessionWorktree } from "@/lib/worktree";

/** An archived session's worktree goes once it has been archived this long. */
const ARCHIVED_WORKTREE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Keeps sessions' worktrees in place: the open session's is made again on its branch if it was
 *  deleted (or Settings moved worktrees elsewhere), and the files panel may read it; archived
 *  sessions' worktrees are removed after 30 days. Their branches always stay. */
export function useSessionWorktrees({
  activeChat,
  workspace,
  archivedSessions,
  setChats,
}: {
  activeChat: Chat | null;
  workspace: string | null;
  archivedSessions: SessionSummary[];
  setChats: Dispatch<SetStateAction<Chat[]>>;
}) {
  const id = activeChat?.id;
  const root = activeChat?.workspace ?? workspace;
  const branch = activeChat?.worktree?.branch;
  const path = activeChat?.worktree?.path;
  useEffect(() => {
    if (!id || !root || !branch) return;
    let alive = true;
    void createSessionWorktree(root, id, branch)
      .then(async (wt) => {
        await allowWorkspaceAccess(wt.path);
        if (alive && wt.path !== path) {
          setChats((prev) => prev.map((c) => (c.id === id ? { ...c, worktree: { path: wt.path, branch } } : c)));
        }
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [id, root, branch, path, setChats]);

  // The same for the other repositories it works with (one brought from the cloud).
  const others = JSON.stringify((activeChat?.repos ?? []).filter((r) => r.branch));
  useEffect(() => {
    if (!id) return;
    for (const r of JSON.parse(others) as SessionRepo[]) {
      void createSessionWorktree(r.workspace, id, r.branch)
        .then((wt) => allowWorkspaceAccess(wt.path))
        .catch(() => undefined);
    }
  }, [id, others]);

  const cleaned = useRef(new Set<string>());
  useEffect(() => {
    const now = Date.now();
    for (const s of archivedSessions) {
      if (!s.archivedAt || now - s.archivedAt < ARCHIVED_WORKTREE_TTL_MS) continue;
      const own = { workspace: s.workspace ?? workspace, path: s.worktree?.path };
      for (const { workspace: ws, path: wt } of [own, ...(s.repos ?? []).filter((r) => r.branch)]) {
        if (!ws || !wt || cleaned.current.has(wt)) continue;
        cleaned.current.add(wt);
        void removeSessionWorktree(ws, wt, true).catch(() => undefined);
      }
    }
  }, [archivedSessions, workspace]);
}
