import type { Chat } from "@/lib/chatStore";
import type { SessionSummary } from "@/lib/sessionStorage";
import { CLOUD_HOST, remoteUri } from "@/lib/remote";
import type { CloudOpenSession } from "./cloudSessions";
import type { CloudSessionRow } from "./cloudSessionsApi";
import { repoKey } from "./repoKey";

// A session in the cloud as the parts of the app that draw local ones take it. These copies are
// only to look at: they never go into the chats' store nor into a session file.

/** The user's home in their computer in the cloud. */
const CLOUD_HOME = "/home/nyxs";
const cloudUri = (path: string) => remoteUri(CLOUD_HOST, path);
/** The folder it was started in, if it was in one that its computer already had. */
const folderOfRow = (row: CloudSessionRow | undefined) => (row?.folder?.startsWith("/") ? cloudUri(row.folder) : undefined);

export function cloudChatOf({ id, view, row }: CloudOpenSession): Chat {
  const { seq: _seq, status: _status, detail: _detail, preview: _preview, question: _question, side: _side, context: _context, worktree, repos, ...shown } = view;
  const at = worktree && cloudUri(worktree.path);
  return {
    ...shown,
    id,
    // The list's: the user may have renamed it.
    title: row?.title || view.title,
    model: view.model ?? row?.model?.id,
    workspace: at ?? folderOfRow(row) ?? cloudUri(CLOUD_HOME),
    ...(at ? { worktree: { path: at, branch: worktree.branch } } : {}),
    ...(repos?.length ? { repos: repos.map((r) => ({ ...r, workspace: cloudUri(r.workspace), path: cloudUri(r.path) })) } : {}),
  };
}

/** One that is being opened: its conversation is on its way. */
export function cloudStubOf(id: string, row: CloudSessionRow | undefined): Chat {
  return { id, title: row?.title ?? "", messages: [], workspace: folderOfRow(row) ?? cloudUri(CLOUD_HOME), ...(row?.model ? { model: row.model.id } : {}) };
}

const repoName = (url: string) => repoKey(url).split("/").at(-1) || url;

/** A row of Recents, listed under the folder it works in: the one of its computer it was started in, or
 *  this PC's of its repository (`folderOf`). */
export function cloudSummaryOf(row: CloudSessionRow, folderOf: (key: string) => string | undefined): SessionSummary {
  const key = row.repo ? repoKey(row.repo.url) : null;
  const workspace = key ? folderOf(key) : folderOfRow(row);
  return {
    id: row.id,
    title: row.title,
    createdAt: Date.parse(row.createdAt),
    modifiedAt: Date.parse(row.updatedAt),
    messageCount: Math.max(1, row.lastSeq),
    archived: row.archived,
    cloud: { ...(row.repo && !workspace ? { project: { key: key!, name: repoName(row.repo.url), url: row.repo.url } } : {}), ...(row.readOnly === "moved" ? { gone: true } : {}) },
    ...(workspace ? { workspace } : {}),
  };
}
