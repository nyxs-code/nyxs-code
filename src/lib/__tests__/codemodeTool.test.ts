import { dynamicTool, jsonSchema, tool, type ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));

const { createScriptTool, findTool, scriptValue } = await import("@/lib/codemode/scriptTool");
const { declareTool, schemaToType } = await import("@/lib/codemode/declare");
const { scriptDetailOf } = await import("@/lib/codemode/scriptDetail");
const { addScriptTool, deferTools, guardDoomLoops } = await import("@/lib/turnTools");
const { checkGate } = await import("@/tools/gate");
const { describeToolCall } = await import("@/lib/toolDetail");
type Options = Parameters<typeof createScriptTool>[0];
type RunScript = NonNullable<Options["run"]>;
type Call = (name: string, args?: unknown) => Promise<unknown>;

/** A script written here instead of in the VM: it asks the same host for the same things. */
const script =
  (body: (call: Call, api: (q: unknown) => Promise<unknown>) => Promise<unknown>): RunScript =>
  async (_code, host) => {
    const signal = new AbortController().signal;
    try {
      const value = await body(
        (name, args = {}) => host("call", name, args, signal),
        (q) => host("api", "api", q, signal),
      );
      return { ok: true, output: typeof value === "string" ? value : JSON.stringify(value ?? "") };
    } catch (e) {
      return { ok: false, output: "", error: (e as Error).message };
    }
  };

const read = tool({ description: "Reads a file.", inputSchema: z.object({ file_path: z.string(), limit: z.number().default(5) }), execute: async (i) => `${i.file_path}:${i.limit}` });
const invoices = dynamicTool({
  description: "Lists a client's invoices. Paged.",
  inputSchema: jsonSchema({ type: "object", properties: { client: { type: "string", description: "Its id" }, state: { enum: ["paid", "overdue"] } }, required: ["client"] }),
  execute: async () => '[{"id":1}]',
});

interface Out {
  value: string;
  script: { calls: unknown[]; failed: boolean };
}
async function exec(tools: ToolSet, run: RunScript, over: Partial<Options> = {}): Promise<Out> {
  const t = createScriptTool({ tools, names: Object.keys(tools), hidden: [], groupSummaries: {}, listed: false, run, ...over });
  return (await t.execute!({ title: "t", code: "" }, { toolCallId: "s1", messages: [] })) as Out;
}

