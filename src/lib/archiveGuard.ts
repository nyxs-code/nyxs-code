import { defaultBaseRef } from "@/lib/gitBase";
import { runGit } from "@/lib/gitErrors";
import { sessionTrackedFiles } from "@/lib/sessionStorage";

/** `git status --porcelain=v1 -z`: "XY path\0", plus the old path after a rename or copy. */
export function parsePorcelainZ(out: string): string[] {
  return porcelainEntries(out).map((e) => e.path);
}

/** Each changed path of `git status --porcelain=v1 -z` and whether the change deletes it. */
function porcelainEntries(out: string): { path: string; deleted: boolean }[] {
  const parts = out.split("\0");
  const entries: { path: string; deleted: boolean }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    entries.push({ path: entry.slice(3), deleted: entry[0] === "D" || entry[1] === "D" });
    if (entry[0] === "R" || entry[0] === "C") i++;
  }
  return entries;
}

/** `git ls-tree -r -z <ref> -- …`: "mode type hash\tpath\0" → path → blob hash. */
export function parseLsTreeZ(out: string): Map<string, string> {
  const blobs = new Map<string, string>();
  for (const line of out.split("\0")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const [, type, hash] = line.slice(0, tab).split(" ");
    if (type === "blob" && hash) blobs.set(line.slice(tab + 1), hash);
  }
  return blobs;
}

/** The repository's folder, and the remote branches work is pushed to: the branch's upstream and
 *  the remote's default branch. */
async function pushTargets(cwd: string): Promise<{ root: string; refs: string[] }> {
  const [own, base] = await Promise.all([
    // Without an upstream git fails, having said the folder already.
    runGit(cwd, ["rev-parse", "--show-toplevel", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).catch(() => null),
    defaultBaseRef(cwd).catch(() => null),
  ]);
  const [root = "", upstream = ""] = (own?.stdout ?? "").split("\n").map((l) => l.trim());
  const refs = new Set<string>();
  if (own?.code === 0 && upstream) refs.add(upstream);
  // Without a remote it is a local branch, which says nothing of what was pushed.
  if (base?.startsWith("origin/")) refs.add(base);
  return { root, refs: [...refs] };
}

/** The content each path has in the folder; null when git couldn't tell them all. */
async function localBlobs(root: string, paths: string[]): Promise<Map<string, string> | null> {
  const blobs = new Map<string, string>();
  for (let i = 0; i < paths.length; i += 100) {
    const chunk = paths.slice(i, i + 100);
    const res = await runGit(root, ["hash-object", "--", ...chunk]).catch(() => null);
    const hashes = res?.code === 0 ? res.stdout.split(/\r?\n/).filter(Boolean) : [];
    if (hashes.length !== chunk.length) return null;
    chunk.forEach((p, j) => blobs.set(p, hashes[j]));
  }
  return blobs;
}

/** The content each path has in `ref`; null when git couldn't tell. */
async function remoteBlobs(root: string, ref: string, paths: string[]): Promise<Map<string, string> | null> {
  const blobs = new Map<string, string>();
  for (let i = 0; i < paths.length; i += 100) {
    const res = await runGit(root, ["ls-tree", "-r", "-z", ref, "--", ...paths.slice(i, i + 100)]).catch(() => null);
    if (!res || res.code !== 0) return null;
    for (const [p, h] of parseLsTreeZ(res.stdout)) blobs.set(p, h);
  }
  return blobs;
}

/**
 * The changed files whose content isn't on a remote branch yet. A file left modified in this
 * folder after the same change reached the remote some other way (a PR made from another folder
 * or worktree, then merged) has nothing left to push: warning about it contradicted the agent,
 * which had checked that everything was up. Paths are relative to the repo root, as porcelain
 * gives them. On any doubt the file counts as not pushed.
 */
async function notPushed(cwd: string, entries: { path: string; deleted: boolean }[]): Promise<string[]> {
  const paths = entries.map((e) => e.path);
  if (!entries.length) return paths;
  const { root, refs } = await pushTargets(cwd);
  if (!root || !refs.length) return paths;
  const [local, ...remotes] = await Promise.all([
    localBlobs(root, entries.filter((e) => !e.deleted).map((e) => e.path)),
    ...refs.map((ref) => remoteBlobs(root, ref, paths)),
  ]);
  if (!local) return paths;
  let left = entries;
  for (const remote of remotes) {
    if (!remote) break;
    left = left.filter((e) => (e.deleted ? remote.has(e.path) : remote.get(e.path) !== local.get(e.path)));
    if (!left.length) break;
  }
  return left.map((e) => e.path);
}

/** The first few files, for a warning that names them. */
export function shortFileList(files: string[]): string {
  return files.slice(0, 5).join(", ") + (files.length > 5 ? ", …" : "");
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** A session's own worktree is all its work: any uncommitted change there counts. */
export async function uncommittedWorktreeFiles(worktreePath: string): Promise<string[]> {
  const res = await runGit(worktreePath, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]).catch(() => null);
  return res && res.code === 0 ? notPushed(worktreePath, porcelainEntries(res.stdout)) : [];
}

/** The files this session edited that still have changes git hasn't committed, relative to the
 *  repo, to warn before archiving a session with uncommitted work. In
 *  Nyxs a session shares the project folder, so only its own files count, not the whole tree.
 *  Nothing when the folder isn't a git repo or git can't be asked. */
export async function uncommittedSessionFiles(workspace: string, sessionId: string, known: string[] = []): Promise<string[]> {
  const root = norm(workspace);
  const files = [...new Set([...known, ...(await sessionTrackedFiles(workspace, sessionId))])]
    // git refuses the whole command for a path outside the repository.
    .filter((f) => norm(f).startsWith(`${root}/`));
  if (!files.length) return [];
  const dirty = new Map<string, { path: string; deleted: boolean }>();
  for (let i = 0; i < files.length; i += 100) {
    const res = await runGit(workspace, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ...files.slice(i, i + 100)]).catch(() => null);
    if (!res || res.code !== 0) return [];
    for (const e of porcelainEntries(res.stdout)) dirty.set(e.path, e);
  }
  return notPushed(workspace, [...dirty.values()]);
}
