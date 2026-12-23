import { listen } from "@tauri-apps/api/event";
import { invoke } from "@/lib/ipc";
import { stuckAdvice } from "./commandBackground";

/**
 * Claude Code's commands that already failed and only wait. It runs them itself and tells how they
 * went at the end, but Rust reads what they print meanwhile (`stuck_watch.rs`) and says when one
 * printed an error and stopped there. Nyxs then has it moved to the background
 * (claudeCodeProcesses.ts), which gives the model its turn back, and tells the model why.
 */

type Json = Record<string, unknown>;

export interface StuckCommand {
  runId: string;
  toolUseId: string;
  taskId: string;
  error: string;
  /** The end of what it printed. */
  output: string;
  outputFile: string;
}

const COMMAND_TOOLS = new Set(["Bash", "PowerShell"]);
/** The commands moved for this, by their tool call, until their result is read. */
const stuck = new Map<string, StuckCommand>();
/** The calls Rust is ready to watch. */
const prepared = new Set<string>();

/** Before a command runs: Rust notes which processes were there already. */
export async function prepareStuckWatch(runId: string, toolUseId: unknown, tool: unknown, input: Json): Promise<void> {
  if (typeof toolUseId !== "string" || !COMMAND_TOOLS.has(String(tool)) || input.run_in_background === true) return;
  prepared.add(toolUseId);
  await invoke("claude_code_stuck_prepare", { runId, toolUseId }).catch(() => undefined);
}

/** Claude Code announces a command that is taking a moment: from here on its output is followed. */
export function watchAnnouncedCommand(runId: string, sessionId: string | undefined, msg: Json): void {
  if (msg.type !== "system" || msg.subtype !== "task_started" || msg.is_backgrounded !== false || !sessionId) return;
  const { tool_use_id: toolUseId, task_id: taskId } = msg;
  if (typeof toolUseId !== "string" || typeof taskId !== "string" || !prepared.has(toolUseId)) return;
  void invoke("claude_code_stuck_watch", { runId, sessionId, toolUseId, taskId }).catch(() => undefined);
}

/** The command ended, or moved to the background: nothing left to notice. */
export function endStuckWatch(toolUseId: unknown): void {
  if (typeof toolUseId !== "string" || !prepared.delete(toolUseId)) return;
  void invoke("claude_code_stuck_forget", { toolUseId }).catch(() => undefined);
}

let listening = false;
/** `move` puts the command in the background; false when it couldn't (it had just ended). */
export function onStuckCommand(move: (command: StuckCommand) => Promise<boolean>): void {
  if (listening) return;
  listening = true;
  void listen<StuckCommand>("claude-command-stuck", ({ payload }) => {
    if (!prepared.has(payload.toolUseId)) return;
    // Noted first: its result can come before the answer to the request.
    stuck.set(payload.toolUseId, payload);
    void move(payload).then((moved) => {
      if (!moved) stuck.delete(payload.toolUseId);
    });
  }).catch(() => {
    listening = false;
  });
}

/** What the model is told with the command's result; null for any other call, and for one that ended
 *  by itself just as it was going to be moved. */
export function stuckNoteFor(toolUseId: unknown, response: unknown): string | null {
  const s = typeof toolUseId === "string" ? stuck.get(toolUseId) : undefined;
  if (!s || (response as Json | undefined)?.backgroundTaskId !== s.taskId) return null;
  return `Nyxs, not the user, moved this command to the background, where it keeps running as task ${s.taskId}. ${stuckAdvice(s.error, "TaskStop")}`;
}

/** The command's result was read: what its row in the chat shows of it, once. The result of one that
 *  moved names its task. */
export function takeStuckCommand(toolUseId: string, result: string): StuckCommand | undefined {
  const s = stuck.get(toolUseId);
  stuck.delete(toolUseId);
  return s && result.includes(s.taskId) ? s : undefined;
}

/** Test hook. */
export const __resetStuckForTests = (): void => {
  stuck.clear();
  prepared.clear();
  listening = false;
};
