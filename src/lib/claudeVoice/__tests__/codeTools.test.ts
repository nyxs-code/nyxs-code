import { beforeEach, describe, expect, it, vi } from "vitest";

const WS = "C:\\ws\\app";
const fake = vi.hoisted(() => ({
  calls: [] as { cmd: string; args: Record<string, unknown> }[],
  answers: {} as Record<string, unknown>,
  permissions: {} as { deny?: string[]; ask?: string[] },
}));

vi.mock("@/lib/ipc", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    fake.calls.push({ cmd, args });
    return fake.answers[cmd] ?? null;
  }),
}));
vi.mock("@/lib/settingsRuntime", async (original) => ({
  ...(await original<typeof import("@/lib/settingsRuntime")>()),
  settingsFor: async () => ({ merged: { permissions: fake.permissions }, projectTrusted: true }),
}));

const { CODE_TOOLS, isCodeTool, runCodeTool } = await import("../live/codeTools");

const argsOf = (cmd: string) => fake.calls.find((c) => c.cmd === cmd)?.args;

beforeEach(() => {
  fake.calls.length = 0;
  fake.answers = {};
  fake.permissions = {};
});

describe("what the call's voice reads of the code", () => {
  it("uses only commands that read, confined to the project", async () => {
    fake.answers = {
      agent_read_file_range: { text: "     1\thi", startLine: 1, endLine: 1, totalLines: 1, mtime: 1 },
      agent_grep: "No matches.",
      agent_glob: [],
      agent_list_dir: [],
      rag_code_search: [],
    };
    const input = { query: "x", pattern: "x", path: "src" };
    for (const t of CODE_TOOLS) await runCodeTool(t.name, input, WS);
    const used = new Set(fake.calls.map((c) => c.cmd));
    for (const cmd of used) expect(["agent_set_path_scope", "agent_read_file_range", "agent_grep", "agent_glob", "agent_list_dir", "agent_search_note", "rag_code_search", "rag_query_vector"]).toContain(cmd);
    expect(argsOf("agent_set_path_scope")).toEqual({ scope: "__voice_call__", roots: [WS] });
    for (const cmd of ["agent_read_file_range", "agent_grep", "agent_glob", "agent_list_dir"]) expect(argsOf(cmd)?.scope).toBe("__voice_call__");
  });

  it("reads a piece of a file, and says how to go on", async () => {
    fake.answers.agent_read_file_range = { text: "     1\tconst a = 1;", startLine: 1, endLine: 250, totalLines: 900, mtime: 1 };
    const text = await runCodeTool("nyxs_read_file", { path: "src/a.ts" }, WS);
    expect(argsOf("agent_read_file_range")).toMatchObject({ path: `${WS}\\src\\a.ts`, offset: 0, limit: 250 });
    expect(text).toContain("const a = 1;");
    expect(text).toContain("offset=251");
    fake.calls.length = 0;
    await runCodeTool("nyxs_read_file", { path: "src/a.ts", offset: "40", limit: 100000 }, WS);
    expect(argsOf("agent_read_file_range")).toMatchObject({ offset: 39, limit: 600 });
  });

  it("refuses a path outside the project", async () => {
    await expect(runCodeTool("nyxs_read_file", { path: "..\\other\\a.ts" }, WS)).rejects.toThrow(/outside the project, and in a call/);
    await expect(runCodeTool("nyxs_list_folder", { path: "C:\\Windows" }, WS)).rejects.toThrow(/outside the project/);
    expect(argsOf("agent_read_file_range")).toBeUndefined();
  });

  it("keeps closed what a rule denies or wants asked first", async () => {
    fake.permissions = { deny: ["Read(secrets/**)"], ask: ["Read(.env)"] };
    await expect(runCodeTool("nyxs_read_file", { path: "secrets/key.ts" }, WS)).rejects.toThrow(/permission rules/);
    await expect(runCodeTool("nyxs_read_file", { path: ".env" }, WS)).rejects.toThrow(/permission rules/);
    expect(argsOf("agent_read_file_range")).toBeUndefined();

    fake.answers.agent_grep = [`${WS}\\src\\a.ts:3:token`, "--", `${WS}\\src\\b.ts:9:token`, "--", `${WS}\\secrets\\key.ts:1:token = 1`, `${WS}\\.env:2:token=1`].join("\n");
    expect(await runCodeTool("nyxs_grep_code", { pattern: "token" }, WS)).toBe("src\\a.ts:3:token\nsrc\\b.ts:9:token");
    fake.answers.agent_glob = [`${WS}\\src\\a.ts`, `${WS}\\secrets\\key.ts`];
    expect(await runCodeTool("nyxs_find_files", { pattern: "**/*.ts" }, WS)).toBe("src\\a.ts");
    const hit = { startLine: 1, endLine: 2, score: 1, via: "keywords", snippet: "token" };
    fake.answers.rag_code_search = [{ ...hit, path: "secrets/key.ts" }, { ...hit, path: "src/a.ts" }];
    const found = await runCodeTool("nyxs_search_code", { query: "token" }, WS);
    expect(found).toContain("src/a.ts:1-2");
    expect(found).not.toContain("secrets/key.ts");
  });

  it("caps what a search gives", async () => {
    fake.answers.agent_glob = Array.from({ length: 200 }, (_, i) => `${WS}\\src\\${i}.ts`);
    const text = await runCodeTool("nyxs_find_files", { pattern: "*.ts" }, WS);
    expect(text.split("\n")).toHaveLength(61);
    expect(text).toContain("140 more");
    fake.answers.agent_grep = `${WS}\\src\\a.ts:1:${"x".repeat(20_000)}`;
    expect((await runCodeTool("nyxs_grep_code", { pattern: "x" }, WS)).length).toBeLessThan(8_100);
  });

  it("says why when there is nothing to read", async () => {
    await expect(runCodeTool("nyxs_read_file", { path: "a" }, null)).rejects.toThrow(/no project folder/);
    await expect(runCodeTool("nyxs_read_file", {}, WS)).rejects.toThrow(/which file/);
    expect(isCodeTool("nyxs_send_to_session")).toBe(false);
  });
});
