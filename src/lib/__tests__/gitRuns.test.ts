// What is read in fewer git runs, against the same asked one question at a time, as it was until
// 2026-12-18: real git in temporary repositories.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitRunResult } from "@/lib/gitErrors";

const runs: string[][] = [];
const extraEnv: Record<string, string> = {};
vi.mock("@/lib/gitErrors", async (original) => ({
  ...(await original<typeof import("@/lib/gitErrors")>()),
  runGit: (cwd: string, args: string[]) =>
    new Promise((done) => {
      runs.push(args);
      const child = spawn("git", args, { cwd, env: { ...process.env, ...extraEnv } });
      const [out, err]: Buffer[][] = [[], []];
      child.stdout.on("data", (d: Buffer) => out.push(d));
      child.stderr.on("data", (d: Buffer) => err.push(d));
      child.on("close", (code) => done({ stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), code: code ?? 1, timed_out: false }));
    }),
}));
vi.mock("@/lib/sessionStorage", () => ({ sessionTrackedFiles: async () => [] }));

const { classifyGitFailure, runGit, untrustedRepoContext } = await import("@/lib/gitErrors");
const { gatherGitContext, parseBranchLine } = await import("@/lib/preflight");
const { loadUpstreamStatus, parseLeftRight } = await import("@/lib/gitPush");
const { parseLsTreeZ, uncommittedWorktreeFiles } = await import("@/lib/archiveGuard");
const { formatRecoveryHint, staleBranchFinding } = await import("@/lib/recovery");

