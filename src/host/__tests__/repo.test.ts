// @vitest-environment node
// With the real git, on repositories of this disk.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CloudExec } from "@/cloudWorkerGit";
import { folderName, morePlaces, placeFor, repoKey, type RepoDeps } from "../repo";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "nyxs-host-repo-"));
const remotes = path.join(root, "remotes");
let projects: string;
const calls: string[][] = [];
// Nothing of the machine's own git settings decides anything here.
const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, "none"), GIT_CONFIG_SYSTEM: path.join(root, "none"), GIT_TERMINAL_PROMPT: "0" };
const exec: CloudExec = (program, args, cwd) =>
  new Promise((resolve) => {
    calls.push(args);
    execFile(program, args, { cwd, env }, (err, stdout, stderr) => resolve({ stdout, stderr, code: err ? (typeof err.code === "number" ? err.code : -1) : 0, timed_out: false }));
  });
const git = async (cwd: string, ...args: string[]) => {
  const r = await exec("git", args, cwd);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

const deps = (): RepoDeps => ({
  exec,
  scratch: async (s) => {
    const dir = path.join(projects, `.cloning-${s}`);
    fs.rmSync(dir, { recursive: true, force: true });
    return dir;
  },
  adopt: async (s, name) => {
    const to = path.join(projects, name);
    if (fs.existsSync(to)) return null;
    fs.renameSync(path.join(projects, `.cloning-${s}`), to);
    return to;
  },
  folder: async (name, create) => {
    const dir = path.join(projects, name);
    if (create) fs.mkdirSync(dir, { recursive: true });
    return dir;
  },
  worktree: async (ws, session, branch, base) => {
    const dir = path.join(root, "worktrees", path.basename(projects), path.basename(ws), session);
    await git(ws, "worktree", "add", "--no-track", "-b", branch, dir, base);
    return { path: dir, branch };
  },
  seed: async () => 3,
  allow: async () => {},
});
const place = (session: string, start: Parameters<typeof placeFor>[1], d = deps(), signal = new AbortController().signal) => placeFor(session, start, signal, d);
const address = (name: string) => `file://${path.join(remotes, name).replace(/\\/g, "/").replace(/^(?=[A-Za-z]:)/, "/")}`;

async function remote(name: string, file: string, branches: string[] = []): Promise<string> {
  const dir = path.join(remotes, name);
  fs.mkdirSync(dir, { recursive: true });
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "config", "user.name", "x");
  await git(dir, "config", "user.email", "x@x");
  if (file) {
    fs.writeFileSync(path.join(dir, file), "1");
    await git(dir, "add", "-A");
    await git(dir, "commit", "-q", "-m", "one");
    for (const b of branches) await git(dir, "branch", b);
  }
  return address(name);
}

