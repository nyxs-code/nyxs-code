import { useEffect, useState } from "react";
import { listGithubRepos, searchGithubRepos, type GithubRepo } from "@/lib/githubAuth";
import { useTranslations } from "@/lib/i18n";

/** The repositories the user can reach that match `query`, most recently updated first: the first
 *  hundred at once, and past them what GitHub's search finds after a pause in the typing. Nothing is
 *  asked of GitHub until `enabled`. */
export function useGithubRepos(query: string, enabled = true): { repos: GithubRepo[]; loading: boolean; partial: boolean; error: string } {
  const t = useTranslations().github;
  const [list, setList] = useState<{ repos: GithubRepo[]; partial: boolean } | null>(null);
  const [found, setFound] = useState<GithubRepo[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void listGithubRepos()
      .then((r) => { if (alive) setList(r); })
      .catch((e) => { if (alive) setError(t.failed.replace("{error}", e instanceof Error ? e.message : String(e))); });
    return () => { alive = false; };
  }, [t, enabled]);

  const q = query.trim().toLowerCase();
  useEffect(() => {
    if (!q || !list?.partial) return;
    let alive = true;
    const timer = setTimeout(() => {
      void searchGithubRepos(q).then((r) => { if (alive) setFound(r); }).catch(() => undefined);
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [q, list?.partial]);

  const local = (list?.repos ?? []).filter((r) => !q || r.fullName.toLowerCase().includes(q));
  // A search for an earlier query, or with everything already listed, doesn't count.
  const searched = q && list?.partial ? (found ?? []) : [];
  const repos = [...local, ...searched.filter((r) => !local.some((l) => l.fullName === r.fullName))];
  return { repos, loading: enabled && !list && !error, partial: !!list?.partial, error };
}
