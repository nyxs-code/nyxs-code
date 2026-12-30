import { GitBar } from "@/components/GitBar";
import type { SessionRepo } from "@/lib/chatStore";
import { repoKey } from "@/lib/cloud/repoKey";
import { setDiffRepo } from "@/lib/diffRepo";
import { parseRemote } from "@/lib/remote";

const nameOf = (url: string) => repoKey(url).split("/").at(-1) || url;

/** The Git bar of a session, or one for each repository it works with that has something to show. */
export function SessionGitBars({ sessionId, dir, sessionWorkspace, name, repos, working, openReview, createPr }: {
  sessionId: string;
  /** Where the session works. */
  dir: string | null;
  /** The folder it is saved under. */
  sessionWorkspace: string | null;
  /** Its own repository, as it is called when there are more. */
  name: string;
  repos: readonly SessionRepo[];
  working: boolean;
  openReview: () => void;
  /** `folder`: of another repository. */
  createPr: (folder?: string) => void;
}) {
  const review = (repo: SessionRepo | null) => () => {
    if (dir) setDiffRepo(dir, repo && { dir: repo.path, name: nameOf(repo.url) });
    openReview();
  };
  return (
    <>
      <GitBar
        key={`${dir ?? ""}\n${sessionId}`}
        workspace={dir}
        sessionId={sessionId}
        sessionWorkspace={sessionWorkspace}
        disabled={working}
        onOpenChanges={review(null)}
        onCreatePr={() => createPr()}
        {...(repos.length ? { name, others: repos.map((r) => r.url) } : {})}
      />
      {repos.map((r) => (
        <GitBar
          key={`${r.path}\n${sessionId}`}
          workspace={r.path}
          sessionId={sessionId}
          sessionWorkspace={sessionWorkspace}
          disabled={working}
          onOpenChanges={review(r)}
          onCreatePr={() => createPr(parseRemote(r.path)?.path ?? r.path)}
          name={nameOf(r.url)}
          repo={r.url}
        />
      ))}
    </>
  );
}