describe("the Script tool", () => {
  it("calls the turn's tools with checked arguments and counts them", async () => {
    const out = await exec(
      { Read: read, mcp__bills__list_invoices: invoices },
      script(async (call) => [await call("Read", { file_path: "a" }), await call("list_invoices", { client: "c" }), await call("list_invoices", { client: "d" })]),
    );
    expect(JSON.parse(out.value)).toEqual(["a:5", [{ id: 1 }], [{ id: 1 }]]);
    expect(out.script).toEqual({ failed: false, calls: [{ name: "Read", count: 1, failed: 0 }, { name: "mcp__bills__list_invoices", count: 2, failed: 0 }] });
    expect((await exec({ Read: read }, script((call) => call("Read", { file: 1 })))).value).toMatch(/failed: Wrong arguments for Read/);
  });

  it("gets a refused permission as an error and doesn't run the call", async () => {
    const ran = vi.fn(async () => "written");
    const gate = async (_tool: string, input: unknown) => (input as { path: string }).path !== "secret";
    const write = tool({ description: "w", inputSchema: z.object({ path: z.string() }), execute: async (i) => (await checkGate(gate, "Write", i)) ?? ran() });
    const out = await exec(
      { Write: write },
      script(async (call) => {
        const one = await call("Write", { path: "ok" });
        const two = await call("Write", { path: "secret" }).catch((e: Error) => e.message);
        return `${String(one)} / ${String(two)}`;
      }),
    );
    expect(out.value).toBe("written / Permission denied by the user for this Write action.");
    expect(out.script.calls).toEqual([{ name: "Write", count: 2, failed: 1 }]);
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it("goes through the guards put around the tools after it was made", async () => {
    const tools: ToolSet = { Read: read };
    const t = createScriptTool({
      tools, names: ["Read"], hidden: [], groupSummaries: {}, listed: false,
      run: script(async (call) => {
        for (let i = 0; i < 5; i++) await call("Read", { file_path: "same" });
      }),
    });
    guardDoomLoops(tools);
    const out = (await t.execute!({ title: "t", code: "" }, { toolCallId: "s1", messages: [] })) as Out;
    expect(out.value).toContain("Not run:");
  });

  it("says a failed script's calls stay done", async () => {
    const out = await exec(
      { Read: read },
      script(async (call) => {
        await call("Read", { file_path: "a" });
        throw new Error("boom");
      }),
    );
    expect(out.script.failed).toBe(true);
    expect(out.value).toMatch(/boom[\s\S]*Read ×1[\s\S]*stays done/);
  });

  it("tells a wrong name's likely tool, and one that isn't for scripts", async () => {
    const tools = { mcp__bills__list_invoices: invoices, AskUserQuestion: read };
    const only = { names: ["mcp__bills__list_invoices"] };
    expect((await exec(tools, script((call) => call("get_invoice")), only)).value).toContain("Did you mean mcp__bills__list_invoices?");
    expect((await exec(tools, script((call) => call("AskUserQuestion")), only)).value).toContain("can't be called from a script");
  });

  it("answers api() with a server, a tool or a search", async () => {
    const hidden = [{ name: "mcp__my-bills__list_invoices", summary: "Lists invoices.", group: "my-bills" }];
    const tools = { Read: read, "mcp__my-bills__list_invoices": invoices };
    const api = async (q: unknown) => (await exec(tools, script((_c, ask) => ask(q)), { hidden })).value;
    const declared = 'tools.mcp__my_bills__list_invoices(args: { /** Its id */ client: string; state?: "paid" | "overdue" })';
    for (const q of ["my-bills", "mcp__my_bills__list_invoices", "client invoices"]) expect(await api(q)).toContain(declared);
    expect(await api("zzz")).toContain("No tool matches");
  });
});

describe("what a script gets of a tool", () => {
  it("reads answers as data and failures as errors", () => {
    expect(scriptValue("Bash", "[exit code: 1]\nno\n[stderr]\nx")).toEqual({ exit_code: 1, output: "no\n[stderr]\nx" });
    expect(scriptValue("mcp__a__b", '{"x":1}')).toEqual({ x: 1 });
    expect(scriptValue("mcp__a__b", "{not json")).toBe("{not json");
    expect(scriptValue("Read", '{"x":1}')).toBe('{"x":1}');
    expect(() => scriptValue("mcp__a__b", "Tool reported an error:\nno such client")).toThrow("no such client");
    expect(() => scriptValue("Write", "Write is blocked: plan mode is active, so…")).toThrow("plan mode");
    expect(() => scriptValue("Read", { __readImage: true })).toThrow("picture");
  });

  it("finds a tool however its name is written, unless two fit", () => {
    const names = ["Read", "mcp__a-b__get_me", "mcp__c__get_me", "mcp__c__list"];
    expect(["read", "mcp__a_b__get_me", "list", "get_me", "Nope"].map((n) => findTool(names, n))).toEqual(["Read", "mcp__a-b__get_me", "mcp__c__list", undefined, undefined]);
  });

  it("writes schemas as TypeScript", () => {
    const schema = { type: "object", properties: { a: { type: ["string", "null"] }, "b-c": { type: "array", items: { enum: [1, 2] } }, d: { $ref: "#/$defs/d" } }, required: ["a"], $defs: { d: { type: "object" } } };
    expect(schemaToType(schema)).toBe('{ a: string | null; "b-c"?: (1 | 2)[]; d?: Record<string, unknown> }');
    expect(declareTool("x-y", "One.", { type: "object", properties: {} })).toBe("// One.\ntools.x_y()");
  });
});

describe("in a turn", () => {
  const openai = { id: "openai:gpt-4.1", provider: "openai", apiModel: "gpt-4.1" } as const;

  it("is offered beside ToolSearch, reaches what waits behind it and leaves the conversation's tools out", () => {
    const tools: ToolSet = { Read: read, AskUserQuestion: read, GitLog: read };
    for (let i = 0; i < 9; i++) tools[`mcp__bills__t${i}`] = invoices;
    const mcp = Object.keys(tools).filter((n) => n.startsWith("mcp__"));
    const d = deferTools(tools, mcp, openai as never, new Set());
    addScriptTool(tools, mcp, d, { workspace: null });
    expect(d.activeToolNames.has("Script")).toBe(true);
    const about = String((tools.Script as { description?: string }).description);
    expect(about).toContain("Callable: Read.");
    expect(about).not.toContain("AskUserQuestion");
    expect(about).toContain("ToolSearch lists");
  });

  it("keeps the script on its row without the fence around it", () => {
    expect(scriptDetailOf({ code: "```js\nreturn 1;\n```" })).toEqual({ code: "return 1;" });
    expect(describeToolCall("Script", { title: " Facturas\nvencidas ", code: "x" })).toEqual({ name: "Script", detail: "Facturas vencidas" });
  });
});
