import { describe, it, expect, vi } from "vitest";

type Json = Record<string, unknown>;
type OutputEvent = { kind: "stdout"; line: string } | { kind: "stderr"; line: string } | { kind: "exit"; code: number | null };
type ProcessEvent = OutputEvent | { kind: "tasks"; events: OutputEvent[] };

const fake = vi.hoisted(() => ({
  runs: [] as Json[],
  attached: [] as Json[],
  killed: [] as string[],
  closed: [] as string[],
  sent: [] as Json[],
  channels: new Map<string, { onmessage: (e: ProcessEvent) => void }>(),
  storage: new Map<string, string>(),
}));

vi.stubGlobal("sessionStorage", {
  get length() { return fake.storage.size; },
  key: (i: number) => [...fake.storage.keys()][i] ?? null,
  getItem: (k: string) => fake.storage.get(k) ?? null,
  setItem: (k: string, v: string) => void fake.storage.set(k, v),
  removeItem: (k: string) => void fake.storage.delete(k),
});

vi.mock("@tauri-apps/api/core", () => {
  class Channel<T> {
    onmessage: (message: T) => void = () => {};
  }
  return {
    Channel,
    invoke: async (cmd: string, args: Json) => {
      if (cmd === "claude_code_runs") return fake.runs;
      if (cmd === "claude_code_attach") {
        fake.attached.push({ runId: args.runId, replay: args.replay });
        fake.channels.set(args.runId as string, args.onEvent as { onmessage: (e: ProcessEvent) => void });
        return undefined;
      }
      if (cmd === "claude_code_close_input") return void fake.closed.push(args.runId as string);
      if (cmd === "claude_code_send") return void fake.sent.push(JSON.parse(args.line as string) as Json);
      if (cmd === "system_memory_load") return 99;
      if (cmd === "claude_code_kill") {
        fake.killed.push(args.runId as string);
        return true;
      }
      return undefined;
    },
  };
});

const { reattachClaudeCodeRuns, onClaudeCodeWake, stopClaudeCodeTask, streamClaudeCode, CLAUDE_CODE_MODELS } = await import("@/lib/claudeCode");
const { checkMemory, live } = await import("@/lib/claudeCodeProcesses");
const { getClaudeCodeTasks, observeClaudeCodeMessage } = await import("@/lib/claudeCodeTasks");
type ClaudeCodeTask = import("@/lib/claudeCodeTasks").ClaudeCodeTask;
const opus = CLAUDE_CODE_MODELS.find((m) => m.apiModel === "opus")!;

const out = (runId: string, obj: Json) => fake.channels.get(runId)!.onmessage({ kind: "stdout", line: JSON.stringify(obj) });
const settle = () => new Promise((r) => setTimeout(r, 30));
const saveRuns = (runs: Json[]) => fake.storage.set("nyxs.reload.claudeRuns", JSON.stringify(runs));

