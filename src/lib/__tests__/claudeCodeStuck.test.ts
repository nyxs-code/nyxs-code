import { beforeEach, describe, expect, it, vi } from "vitest";

type Json = Record<string, unknown>;
type ProcessEvent = { kind: "stdout"; line: string };

const fake = vi.hoisted(() => ({
  sent: [] as Json[],
  calls: [] as [string, Json][],
  channel: null as { onmessage: (e: ProcessEvent) => void } | null,
  runId: "",
  onUser: () => {},
  stuck: (_event: { payload: Json }) => {},
  backgrounded: true,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (event: { payload: Json }) => void) => {
    if (name === "claude-command-stuck") fake.stuck = handler;
    return () => {};
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage = () => {};
  },
  invoke: async (cmd: string, args: Json) => {
    if (cmd.startsWith("claude_code_stuck")) fake.calls.push([cmd, args]);
    if (cmd === "claude_code_start") {
      fake.runId = (args.request as Json).runId as string;
      fake.channel = args.onEvent as { onmessage: (e: ProcessEvent) => void };
    }
    if (cmd === "claude_code_send") {
      const msg = JSON.parse(args.line as string) as Json;
      fake.sent.push(msg);
      if (msg.type === "user") queueMicrotask(() => fake.onUser());
      if (msg.type === "control_request") {
        const response = (msg.request as Json).subtype === "background_tasks" ? { backgrounded: fake.backgrounded } : {};
        queueMicrotask(() => out({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response } }));
      }
    }
    return undefined;
  },
}));
vi.mock("@/lib/settingsRuntime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settingsRuntime")>()),
  getMergedSnapshot: () => ({ allowPreview: false, allowMusic: false, rag: { enabled: false }, promptSuggestions: false }),
  settingsFor: async () => ({ merged: { allowPreview: false, allowMusic: false, rag: { enabled: false }, promptSuggestions: false }, perSource: {}, projectTrusted: true }),
}));

const { streamClaudeCode, CLAUDE_CODE_MODELS } = await import("@/lib/claudeCode");
const { runningTasksByChat, stopClaudeCodeTasksOfRun } = await import("@/lib/claudeCodeTasks");
const opus = CLAUDE_CODE_MODELS.find((m) => m.apiModel === "opus")!;

const out = (obj: Json) => fake.channel!.onmessage({ kind: "stdout", line: JSON.stringify(obj) });
const hook = (id: string, callback: string, input: Json) =>
  out({ type: "control_request", request_id: id, request: { subtype: "hook_callback", callback_id: callback, input: { tool_name: "Bash", tool_use_id: "t1", ...input } } });
const answerTo = (id: string) => fake.sent.map((m) => m.response as Json | undefined).find((r) => r?.request_id === id);
const ERROR = "Start-Process : El sistema no puede encontrar el archivo especificado.";

/** A turn with one command that Rust finds stuck; `moved` is what Claude Code answers about it. */
async function turnWithStuckCommand(sessionId: string, moved: boolean) {
  fake.backgrounded = moved;
  const command = "powershell Start-Process nope; sleep 100";
  const details: Json[] = [];
  let background = 0;
  fake.onUser = () => {
    void (async () => {
      out({ type: "system", subtype: "init", session_id: sessionId, tools: [] });
      out({ type: "assistant", parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command } }] } });
      hook("pre", "nyxs_deny_rules", { tool_input: { command } });
      await vi.waitFor(() => expect(answerTo("pre")).toBeTruthy());
      out({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "t1", description: "Start Docker", task_type: "local_bash", is_backgrounded: false });
      fake.stuck({ payload: { runId: fake.runId, toolUseId: "t1", taskId: "b1", error: ERROR, output: `starting\n${ERROR}`, outputFile: "C:/tmp/b1.output" } });
      await vi.waitFor(() => expect(fake.sent.some((m) => (m.request as Json | undefined)?.subtype === "background_tasks")).toBe(true));
      if (moved) out({ type: "system", subtype: "task_updated", task_id: "b1", patch: { is_backgrounded: true } });
      hook("post", "nyxs_reply_language", { tool_response: moved ? { backgroundTaskId: "b1" } : { stdout: "done" } });
      await vi.waitFor(() => expect(answerTo("post")).toBeTruthy());
      background = runningTasksByChat().get(sessionId) ?? 0;
      out({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: moved ? "Command was manually backgrounded by user with ID: b1. Output is being written to: C:/tmp/b1.output." : "done" }] } });
      out({ type: "result", subtype: "success", is_error: false, session_id: sessionId, result: "ok", usage: { input_tokens: 1, output_tokens: 1 } });
    })();
  };
  await streamClaudeCode({
    model: opus, history: [{ role: "user", content: "start docker" }], workspace: `C:/ws-${sessionId}`, planMode: false, effort: "high", chatKey: sessionId,
    onChunk: () => {}, onTool: (_id: string, detail: unknown) => void details.push(detail as Json),
  });
  stopClaudeCodeTasksOfRun(fake.runId);
  return { last: details.at(-1)!, background };
}

beforeEach(() => {
  fake.sent = [];
  fake.calls = [];
});

describe("a command of Claude Code's stuck after an error", () => {
  it("goes to the background, and the model and the chat are told why", async () => {
    const { last, background } = await turnWithStuckCommand("s-stuck", true);
    expect(fake.calls.map(([cmd]) => cmd)).toEqual(["claude_code_stuck_prepare", "claude_code_stuck_watch", "claude_code_stuck_forget"]);
    expect(fake.calls[1][1]).toEqual({ runId: fake.runId, sessionId: "s-stuck", toolUseId: "t1", taskId: "b1" });
    const note = JSON.stringify(answerTo("post"));
    expect(note).toContain(ERROR);
    expect(note).toContain("Nyxs, not the user");
    expect(note).toContain("TaskStop");
    expect(last).toMatchObject({ background: { shellId: "b1", stuck: ERROR }, output: `starting\n${ERROR}` });
    // It counts as background work of the chat's from then on.
    expect(background).toBe(1);
  });

  it("says nothing when the command ended just before it moved", async () => {
    const { last } = await turnWithStuckCommand("s-ended", false);
    expect(JSON.stringify(answerTo("post"))).not.toContain("additionalContext");
    expect(last.background).toBeUndefined();
    expect(last.output).toBe("done");
  });
});