// Dozens of git runs, slow on a busy CI runner.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const before = {
  async summary(cwd: string): Promise<string> {
    const run = (args: string[]): Promise<GitRunResult> => runGit(cwd, ["--no-optional-locks", ...args]);
    const [branchRes, statusRes, logRes, behindRes] = await Promise.all([
      run(["rev-parse", "--abbrev-ref", "HEAD"]),
      run(["status", "--short"]),
      run(["log", "-5", "--pretty=format:%h %s"]),
      run(["rev-list", "--count", "HEAD..@{u}"]),
    ]);
    let branch = branchRes.stdout.trim();
    if (branchRes.code !== 0) {
      const failure = classifyGitFailure(branchRes.stderr);
      if (failure.kind === "untrusted") return untrustedRepoContext(failure.path);
      if (failure.kind !== "no-commits") return "";
      branch = `${(await run(["symbolic-ref", "--short", "HEAD"])).stdout.trim()} (no commits yet)`;
    }
    const status = statusRes.stdout.trim();
    const parts = [`Branch: ${branch}`, status ? `Changed files:\n${status}` : "Working tree clean."];
    if (logRes.stdout.trim()) parts.push(`Recent commits:\n${logRes.stdout.trim()}`);
    const stale = staleBranchFinding(behindRes.code === 0 ? Number(behindRes.stdout.trim()) : 0, "upstream");
    if (stale) parts.push(`⚠️ ${formatRecoveryHint(stale)}`);
    return parts.join("\n\n");
  },

  async upstream(cwd: string, branch: string) {
    const up = await runGit(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    const upstream = up.code === 0 ? up.stdout.trim() : null;
    if (!upstream && (await runGit(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`])).code !== 0) return null;
    const counts = await runGit(cwd, ["rev-list", "--left-right", "--count", `HEAD...${upstream ?? `origin/${branch}`}`]);
    return counts.code === 0 ? { upstream, ...parseLeftRight(counts.stdout) } : null;
  },

  async notPushed(cwd: string): Promise<string[]> {
    const ask = async (...args: string[]) => {
      const r = await runGit(cwd, args);
      return r.code === 0 ? r.stdout : "";
    };
    const entries = (await ask("status", "--porcelain=v1", "-z", "--untracked-files=all"))
      .split("\0").filter(Boolean).map((e) => ({ path: e.slice(3), deleted: e.slice(0, 2).includes("D") }));
    const refs = new Set<string>([(await ask("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")).trim()]);
    const head = (await ask("symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD")).trim();
    if (head) refs.add(head);
    else for (const ref of ["origin/main", "origin/master"]) if (await ask("rev-parse", "--verify", "-q", ref)) refs.add(ref);
    refs.delete("");
    const present = entries.filter((e) => !e.deleted).map((e) => e.path);
    const hashes = present.length ? (await ask("hash-object", "--", ...present)).split(/\r?\n/) : [];
    let left = entries;
    for (const ref of refs) {
      if (!left.length) break;
      const res = await runGit(cwd, ["ls-tree", "-r", "-z", ref, "--", ...left.map((e) => e.path)]);
      if (res.code !== 0) break;
      const remote = parseLsTreeZ(res.stdout);
      left = left.filter((e) => (e.deleted ? remote.has(e.path) : remote.get(e.path) !== hashes[present.indexOf(e.path)]));
    }
    return left.map((e) => e.path);
  },
};

let root = "";
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-c", "protocol.file.allow=always", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const init = (name: string) => {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "T"], ["user.email", "t@t"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) git(dir, "config", key, value);
  return dir;
};
const commit = (dir: string, message: string) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
};
/** A remote branch at `commit`, as a fetch leaves it, without a repository to fetch from. */
const remoteAt = (dir: string, branch: string, at: string) => git(dir, "update-ref", `refs/remotes/origin/${branch}`, at);
const track = (dir: string, branch: string, remoteBranch: string) => {
  git(dir, "config", "remote.origin.url", "https://example.invalid/x.git");
  git(dir, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
  git(dir, "config", `branch.${branch}.remote`, "origin");
  git(dir, "config", `branch.${branch}.merge`, `refs/heads/${remoteBranch}`);
};
/** Three commits on main, the last two away from what the other side has. */
const withHistory = (name: string) => {
  const dir = init(name);
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "a.txt"), "1\n");
  writeFileSync(join(dir, "sub", "b.txt"), "1\n");
  commit(dir, "one");
  commit(dir, "two");
  commit(dir, "three");
  return dir;
};

beforeAll(() => { root = mkdtempSync(join(tmpdir(), "nyxs-gitruns-")); });
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
beforeEach(() => { for (const key of Object.keys(extraEnv)) delete extraEnv[key]; });

describe("the summary every turn starts with", () => {
  /** The same text as before, and how many git runs it took now. */
  const same = async (dir: string) => {
    const expected = await before.summary(dir);
    runs.length = 0;
    expect(await gatherGitContext(dir)).toBe(expected);
    return { text: expected, count: runs.length };
  };

  it("is the same on a branch, whatever its upstream has, in two runs", async () => {
    const dir = withHistory("summary");
    expect(await same(dir)).toMatchObject({ text: expect.stringContaining("Working tree clean."), count: 2 });
    // Changes, seen from a folder inside too; the first line's leading space is trimmed as always.
    appendFileSync(join(dir, "a.txt"), "2\n");
    writeFileSync(join(dir, "sub", "new file.txt"), "x\n");
    expect(await same(dir)).toMatchObject({ text: expect.stringContaining("Changed files:\nM a.txt"), count: 2 });
    expect((await same(join(dir, "sub"))).text).toContain("../a.txt");

    track(dir, "main", "main");
    expect((await same(dir)).count).toBe(2); // Its upstream was never fetched.
    remoteAt(dir, "main", "HEAD~1");
    expect((await same(dir)).text).not.toContain("⚠️");
    remoteAt(dir, "main", "HEAD");
    git(dir, "reset", "-q", "--soft", "HEAD~2");
    expect(await same(dir)).toMatchObject({ text: expect.stringContaining("⚠️"), count: 2 });
    commit(dir, "own");
    expect(await same(dir)).toMatchObject({ text: expect.stringContaining("⚠️"), count: 2 });
    // Settings of the user's that write the branch line otherwise.
    git(dir, "config", "status.aheadBehind", "false");
    git(dir, "config", "status.relativePaths", "false");
    expect((await same(join(dir, "sub"))).count).toBe(2);
    git(dir, "checkout", "-q", "--detach");
    expect(await same(dir)).toMatchObject({ text: expect.stringContaining("Branch: HEAD"), count: 2 });
  });

  it("is the same without commits, without a repository and where git can't tell", async () => {
    const dir = init("unborn");
    expect(await same(dir)).toMatchObject({ text: expect.stringContaining("main (no commits yet)"), count: 2 });
    writeFileSync(join(dir, "a.txt"), "1\n");
    track(dir, "main", "main");
    expect((await same(dir)).count).toBe(2);
    // A bare repository has a branch but no files to list.
    git(dir, "config", "core.bare", "true");
    expect((await same(dir)).text).not.toBe("");

    const plain = join(root, "plain");
    mkdirSync(plain);
    extraEnv.GIT_CEILING_DIRECTORIES = root;
    expect((await same(plain)).text).toBe("");
  });

  it("is the same for a repository git doesn't trust", async () => {
    const dir = init("untrusted");
    Object.assign(extraEnv, { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1", GIT_CONFIG_GLOBAL: join(root, "none"), GIT_CONFIG_NOSYSTEM: "1" });
    expect(await same(dir)).toMatchObject({ text: expect.stringContaining("dubious ownership"), count: 2 });
  });

  it("reads the branch only from a line it knows", () => {
    expect(parseBranchLine("## feat/x.y...origin/feat/x.y [ahead 2, behind 13]")).toEqual({ branch: "feat/x.y", behind: 13 });
    expect(parseBranchLine("## main...origin/main [gone]")).toEqual({ branch: "main", behind: 0 });
    for (const line of ["## HEAD (sin rama)", "## HEAD（非分支）", "## main...origin/main [adelante 1, detrás 2]", "## main...origin/main [different]", "## Aún no hay commits en main"]) {
      expect(parseBranchLine(line), line).toBeNull();
    }
  });
});

describe("how far the branch is from where it's pushed", () => {
  const same = async (dir: string, branch: string) => {
    const expected = await before.upstream(dir, branch);
    runs.length = 0;
    expect(await loadUpstreamStatus(dir, branch)).toEqual(expected);
    return { status: expected, count: runs.length };
  };

  it("is the same with an upstream, without one and with one that's gone", async () => {
    const dir = withHistory("upstream");
    expect(await same(dir, "main")).toEqual({ status: null, count: 1 });
    // Pushed without -u.
    remoteAt(dir, "main", "HEAD~2");
    expect(await same(dir, "main")).toEqual({ status: { upstream: null, ahead: 2, behind: 0 }, count: 2 });
    track(dir, "main", "main");
    expect(await same(dir, "main")).toEqual({ status: { upstream: "origin/main", ahead: 2, behind: 0 }, count: 1 });
    remoteAt(dir, "main", "HEAD");
    expect(await same(dir, "main")).toEqual({ status: { upstream: "origin/main", ahead: 0, behind: 0 }, count: 1 });
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    expect((await same(dir, "main")).status).toEqual({ upstream: "origin/main", ahead: 0, behind: 1 });
    commit(dir, "own");
    expect((await same(dir, "main")).status).toEqual({ upstream: "origin/main", ahead: 1, behind: 1 });
    // Its upstream is another branch, deleted from the remote.
    track(dir, "main", "gone");
    expect(await same(dir, "main")).toEqual({ status: { upstream: null, ahead: 1, behind: 1 }, count: 2 });
    git(dir, "checkout", "-q", "--detach");
    await same(dir, "HEAD");
  });
});

describe("changes that already reached the remote", () => {
  const same = async (dir: string) => {
    const expected = await before.notPushed(dir);
    runs.length = 0;
    expect((await uncommittedWorktreeFiles(dir)).sort()).toEqual(expected.sort());
    return expected;
  };

  it("are told apart the same, against the upstream, the default branch, both or neither", async () => {
    const dir = init("guard");
    for (const name of ["a.txt", "b.txt", "gone.txt", "mine.txt"]) writeFileSync(join(dir, name), "1\n");
    commit(dir, "base");
    const base = git(dir, "rev-parse", "HEAD");
    writeFileSync(join(dir, "a.txt"), "2\n");
    unlinkSync(join(dir, "gone.txt"));
    commit(dir, "default");
    const onDefault = git(dir, "rev-parse", "HEAD");
    git(dir, "reset", "-q", "--hard", base);
    writeFileSync(join(dir, "b.txt"), "2\n");
    commit(dir, "feature");
    const onFeature = git(dir, "rev-parse", "HEAD");
    git(dir, "reset", "-q", "--hard", base);
    git(dir, "checkout", "-q", "-b", "feature");
    expect(await same(dir)).toEqual([]);
    expect(runs).toHaveLength(1);

    for (const [name, text] of [["a.txt", "2\n"], ["b.txt", "2\n"], ["mine.txt", "2\n"], ["new.txt", "x\n"]]) writeFileSync(join(dir, name), text);
    unlinkSync(join(dir, "gone.txt"));
    const all = ["a.txt", "b.txt", "gone.txt", "mine.txt", "new.txt"];
    // No remote: the local main that stands for the default branch says nothing of a push.
    git(dir, "branch", "-f", "main", onDefault);
    expect(await same(dir)).toEqual(all);
    remoteAt(dir, "main", onDefault);
    expect(await same(dir)).toEqual(["b.txt", "mine.txt", "new.txt"]);
    remoteAt(dir, "feature", onFeature);
    track(dir, "feature", "feature");
    expect(await same(dir)).toEqual(["mine.txt", "new.txt"]);
    // origin/HEAD says a branch that is gone: only what the upstream has is known to be up.
    git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/dev");
    expect(await same(dir)).toEqual(["a.txt", "gone.txt", "mine.txt", "new.txt"]);
  });
});