describe("Claude Code after the app's page reloads", () => {
  it("shows a turn that was running again in its chat, rebuilt from the replay", async () => {
    saveRuns([{ runId: "cc-busy", config: "[]", sessionId: "s-busy", chatKey: "chat-9" }]);
    fake.runs = [{ runId: "cc-busy", sessionId: "s-busy", busy: true, inTurn: true, exited: false }];
    let shown = "";
    const wakes: Json[] = [];
    const stop = onClaudeCodeWake((sessionId, opts) => {
      wakes.push({ sessionId, ...opts });
      void streamClaudeCode({ model: opus, history: [], workspace: "E:\\ws", planMode: false, effort: "high", onChunk: (t) => (shown += t), attachSession: sessionId });
      return true;
    });
    await reattachClaudeCodeRuns();
    expect(fake.attached).toContainEqual({ runId: "cc-busy", replay: true });

    out("cc-busy", { type: "user", isReplay: true, message: { role: "user", content: [{ type: "text", text: "build it" }] } });
    out("cc-busy", { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Halfway there. " } } });
    out("cc-busy", { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Done." } } });
    out("cc-busy", { type: "result", subtype: "success", is_error: false, session_id: "s-busy", result: "Done.", usage: {} });
    await settle();
    stop();

    expect(wakes).toEqual([{ sessionId: "s-busy", chatKey: "chat-9", resumed: true }]);
    // The turn's code loads on its first use (claudeCode.ts): the replay waits in the backlog meanwhile.
    await vi.waitFor(() => expect(shown).toBe("Halfway there. Done."));
  });

  it("picks up an idle process quietly, without replaying its last turn", async () => {
    saveRuns([{ runId: "cc-idle", config: "[]", sessionId: "s-idle", chatKey: "chat-1" }]);
    fake.runs = [{ runId: "cc-idle", sessionId: "s-idle", busy: false, inTurn: false, missedTurn: false, exited: false }];
    const wake = vi.fn(() => true);
    const stop = onClaudeCodeWake(wake);
    await reattachClaudeCodeRuns();
    stop();
    expect(fake.attached).toContainEqual({ runId: "cc-idle", replay: false });
    expect(wake).not.toHaveBeenCalled();
  });

  // Only the main page drives Claude Code: a run it doesn't know started just as it reloaded,
  // before it could note it, and nobody would ever pick it up.
  it("stops a process the page never got to note, without taking it up", async () => {
    saveRuns([]);
    fake.runs = [
      { runId: "cc-unnoted", sessionId: null, busy: false, exited: false },
      { runId: "cc-done", sessionId: "s-done", busy: false, exited: true },
    ];
    fake.attached = [];
    fake.killed = [];
    await reattachClaudeCodeRuns();
    expect(fake.attached).toEqual([]);
    expect(fake.killed).toEqual(["cc-unnoted"]);
  });
});

describe("Claude Code's background tasks after the app's page reloads", () => {
  const STARTED = Date.now() - 60_000;
  const task = (runId: string, id: string, extra: Partial<ClaudeCodeTask> = {}): ClaudeCodeTask => ({ id, runId, tool: "Bash", title: "Push", command: "git push", status: "running", startedAt: STARTED, chatKey: "chat-t", ...extra });
  const shown = (id: string) => getClaudeCodeTasks().filter((t) => t.id === id);
  const tasksOf = (runId: string, lines: Json[]) =>
    fake.channels.get(runId)!.onmessage({ kind: "tasks", events: lines.map((l) => ({ kind: "stdout", line: JSON.stringify({ type: "system", ...l }) })) });
  const reload = async (runId: string, saved: ClaudeCodeTask[], info: Json = {}) => {
    saveRuns([{ runId, config: "[]", cwd: "E:\\ws", sessionId: `s-${runId}`, chatKey: "chat-t" }]);
    fake.storage.set("nyxs.reload.claudeTasks", JSON.stringify(saved));
    fake.runs = [{ runId, sessionId: `s-${runId}`, busy: false, inTurn: false, missedTurn: false, exited: false, ...info }];
    await reattachClaudeCodeRuns();
  };

  it("keeps the one still running, with its process, and can stop it", async () => {
    await reload("cc-run", [task("cc-run", "t-run")]);
    tasksOf("cc-run", [{ subtype: "background_tasks_changed", tasks: [{ task_id: "t-run", task_type: "local_bash", description: "Push" }] }]);
    expect(shown("t-run")).toMatchObject([{ status: "running", title: "Push", startedAt: STARTED }]);
    expect(live.get("s-cc-run")?.expectsWake).toBe(true);
    // Short of memory, only idle processes are let go.
    await checkMemory();
    expect(fake.closed).not.toContain("cc-run");

    const stopped = stopClaudeCodeTask("cc-run", "t-run");
    const request = fake.sent.at(-1)!;
    expect(request).toMatchObject({ request: { subtype: "stop_task", task_id: "t-run" } });
    out("cc-run", { type: "control_response", response: { subtype: "success", request_id: request.request_id } });
    expect(await stopped).toBe(true);
  });

  it("saves them again for the next reload", async () => {
    await reload("cc-again", [task("cc-again", "t-again")]);
    expect(fake.storage.get("nyxs.reload.claudeTasks")).toContain("t-again");
  });

  it("shows one that ended meanwhile as ended, when it did", async () => {
    await reload("cc-end", [task("cc-end", "t-end")]);
    tasksOf("cc-end", [
      { subtype: "task_updated", task_id: "t-end", patch: { status: "failed" } },
      { subtype: "task_notification", task_id: "t-end", status: "failed", output_file: "C:\\Temp\\t-end.output", summary: "exit code 1", duration_ms: 5000 },
      { subtype: "background_tasks_changed", tasks: [] },
    ]);
    expect(shown("t-end")).toMatchObject([{ status: "failed", outputFile: "C:\\Temp\\t-end.output", endedAt: STARTED + 5000 }]);
  });

  it("learns of one that started meanwhile", async () => {
    await reload("cc-new", []);
    tasksOf("cc-new", [{ subtype: "background_tasks_changed", tasks: [{ task_id: "t-new", task_type: "local_bash", description: "Build", start_time: STARTED }] }]);
    expect(shown("t-new")).toMatchObject([{ status: "running", title: "Build", startedAt: STARTED, chatKey: "chat-t", cwd: "E:\\ws" }]);
  });

  it("doesn't bring back those of a process that is gone, and stops those of one that ended", async () => {
    await reload("cc-left", [task("cc-gone", "t-gone"), task("cc-left", "t-left")], { exited: true });
    fake.channels.get("cc-left")!.onmessage({ kind: "exit", code: 0 });
    expect(shown("t-gone")).toEqual([]);
    expect(shown("t-left")).toMatchObject([{ status: "stopped" }]);
  });

  it("doesn't repeat a task or its steps when its turn is replayed", async () => {
    const turn: Json[] = [
      { type: "system", subtype: "task_started", task_id: "t-agent", tool_use_id: "tu-1", description: "Explore", task_type: "local_agent" },
      { type: "assistant", parent_tool_use_id: "tu-1", message: { content: [{ type: "text", text: "Looking." }, { type: "tool_use", id: "x1", name: "Grep", input: { pattern: "foo" } }] } },
    ];
    for (const m of turn) observeClaudeCodeMessage("cc-before", "s", m);
    const before = structuredClone(shown("t-agent")[0]);
    await reload("cc-replay", [{ ...before, id: "t-agent2", runId: "cc-replay" }], { busy: true });
    for (const m of turn) out("cc-replay", m.task_id ? { ...m, task_id: "t-agent2" } : m);
    out("cc-replay", { type: "assistant", parent_tool_use_id: "tu-1", message: { content: [{ type: "text", text: "Found it." }] } });
    expect(shown("t-agent2")).toHaveLength(1);
    expect(shown("t-agent2")[0].activity).toEqual([...before.activity!, { kind: "text", text: "Found it.\n\n" }]);
  });

  // The command's end wakes Claude Code, whose short turn can be over before the page is back.
  it("shows the turn a task woke it with, ended while the page reloaded", async () => {
    const wakes: Json[] = [];
    const stop = onClaudeCodeWake((sessionId, opts) => wakes.push({ sessionId, ...opts }) > 0);
    fake.attached = [];
    await reload("cc-missed", [task("cc-missed", "t-missed")], { missedTurn: true });
    expect(fake.attached).toEqual([{ runId: "cc-missed", replay: true }]);
    out("cc-missed", { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "Pushed." }] } });
    await settle();
    stop();
    expect(wakes).toEqual([{ sessionId: "s-cc-missed", chatKey: "chat-t", resumed: true }]);
  });

  it("doesn't take a background task's lines for a turn cut by the reload", async () => {
    await reload("cc-lines", [task("cc-lines", "t-lines")], { busy: true });
    expect(live.get("s-cc-lines")?.resumed).toBe(false);
  });
});
