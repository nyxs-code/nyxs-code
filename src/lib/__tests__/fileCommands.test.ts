import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.fn();
vi.mock("@/lib/ipc", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
let settings: Record<string, unknown> = {};
let trusted = true;
vi.mock("@/lib/settingsRuntime", () => ({ getMergedSettings: async () => settings, folderCodeTrusted: async () => trusted }));
let os = "windows";
vi.mock("@/lib/desktopOs", () => ({ desktopOs: () => os }));

const { clearDiagnosticsCache, runDiagnosticsForFile, fileCommand } = await import("@/lib/diagnostics");
const { formatAfterEdit } = await import("@/lib/formatters");

const runs = () => invoke.mock.calls.filter(([cmd]) => cmd === "agent_run").map(([, args]) => args as { command: string; env?: Record<string, string> });

beforeEach(() => {
  invoke.mockReset();
  clearDiagnosticsCache();
  settings = {};
  trusted = true;
  os = "windows";
  invoke.mockImplementation(async (cmd: string, args: { pattern?: string }) => {
    if (cmd === "agent_glob") return args.pattern?.startsWith("eslint") || args.pattern === "tsconfig.json" ? ["x"] : [];
    if (cmd === "agent_run") return { stdout: "", stderr: "", code: 0, timed_out: false };
    if (cmd === "agent_file_mtime") return 1;
    return null;
  });
});

describe("the edited file's name in diagnostics and formatter commands", () => {
  it("reaches the linter through an environment variable, never as shell text", async () => {
    await runDiagnosticsForFile("E:/ws", "E:/ws/src/a$(calc).ts");
    const [run] = runs();
    expect(run.command).toBe('npx --no-install eslint "${env:NYXS_FILE}"');
    expect(run.command).not.toContain("calc");
    expect(run.env).toEqual({ NYXS_FILE: "src/a$(calc).ts", NYXS_FILE_ABS: "E:/ws/src/a$(calc).ts" });
  });

  it("uses the POSIX form outside Windows and on a remote Linux machine", () => {
    os = "linux";
    expect(fileCommand("ruff check \"$FILE\"", "E:/ws", "src/`id`.py", "/ws/src/`id`.py").command).toBe('ruff check "${NYXS_FILE}"');
    os = "windows";
    expect(fileCommand("gofmt -w $FILE", "ssh://box/home/me/app", "a.go", "/home/me/app/a.go").command).toBe("gofmt -w ${NYXS_FILE}");
    expect(fileCommand("gofmt -w $FILE", "ssh://casa/C:/code/app", "a.go", "C:/code/app/a.go").command).toBe("gofmt -w ${env:NYXS_FILE}");
  });

  it("keeps $& and other replacement patterns in the name as they are", async () => {
    await runDiagnosticsForFile("E:/ws", "E:/ws/src/a$&b.ts");
    expect(runs()[0].env?.NYXS_FILE).toBe("src/a$&b.ts");
  });

  it("passes no variables to a command that doesn't name the file", () => {
    expect(fileCommand("npx --no-install tsc --noEmit", "E:/ws", "src/a.ts", "E:/ws/src/a.ts")).toEqual({ command: "npx --no-install tsc --noEmit", env: undefined });
  });

  it("runs neither in a folder the user hasn't trusted: they load the repo's config and binaries", async () => {
    trusted = false;
    settings = { format: { enabled: true, rules: [{ match: "**/*.ts", command: "prettier --write $FILE" }] } };
    await runDiagnosticsForFile("E:/ws", "E:/ws/src/a.ts");
    await formatAfterEdit("E:/ws", "E:/ws/src/a.ts");
    expect(runs()).toEqual([]);
  });

  it("does the same for the formatter, also when the rule single-quotes the name", async () => {
    settings = { format: { enabled: true, rules: [{ match: "**/*.ts", command: "prettier --write '$FILE' && echo $FILE_ABS" }] } };
    await formatAfterEdit("E:/ws", "E:\\ws\\src\\x$(whoami).ts");
    const [run] = runs();
    expect(run.command).toBe('prettier --write "${env:NYXS_FILE}" && echo ${env:NYXS_FILE_ABS}');
    expect(run.env).toEqual({ NYXS_FILE: "src/x$(whoami).ts", NYXS_FILE_ABS: "E:/ws/src/x$(whoami).ts" });
  });
});

describe("the project's own npm tools", () => {
  const ESLINT = "E:/ws/node_modules/eslint/bin/eslint.js";
  const TSC = "E:/ws/node_modules/typescript/bin/tsc";
  type Run = { stdout: string; stderr: string; code: number; timed_out: boolean };
  const ok: Run = { stdout: "", stderr: "", code: 0, timed_out: false };
  /** `local`: the script each tool has; `answer`: what a command prints. */
  const backend = (local: Record<string, string>, detected: string[], answer: (command: string) => Run | Promise<Run> = () => ok) =>
    invoke.mockImplementation(async (cmd: string, args: { pattern?: string; tool?: string; command?: string }) => {
      if (cmd === "agent_glob") return detected.includes(args.pattern ?? "") ? ["x"] : [];
      if (cmd === "agent_local_tool") return local[args.tool ?? ""] ?? null;
      if (cmd === "agent_run") return answer(args.command ?? "");
      if (cmd === "agent_file_mtime") return 1;
      return null;
    });

  it("run with node when npx would run that same copy", async () => {
    backend({ eslint: ESLINT }, ["eslint.config.*"], () => ({ ...ok, code: 1, stdout: "src/a.ts 1:1 error no-unused-vars" }));
    const block = await runDiagnosticsForFile("E:/ws", "E:/ws/src/a.ts");
    expect(runs()).toEqual([expect.objectContaining({ command: 'node "${env:NYXS_TOOL}" "${env:NYXS_FILE}"', env: { NYXS_FILE: "src/a.ts", NYXS_FILE_ABS: "E:/ws/src/a.ts", NYXS_TOOL: ESLINT } })]);
    expect(block).toContain('tool="eslint"');
    expect(block).toContain("no-unused-vars");
  });

  it("go through npx when the tool can't be told, and in the user's own rules", async () => {
    settings = { diagnostics: { rules: [{ match: "**/*.ts", command: 'npx --no-install eslint "$FILE"' }] } };
    backend({ eslint: ESLINT }, []);
    await runDiagnosticsForFile("E:/ws", "E:/ws/src/a.ts");
    expect(runs().map((r) => r.command)).toEqual(['npx --no-install eslint "${env:NYXS_FILE}"']);
    expect(invoke.mock.calls.some(([cmd]) => cmd === "agent_local_tool")).toBe(false);
  });

  it("are tried again through npx when they don't start, and from then on only there", async () => {
    backend({ eslint: ESLINT }, ["eslint.config.*"], (c) => (c.startsWith("node") ? { ...ok, code: 1, stderr: "Error: Cannot find module 'x'" } : { ...ok, code: 1, stdout: "src/a.ts 1:1 error semi" }));
    expect(await runDiagnosticsForFile("E:/ws", "E:/ws/src/a.ts")).toContain("semi");
    expect(await runDiagnosticsForFile("E:/ws", "E:/ws/src/a.ts")).toContain("semi");
    expect(runs().map((r) => r.command.split(" ")[0])).toEqual(["node", "npx", "npx"]);
  });

  it("aren't run twice when they take too long", async () => {
    backend({ eslint: ESLINT }, ["eslint.config.*"], () => ({ ...ok, code: 1, timed_out: true }));
    expect(await runDiagnosticsForFile("E:/ws", "E:/ws/src/a.ts")).toBeNull();
    expect(runs()).toHaveLength(1);
  });

  it("check the whole project once for the edits of one step, each with its own errors", async () => {
    backend({ tsc: TSC }, ["tsconfig.json"], () => ({ ...ok, code: 2, stdout: "src/a.ts(1,1): error TS1: in a\nsrc/b.ts(1,1): error TS2: in b" }));
    const [a, b] = await Promise.all([runDiagnosticsForFile("E:/ws", "E:/ws/src/a.ts"), runDiagnosticsForFile("E:/ws", "E:/ws/src/b.ts")]);
    expect(runs().map((r) => r.command)).toEqual(['node "${env:NYXS_TOOL}" --noEmit --pretty false']);
    expect([a, b].map((t) => [t?.includes("in a"), t?.includes("in b")])).toEqual([[true, false], [false, true]]);
  });

  it("check it again for an edit made while a check was running", async () => {
    let finish!: (r: Run) => void;
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    let n = 0;
    backend({ tsc: TSC }, ["tsconfig.json"], () => {
      if (n++) return ok;
      started();
      return new Promise<Run>((r) => (finish = r));
    });
    const first = runDiagnosticsForFile("E:/ws", "E:/ws/src/a.ts");
    await running;
    await runDiagnosticsForFile("E:/ws", "E:/ws/src/b.ts");
    finish(ok);
    await first;
    expect(runs()).toHaveLength(2);
  });

  it("format with node too, and with npx when that fails", async () => {
    settings = { format: { enabled: true } };
    backend({ prettier: "E:/ws/node_modules/prettier/bin/prettier.cjs" }, [".prettierrc"]);
    await formatAfterEdit("E:/ws", "E:/ws/src/a.ts");
    expect(runs().map((r) => r.command)).toEqual(['node "${env:NYXS_TOOL}" --write ${env:NYXS_FILE}']);
    invoke.mockClear();
    backend({ prettier: "E:/ws/node_modules/prettier/bin/prettier.cjs" }, [".prettierrc"], (c) => ({ ...ok, code: c.startsWith("node") ? 1 : 0 }));
    await formatAfterEdit("E:/ws", "E:/ws/src/a.ts");
    expect(runs().map((r) => r.command.split(" ")[0])).toEqual(["node", "npx"]);
  });
});
