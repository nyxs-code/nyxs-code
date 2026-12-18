import { classifyGitFailure, runGit, untrustedRepoContext } from "./gitErrors";
import { loadSkills, loadProjectMemory, loadProjectMemoryBundle, loadClaudeMemory, type MemoryFileInfo } from "./skills";
import { loadAgentFiles } from "./agentFiles";
import { loadPluginComponents } from "./plugins/pluginLoader";
import { changeMayTouch, subscribeGitChange, subscribeSourceChange } from "./fsWatch";
import { staleBranchFinding, formatRecoveryHint } from "./recovery";

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const GIT_CONTEXT_TTL_MS = 20_000;
const PREFLIGHT_TTL_MS = 60_000;

export interface PreflightBundle {
  skills: Awaited<ReturnType<typeof loadSkills>>;
  plugins: Awaited<ReturnType<typeof loadPluginComponents>> | null;
  agents: Awaited<ReturnType<typeof loadAgentFiles>>;
  memory: string;
  /** Claude Code's memory index for this project, so other providers follow it too. */
  claudeMemory: string;
  /** Each file that makes up `memory`, with its size, for the context panel. */
  memoryFiles: MemoryFileInfo[];
}

export const EMPTY_PREFLIGHT: PreflightBundle = {
  skills: [],
  plugins: null,
  agents: [],
  memory: "",
  claudeMemory: "",
  memoryFiles: [],
};

const gitContextCache = new Map<string, { value: string; at: number }>();
const preflightCache = new Map<string, { value: PreflightBundle; at: number }>();
const nyxsMemoryCache = new Map<string, { value: string; at: number }>();

/** How many projects' caches are kept fresh by a watcher: the one on screen and a few chats
 *  working in the background, without one watcher per project ever opened. */
const MAX_WATCHED = 4;
/** The watched projects, the most recently used last, with what stops each watch. */
const watched = new Map<string, () => void>();

/** What every agent is told before the project's own instructions, whichever runs the turn: where it
 *  is, when that isn't the user's computer. */
let placeNote = "";
export const setPlaceNote = (note: string) => {
  placeNote = note;
};
const withPlaceNote = (memory: string) => [placeNote, memory].filter(Boolean).join("\n\n");

function forget(workspace: string): void {
  gitContextCache.delete(workspace);
  preflightCache.delete(workspace);
  nyxsMemoryCache.delete(workspace);
}

/** A path the preflight reads from the project: its skills and agents (in `.nyxs/` or `.claude/`)
 *  and its instructions (NYXS.md, NYXS.local.md, AGENTS.md, CLAUDE.md). */
export function isProjectConfigPath(path: string): boolean {
  return /(^|\/)\.(nyxs|claude)\//i.test(path) || /(^|\/)(NYXS(\.local)?|AGENTS|CLAUDE(\.local)?)\.md$/i.test(path);
}

/** Keeps the project's caches until what they read changes: git's summary on a change to the
 *  project's files or repository, the skills, agents and instructions on a change to theirs. Any
 *  file change used to throw all of them away, so while an agent wrote code every turn read the
 *  skills, agents and memory again before its request. Changes in folders git ignores (a build's)
 *  reach neither. A project that falls out of the watched ones loses its caches too: nothing would
 *  tell them apart from the files any more. */
function watchWorkspaceInvalidation(workspace: string): void {
  if (!isTauri) return;
  const off = watched.get(workspace);
  watched.delete(workspace);
  watched.set(workspace, off ?? watchWorkspace(workspace));
  for (const [oldest, stop] of watched) {
    if (watched.size <= MAX_WATCHED) break;
    watched.delete(oldest);
    stop();
    forget(oldest);
  }
}

function watchWorkspace(workspace: string): () => void {
  const offSource = subscribeSourceChange(workspace, (change) => {
    gitContextCache.delete(workspace);
    if (changeMayTouch(change, isProjectConfigPath)) {
      preflightCache.delete(workspace);
      nyxsMemoryCache.delete(workspace);
    }
  });
  const offGit = subscribeGitChange(workspace, () => gitContextCache.delete(workspace));
  return () => {
    offSource();
    offGit();
  };
}

export function clearPreflightCache(): void {
  preflightCache.clear();
  nyxsMemoryCache.clear();
}

/** The branch as the summary names it, and how many commits its upstream has that it doesn't. */
interface BranchSummary {
  branch: string;
  behind: number;
}

/** The `## …` line of `git status --short --branch`. Null when it can't be told for sure, as with a
 *  git that speaks another language: it translates the words around the names. */
export function parseBranchLine(line: string): BranchSummary | null {
  if (line === "## HEAD (no branch)") return { branch: "HEAD", behind: 0 };
  const unborn = /^## No commits yet on (\S+?)(?:\.\.\.\S+(?: \[[^\]]*\])?)?$/.exec(line);
  if (unborn) return { branch: `${unborn[1]} (no commits yet)`, behind: 0 };
  const on = /^## (?!HEAD)(\S+?)(?:\.\.\.\S+(?: \[(?:gone|ahead \d+|(?:ahead \d+, )?behind (\d+))\])?)?$/.exec(line);
  return on ? { branch: on[1], behind: Number(on[2] ?? 0) } : null;
}

