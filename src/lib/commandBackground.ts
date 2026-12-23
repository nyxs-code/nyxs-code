import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@/lib/ipc";
import { listen } from "@tauri-apps/api/event";
import { getClaudeCodeTasks, subscribeClaudeCodeTasks } from "./claudeCodeTasks";

/**
 * Moving the agent's running commands to the background: the reply's
 * "Run in background" action and Ctrl+B move the commands a session has running now
 * (`agent_run_to_background`), and a command that reaches its time limit, or that printed an
 * error and only waits since (`shell/stuck.rs`), moves there by itself instead of being stopped. A moved command goes on as a background shell; its result says so.
 */

const running = new Map<string, Set<string>>();
const listeners = new Set<() => void>();

function changed() {
  for (const l of listeners) l();
}

/** A Bash command of `sessionId` that can move started (`runId`), or ended or moved (`done`). */
export function noteMovableCommand(sessionId: string | undefined, runId: string, done = false): void {
  if (!sessionId) return;
  const set = running.get(sessionId) ?? new Set<string>();
  if (done) set.delete(runId);
  else set.add(runId);
  if (set.size) running.set(sessionId, set);
  else running.delete(sessionId);
  changed();
}

export function hasMovableCommand(sessionId: string | undefined): boolean {
  return !!sessionId && (running.get(sessionId)?.size ?? 0) > 0;
}

export function useHasMovableCommand(sessionId: string | undefined): boolean {
  // The value itself as the snapshot: the React Compiler would keep a getter's first answer.
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => hasMovableCommand(sessionId),
  );
}

/** Moves every command `sessionId` has running now to the background. False when there was none. */
export function moveCommandsToBackground(sessionId: string | undefined): boolean {
  const ids = sessionId ? [...(running.get(sessionId) ?? [])] : [];
  for (const runId of ids) void invoke("agent_run_to_background", { runId }).catch(() => undefined);
  return ids.length > 0;
}

/** What Rust says about a command that moved. */
export interface Moved {
  shell_id: string;
  by_timeout: boolean;
  /** The error it printed before it went quiet, when that moved it. */
  stuck?: string;
}

const MARK = /\[moved to the background: (\S+), (?:by the user|after its time limit of (\d+) ms|stuck after an error: (.*))\]$/m;

/** The first line of a moved command's result; the chip finds the move by it. */
export function movedLine(moved: Moved, timeoutMs: number): string {
  return `[moved to the background: ${moved.shell_id}, ${moved.stuck ? `stuck after an error: ${moved.stuck}` : moved.by_timeout ? `after its time limit of ${timeoutMs} ms` : "by the user"}]`;
}

export function movedIn(text: string): { shellId: string; limitMs?: number; stuck?: string } | undefined {
  const m = MARK.exec(text);
  if (!m) return undefined;
  if (m[3]) return { shellId: m[1], stuck: m[3] };
  return m[2] ? { shellId: m[1], limitMs: Number(m[2]) } : { shellId: m[1] };
}

/** What an agent is told of a command stuck after an error, whoever runs it. It decides: the error
 *  may not matter, and the command may be waiting for something that does come. */
export function stuckAdvice(error: string, stopTool: string): string {
  return (
    `It printed an error and then nothing new for a while, with its processes idle, so it is probably waiting for something that won't happen. ` +
    `The error: ${error}\n` +
    `Decide now instead of waiting for it: if the error breaks what you wanted, stop it with ${stopTool} and fix the cause; ` +
    `if it doesn't matter, leave it and you'll be told when it ends.`
  );
}

/** How a moved command's shell ended, live: running until its exit event (or the list) says. */
const shellStatus = new Map<string, string>();
let watching = false;

function watchShells() {
  if (watching) return;
  watching = true;
  void listen<{ id: string; status: string; code: number | null }>("bg-shell-exit", (e) => {
    shellStatus.set(e.payload.id, e.payload.status === "killed" ? "killed" : e.payload.code === 0 ? "done" : "failed");
    changed();
  }).catch(() => undefined);
}

export type ShellEnd = "running" | "done" | "failed" | "killed" | "gone";

/** A command of Claude Code's is one of its tasks. */
function claudeEnd(shellId: string): ShellEnd | undefined {
  const status = getClaudeCodeTasks().find((t) => t.id === shellId)?.status;
  if (!status) return undefined;
  return status === "running" ? "running" : status === "completed" ? "done" : status === "failed" ? "failed" : "killed";
}

/** "gone": from before the app was last opened, so nobody knows how it ended. */
export function useShellEnd(shellId: string | undefined): ShellEnd {
  // The value itself as the snapshot: the React Compiler would keep a getter's first answer.
  const end = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      const off = subscribeClaudeCodeTasks(l);
      return () => {
        listeners.delete(l);
        off();
      };
    },
    () => (shellId ? (claudeEnd(shellId) ?? shellStatus.get(shellId)) : undefined),
  );
  useEffect(() => {
    if (!shellId) return;
    watchShells();
    if (shellStatus.has(shellId) || claudeEnd(shellId)) return;
    // Ended before this chip was on screen (a session opened later): the list says how.
    void invoke<{ id: string; status: string; code: number | null }[]>("agent_bg_list")
      .then((list) => {
        const sh = list.find((s) => s.id === shellId);
        if (!sh && !shellStatus.has(shellId)) {
          shellStatus.set(shellId, "gone");
          changed();
        } else if (sh && sh.status !== "running" && !shellStatus.has(shellId)) {
          shellStatus.set(shellId, sh.status === "killed" ? "killed" : sh.code === 0 ? "done" : "failed");
          changed();
        }
      })
      .catch(() => undefined);
  }, [shellId]);
  return (end as ShellEnd | undefined) ?? "running";
}