let app: string;
beforeAll(async () => {
  app = await remote("acme/app", "a.txt", ["next"]);
});
beforeEach(() => {
  projects = fs.mkdtempSync(path.join(root, "projects-"));
  calls.length = 0;
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("a session's folder", () => {
  it("clones the repository once, with a worktree and a branch per session", async () => {
    const [a, b] = await Promise.all([
      place("s1", { repo: { url: app, branch: "next" }, branch: "nyxs/login-s1" }),
      place("s2", { repo: { url: app } }),
    ]);
    expect(a.workspace).toBe(path.join(projects, "app"));
    expect(b.workspace).toBe(a.workspace);
    expect(calls.filter((c) => c.includes("clone"))).toHaveLength(1);
    expect([a.worktree!.branch, b.worktree!.branch]).toEqual(["nyxs/login-s1", "nyxs/s2"]);
    expect(fs.existsSync(path.join(a.worktree!.path, "a.txt"))).toBe(true);
    expect(await git(a.worktree!.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("nyxs/login-s1");
    // It starts with what is new in the remote, and no push or pull request comes out of it.
    fs.writeFileSync(path.join(remotes, "acme/app", "later.txt"), "1");
    await git(path.join(remotes, "acme/app"), "add", "-A");
    await git(path.join(remotes, "acme/app"), "commit", "-q", "-m", "two");
    const c = await place("s3", { repo: { url: app, branch: "main" } });
    expect(fs.existsSync(path.join(c.worktree!.path, "later.txt"))).toBe(true);
    expect(calls.some((args) => args.includes("push"))).toBe(false);
  });

  it("a folder that is here already: a worktree of it, or the folder itself", async () => {
    const at = (name: string) => path.join(projects, name);
    const make = async (name: string, commits: boolean) => {
      fs.mkdirSync(at(name));
      fs.writeFileSync(path.join(at(name), "a.txt"), "1");
      if (!commits) return at(name);
      await git(at(name), "init", "-q", "-b", "work");
      await git(at(name), "config", "user.name", "x");
      await git(at(name), "config", "user.email", "x@x");
      await git(at(name), "add", "-A");
      await git(at(name), "commit", "-q", "-m", "one");
      return at(name);
    };
    const mine = await make("mine", true);
    const a = await place("s1", { settings: { folder: mine } });
    expect([a.workspace, a.worktree!.branch, a.worktree!.remote, a.worktree!.brought]).toEqual([mine, "nyxs/s1", undefined, 3]);
    expect(await git(mine, "rev-parse", "refs/nyxs/start/nyxs/s1")).toBe(await git(mine, "rev-parse", "work"));
    expect(fs.existsSync(path.join(a.worktree!.path, "a.txt"))).toBe(true);
    expect(await git(mine, "rev-parse", "--abbrev-ref", "HEAD")).toBe("work");
    await git(mine, "remote", "add", "origin", "https://me:ghp_secret@github.com/acme/app.git");
    expect((await place("s2", { settings: { folder: mine } })).worktree!.remote).toBe("https://github.com/acme/app.git");
    const plain = await make("plain", false);
    expect(await place("s3", { settings: { folder: plain } })).toEqual({ workspace: plain });
    await expect(place("s4", { settings: { folder: at("gone") } })).rejects.toThrow("isn't in the cloud computer");
    for (const folder of ["/etc", path.join(root, "..", "x"), `${at("mine")}/../../../x`, root]) await expect(place("s5", { settings: { folder } })).rejects.toThrow("can only work in");
  });

  it("two repositories with the same name don't share a folder", async () => {
    const other = await remote("other/app", "b.txt");
    const a = await place("s1", { repo: { url: app } });
    const b = await place("s2", { repo: { url: other } });
    expect(path.basename(b.workspace)).toBe("other-app");
    expect(a.workspace).not.toBe(b.workspace);
    // Nor with a folder of the user's that isn't a repository at all.
    fs.mkdirSync(path.join(projects, "lib"));
    fs.writeFileSync(path.join(projects, "lib", "notes"), "1");
    const lib = await place("s3", { repo: { url: await remote("acme/lib", "c.txt") } });
    expect(path.basename(lib.workspace)).toBe("acme-lib");
    expect(fs.readFileSync(path.join(projects, "lib", "notes"), "utf8")).toBe("1");
  });

  it("a clone that was cut never passes for the repository", async () => {
    const cut = new AbortController();
    const d = deps();
    const real = d.exec;
    d.exec = async (program, args, cwd, t) => {
      const r = await real(program, args, cwd, t);
      if (args.includes("clone")) cut.abort();
      return r;
    };
    await expect(place("s1", { repo: { url: app } }, d, cut.signal)).rejects.toThrow();
    expect(fs.existsSync(path.join(projects, "app"))).toBe(false);
    const again = await place("s1", { repo: { url: app } });
    expect(fs.existsSync(path.join(again.worktree!.path, "a.txt"))).toBe(true);
  });

  it("commits have an author: the user's, or Nyxs", async () => {
    const a = await place("s1", { repo: { url: app } });
    expect(await git(a.worktree!.path, "config", "user.email")).toBe("noreply@nyxs.dev");
    await place("s2", { repo: { url: app }, settings: { git: { name: "Ana", email: "ana@example.com" } } });
    expect(await git(a.workspace, "config", "user.name")).toBe("Ana");
    await place("s3", { repo: { url: app } });
    expect(await git(a.workspace, "config", "user.name")).toBe("Ana");
  });

  it("without a repository, a folder named after the session; with an empty one, its own folder", async () => {
    const plain = await place("s1", { title: "Diseñar el logo: ¡ya!" });
    expect(plain).toEqual({ workspace: path.join(projects, "disenar-el-logo-ya") });
    expect(fs.existsSync(plain.workspace)).toBe(true);
    const empty = await place("s2", { repo: { url: await remote("acme/empty", "") } });
    expect(empty).toEqual({ workspace: path.join(projects, "empty") });
  });

  it("the other repositories: a worktree in each on the same branch, without the ones that can't be had", async () => {
    const lib = await remote("acme/more", "m.txt");
    const start = { repo: { url: app }, repos: [{ url: lib }], branch: "nyxs/both-s1" };
    const own = await place("s1", start);
    const { repos, failed } = await morePlaces("s1", [{ url: address("acme/none") }, { url: lib }], start, new AbortController().signal, deps());
    expect(failed).toEqual([{ url: address("acme/none"), why: expect.stringContaining("Couldn't clone") }]);
    expect(repos).toMatchObject([{ url: lib, workspace: path.join(projects, "more"), branch: "nyxs/both-s1" }]);
    expect(repos[0].path).not.toBe(own.worktree!.path);
    expect(fs.existsSync(path.join(repos[0].path, "m.txt"))).toBe(true);
    expect(await git(repos[0].path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("nyxs/both-s1");
  });

  it("says why it couldn't", async () => {
    await expect(place("s1", { repo: { url: address("acme/none") } })).rejects.toThrow(/Couldn't clone the repository: /);
    await expect(place("s2", { repo: { url: app, branch: "nope" } })).rejects.toThrow("The repository has no branch nope.");
  });
}, 60_000); // git, many times

describe("names", () => {
  it("the same repository whatever its address looks like", () => {
    const key = repoKey("https://github.com/Acme/App.git");
    for (const url of ["https://github.com/acme/app", "https://user:tok@github.com/acme/app/", "git@github.com:acme/app.git", "ssh://git@github.com/acme/app.git"]) {
      expect(repoKey(url), url).toBe(key);
    }
    expect(repoKey("https://github.com/acme/app2")).not.toBe(key);
  });

  it("folders are plain names", () => {
    expect(folderName("../../etc")).toBe("etc");
    expect(folderName("日本語")).toBe("project");
    expect(folderName("a".repeat(80))).toHaveLength(40);
  });
});