type Git = (args: string[]) => ReturnType<typeof runGit>;

/** The same asked one question at a time, for when the status can't tell. A string is the whole
 *  summary: the folder isn't a repository, or git refuses to work in it. */
async function askBranch(run: Git): Promise<BranchSummary | string> {
  const [branchRes, behindRes] = await Promise.all([run(["rev-parse", "--abbrev-ref", "HEAD"]), run(["rev-list", "--count", "HEAD..@{u}"])]);
  if (branchRes.code === 0) {
    const behind = behindRes.code === 0 ? parseInt(behindRes.stdout.trim(), 10) : 0;
    return { branch: branchRes.stdout.trim(), behind: Number.isFinite(behind) ? behind : 0 };
  }
  const failure = classifyGitFailure(branchRes.stderr);
  if (failure.kind === "untrusted") return untrustedRepoContext(failure.path);
  if (failure.kind !== "no-commits") return "";
  const sym = await run(["symbolic-ref", "--short", "HEAD"]);
  return sym.code === 0 ? { branch: `${sym.stdout.trim()} (no commits yet)`, behind: 0 } : "";
}

/** The repository as every turn describes it to the agent. */
export async function gatherGitContext(workspace: string): Promise<string> {
  try {
    const run: Git = (args) => runGit(workspace, ["--no-optional-locks", ...args], 10_000);
    const [statusRes, logRes] = await Promise.all([
      // Not --porcelain: its paths start at the repository, and the agent works from this folder.
      // The settings are the user's that would change the branch line.
      run(["-c", "color.status=false", "-c", "status.aheadBehind=true", "status", "--short", "--branch"]),
      run(["log", "-5", "--pretty=format:%h %s"]),
    ]);
    let status = statusRes.stdout;
    let head: BranchSummary | string | null = null;
    if (statusRes.code === 0 && status.startsWith("## ")) {
      const end = status.indexOf("\n");
      head = parseBranchLine((end < 0 ? status : status.slice(0, end)).trimEnd());
      status = end < 0 ? "" : status.slice(end + 1);
    } else if (statusRes.code !== 0) {
      const failure = classifyGitFailure(statusRes.stderr);
      if (failure.kind === "untrusted") head = untrustedRepoContext(failure.path);
      else if (failure.kind === "not-repo") head = "";
    }
    head ??= await askBranch(run);
    if (typeof head === "string" || !head.branch) return typeof head === "string" ? head : "";
    status = status.trim();
    const log = logRes.stdout.trim();
    const parts = [`Branch: ${head.branch}`];
    parts.push(status ? `Changed files:\n${status}` : "Working tree clean.");
    if (log) parts.push(`Recent commits:\n${log}`);
    const stale = staleBranchFinding(head.behind, "upstream");
    if (stale) parts.push(`⚠️ ${formatRecoveryHint(stale)}`);
    return parts.join("\n\n");
  } catch {
    return "";
  }
}

export async function cachedGitContext(workspace: string): Promise<string> {
  watchWorkspaceInvalidation(workspace);
  const hit = gitContextCache.get(workspace);
  if (hit && Date.now() - hit.at < GIT_CONTEXT_TTL_MS) return hit.value;
  const value = await gatherGitContext(workspace);
  gitContextCache.set(workspace, { value, at: Date.now() });
  return value;
}

export async function cachedPreflight(workspace: string): Promise<PreflightBundle> {
  watchWorkspaceInvalidation(workspace);
  const hit = preflightCache.get(workspace);
  if (hit && Date.now() - hit.at < PREFLIGHT_TTL_MS) return hit.value;
  const [skills, plugins, agents, memoryBundle, claudeMemory] = await Promise.all([
    loadSkills(workspace),
    loadPluginComponents(),
    loadAgentFiles(workspace),
    loadProjectMemoryBundle(workspace),
    loadClaudeMemory(workspace),
  ]);
  const value: PreflightBundle = {
    skills,
    plugins,
    agents,
    memory: withPlaceNote(memoryBundle.text),
    claudeMemory,
    memoryFiles: memoryBundle.files,
  };
  preflightCache.set(workspace, { value, at: Date.now() });
  return value;
}

/** Nyxs' own project instructions, for Claude Code: it loads CLAUDE.md and AGENTS.md itself. */
export async function cachedNyxsMemory(workspace: string): Promise<string> {
  watchWorkspaceInvalidation(workspace);
  const hit = nyxsMemoryCache.get(workspace);
  if (hit && Date.now() - hit.at < PREFLIGHT_TTL_MS) return hit.value;
  const value = withPlaceNote(await loadProjectMemory(workspace, { nyxsOnly: true }));
  nyxsMemoryCache.set(workspace, { value, at: Date.now() });
  return value;
}
