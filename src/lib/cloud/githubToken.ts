import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

const http = tauriFetch as unknown as typeof fetch;

// The token of the user's own that the cloud signs in to GitHub with: which repository it's wanted
// for, the GitHub page that makes it, and whether one that was pasted can do what it's for.

/** `owner/name` of a GitHub repository's address. */
export function repoOf(url: string | null | undefined): { owner: string; name: string } | null {
  const m = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url ?? "");
  return m ? { owner: m[1], name: m[2] } : null;
}

let wanted: string | null = null;

/** The repository the cloud couldn't get into, for the token that is asked for next. */
export function askTokenFor(url: string | null | undefined): void {
  wanted = repoOf(url) ? url! : null;
}

export const tokenRepo = (): string | null => wanted;

/** GitHub's form for a new token, with what the cloud does there selected: push branches
 *  (`contents`) and open pull requests. Made for the repository's owner: by default it would be the
 *  user's own account, and such a token can't reach an organization's repositories. */
export function newTokenUrl(repoUrl?: string | null): string {
  const owner = repoOf(repoUrl)?.owner;
  return `https://github.com/settings/personal-access-tokens/new?name=Nyxs+Cloud${owner ? `&target_name=${encodeURIComponent(owner)}` : ""}&contents=write&pull_requests=write`;
}

/** A token GitHub turned down, and why, in words to show. */
export class TokenRejected extends Error {}

export type TokenProblem = "invalid" | "noAccess" | "noPush";

/** What's wrong with a token for `repoUrl`, if anything. Null when GitHub didn't answer: nothing is
 *  said then, and the token is kept. */
export async function tokenProblem(token: string, repoUrl?: string | null): Promise<TokenProblem | "ok" | null> {
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  try {
    const me = await http("https://api.github.com/user", { headers });
    void me.body?.cancel().catch(() => undefined);
    if (me.status === 401) return "invalid";
    if (!me.ok) return null;
    const repo = repoOf(repoUrl);
    if (!repo) return "ok";
    const res = await http(`https://api.github.com/repos/${repo.owner}/${repo.name}`, { headers });
    if (res.status === 403 || res.status === 404) {
      void res.body?.cancel().catch(() => undefined);
      return "noAccess";
    }
    if (!res.ok) return null;
    const data = (await res.json()) as { permissions?: { push?: boolean } };
    return data.permissions?.push === false ? "noPush" : "ok";
  } catch {
    return null;
  }
}
