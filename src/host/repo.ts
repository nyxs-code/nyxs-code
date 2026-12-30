// Where a cloud session works: its repositories, cloned once per computer in `~/projects/<name>`, and a
// worktree of its own in each. Nothing here pushes or opens pull requests: that is the user's or the agent's.
import { CloudGitError, GIT_AUTH, tauriExec, type CloudExec, type ExecResult } from "@/cloudWorkerGit";
import { invoke } from "@/lib/ipc";
import type { SessionRepo } from "@/lib/chatStore";
import { createSessionWorktree } from "@/lib/worktree";
import { allowWorkspaceAccess } from "@/lib/workspace";
import type { Place } from "./journal";
import type { SessionStart } from "./protocol";

const CLONE_TIMEOUT_MS = 30 * 60_000;
const NETWORK_TIMEOUT_MS = 5 * 60_000;
const AUTHOR = { name: "Nyxs", email: "noreply@nyxs.dev" };
const MAX_NAMES = 20;

/** The computer's folders (src-tauri/src/host.rs) and git; swapped in tests. */
export interface RepoDeps {
  exec: CloudExec;
  /** An empty folder to clone into, outside of sight until the clone is whole. */
  scratch: (session: string) => Promise<string>;
  /** Moves it to `~/projects/<name>`. Null when there is something there already. */
  adopt: (session: string, name: string) => Promise<string | null>;
  /** `~/projects/<name>`, made with `create`. */
  folder: (name: string, create: boolean) => Promise<string>;
  worktree: (workspace: string, session: string, branch: string, base: string) => Promise<{ path: string; branch: string }>;
  /** Takes to a new worktree what the folder has without a commit, and answers how many files. */
  seed: (workspace: string, path: string, session: string) => Promise<number>;
  allow: (path: string) => Promise<void>;
}

export const tauriRepoDeps: RepoDeps = {
  exec: tauriExec,
  scratch: (session) => invoke<string>("nyxs_host_clone_dir", { session }),
  adopt: (session, name) => invoke<string | null>("nyxs_host_clone_done", { session, name }),
  folder: (name, create) => invoke<string>("nyxs_host_project_dir", { name, create }),
  worktree: (workspace, session, branch, base) => createSessionWorktree(workspace, session, branch, base === "HEAD" ? undefined : base), // a base is a branch's name
  seed: (workspace, path, id) => invoke<number>("nyxs_host_seed_worktree", { workspace, path, id }),
  allow: allowWorkspaceAccess,
};

/** A plain folder name out of what may be a title in any language. */
export function folderName(text: string): string {
  const plain = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return plain.slice(0, 40).replace(/[-.]+$/, "") || "project";
}

/** The same repository, whatever way its address was written. */
export function repoKey(url: string): string {
  return url
    .trim()
    .replace(/^[a-z+]+:\/\/(?:[^@/]*@)?/i, "")
    .replace(/^[^@/]+@([^:/]+):/, "$1/")
    .replace(/\.git\/?$|\/+$/g, "")
    .toLowerCase();
}

function names(url: string): string[] {
  const parts = repoKey(url).split("/");
  const name = folderName(parts.at(-1) ?? "");
  const owned = parts.length > 2 ? folderName(`${parts.at(-2)}-${parts.at(-1)}`) : name;
  return [name, ...(owned === name ? [] : [owned]), ...Array.from({ length: MAX_NAMES }, (_, i) => `${owned}-${i + 2}`)];
}

function fail(what: string, r: ExecResult): never {
  const why = (r.stderr || r.stdout).trim().split("\n").slice(-6).join("\n");
  throw new CloudGitError(`${what}${r.timed_out ? " (timed out)" : ""}: ${why || `exit ${r.code}`}`);
}

/** One at a time for each repository: two sessions that start together would clone it twice. */
const cloning = new Map<string, Promise<unknown>>();
function inLine<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (cloning.get(key) ?? Promise.resolve()).then(fn, fn);
  const settled = next.catch(() => undefined);
  cloning.set(key, settled);
  void settled.then(() => cloning.get(key) === settled && cloning.delete(key));
  return next;
}

/** The repository's folder in this computer, cloned if it isn't here. */
async function cloned(session: string, url: string, deps: RepoDeps, signal: AbortSignal): Promise<string> {
  const { exec } = deps;
  const candidates = names(url);
  for (const name of candidates) {
    const dir = await deps.folder(name, false);
    const remote = await exec("git", ["-C", dir, "remote", "get-url", "origin"], await deps.folder("", false));
    if (remote.code !== 0 || repoKey(remote.stdout) !== repoKey(url)) continue;
    // Without network the session starts from what there is.
    await exec("git", [...GIT_AUTH, "fetch", "--prune", "origin"], dir, NETWORK_TIMEOUT_MS);
    return dir;
  }
  signal.throwIfAborted();
  const scratch = await deps.scratch(session);
  const clone = await exec("git", [...GIT_AUTH, "clone", "--", url, scratch], await deps.folder("", false), CLONE_TIMEOUT_MS);
  if (clone.code !== 0) fail("Couldn't clone the repository", clone);
  signal.throwIfAborted();
  for (const name of candidates) {
    const dir = await deps.adopt(session, name);
    if (dir) return dir;
  }
  throw new CloudGitError(`There is no free folder for ${candidates[0]} in ~/projects.`);
}

/** Commits are the user's, as on their computer; without a name they would fail. */
async function author(dir: string, start: SessionStart, exec: CloudExec): Promise<void> {
  const git = start.settings?.git as { name?: unknown; email?: unknown } | undefined;
  for (const key of ["name", "email"] as const) {
    const wanted = typeof git?.[key] === "string" && git[key].trim() ? git[key].trim() : null;
    const has = (await exec("git", ["config", `user.${key}`], dir)).stdout.trim();
    if (wanted ? has !== wanted : !has) await exec("git", ["config", `user.${key}`, wanted ?? AUTHOR[key]], dir);
  }
}

/** Where the session's own commits begin, for when it leaves (worktree/handoff.rs). Noted once: made
 *  again, the worktree has its commits by now. */
async function noteStart({ path, branch }: { path: string; branch: string }, exec: CloudExec): Promise<void> {
  await exec("git", ["update-ref", `refs/nyxs/start/${branch}`, "HEAD", ""], path);
}

/** A folder that is in this computer already: the session works in a worktree of it when it can. */
async function folderPlace(session: string, folder: string, start: SessionStart, deps: RepoDeps): Promise<Place> {
  const { exec } = deps;
  const projects = await deps.folder("", false);
  const home = projects.replace(/[\\/][^\\/]+[\\/]?$/, "");
  const inside = /^[\\/]/.test(folder.slice(home.length)) && folder.startsWith(home) && !folder.split(/[\\/]/).includes("..");
  if (!inside) throw new CloudGitError(`The session can only work in a folder of ${home}.`);
  const git = (...args: string[]) => exec("git", ["-C", folder, ...args], projects);
  const head = await git("rev-parse", "--verify", "--quiet", "HEAD");
  if (/cannot change to/i.test(head.stderr)) throw new CloudGitError(`The folder ${folder} isn't in the cloud computer any more.`);
  await deps.allow(folder);
  if (head.code !== 0) return { workspace: folder };
  await author(folder, start, exec);
  const worktree = await deps.worktree(folder, session, start.branch || `nyxs/${session}`, "HEAD");
  await noteStart(worktree, exec);
  const brought = await deps.seed(folder, worktree.path, session);
  await deps.allow(worktree.path);
  const names = (await git("remote")).stdout.split(/\s+/).filter(Boolean);
  const url = names.length ? (await git("remote", "get-url", names.includes("origin") ? "origin" : names[0])).stdout.trim() : "";
  // Everybody sees it: without the token that some addresses have in them.
  const remote = url.replace(/^(https?:\/\/)[^@/]*@/i, "$1");
  return { workspace: folder, worktree: { ...worktree, ...(remote ? { remote } : {}), ...(brought ? { brought } : {}) } };
}

export async function placeFor(session: string, start: SessionStart, signal: AbortSignal, deps: RepoDeps = tauriRepoDeps): Promise<Place> {
  if (!start.repo?.url) {
    const folder = start.settings?.folder;
    if (typeof folder === "string" && folder) return folderPlace(session, folder, start, deps);
    const workspace = await deps.folder(folderName(start.title || session), true);
    await deps.allow(workspace);
    return { workspace };
  }
  return repoPlace(session, start.repo, start, signal, deps);
}

/** The other repositories the session works with. One that can't be had doesn't keep the session from
 *  working in the rest: it is left out, with why. */
export async function morePlaces(
  session: string,
  wanted: NonNullable<SessionStart["repos"]>,
  start: SessionStart,
  signal: AbortSignal,
  deps: RepoDeps = tauriRepoDeps,
): Promise<{ repos: SessionRepo[]; failed: { url: string; why: string }[] }> {
  const repos: SessionRepo[] = [];
  const failed: { url: string; why: string }[] = [];
  // One after another: a session has only one folder to clone into.
  for (const repo of wanted) {
    signal.throwIfAborted();
    try {
      const { workspace, worktree } = await repoPlace(session, repo, start, signal, deps);
      repos.push({ url: repo.url, workspace, path: worktree?.path ?? workspace, ...(worktree ? { branch: worktree.branch } : {}) });
    } catch (err) {
      signal.throwIfAborted();
      failed.push({ url: repo.url, why: err instanceof Error ? err.message : String(err) });
    }
  }
  return { repos, failed };
}

async function repoPlace(session: string, repo: NonNullable<SessionStart["repo"]>, start: SessionStart, signal: AbortSignal, deps: RepoDeps): Promise<Place> {
  const { exec } = deps;
  const { url, branch: wanted } = repo;
  const workspace = await inLine(repoKey(url), () => cloned(session, url, deps, signal));
  await deps.allow(workspace);
  await author(workspace, start, exec);
  signal.throwIfAborted();
  // An empty repository has nothing to make a worktree from: it starts in the folder itself.
  if ((await exec("git", ["rev-parse", "--verify", "--quiet", "HEAD"], workspace)).code !== 0) return { workspace };
  const base = wanted ? `origin/${wanted}` : "origin/HEAD";
  const there = await exec("git", ["rev-parse", "--verify", "--quiet", `${base}^{commit}`], workspace);
  if (there.code !== 0 && wanted) throw new CloudGitError(`The repository has no branch ${wanted}.`);
  const worktree = await deps.worktree(workspace, session, start.branch || `nyxs/${session}`, there.code === 0 ? base : "HEAD");
  await noteStart(worktree, exec);
  await deps.allow(worktree.path);
  return { workspace, worktree };
}
