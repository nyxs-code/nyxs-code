import type { ModelMessage } from "ai";
import { invoke } from "@/lib/ipc";
import type { PermissionMode } from "@/components/ui/claude-style-chat-input";
import { streamChat, type CacheStats } from "@/lib/ai";
import { getActiveModels, getModel, runsInCli, type ModelInfo } from "@/lib/models";
import { checkPermission, loadFileRules, describePermission } from "@/lib/permissions";
import { commandLetThrough, permitCommand } from "@/lib/commandPermits";
import { isCloudPath } from "@/lib/remote";
import { loadSelectedModel, loadSettings } from "@/lib/settings";
import { getMergedSettings, setSettingsWorkspace } from "@/lib/settingsRuntime";
import { runCloudTurn, type CloudJob } from "./cloudWorker";
import { describeFailure } from "./headlessFailure";

export interface HeadlessArgs {
  prompt: string;
  format: "text" | "json";
  cwd: string;
  model?: string | null;
  permissionMode?: string | null;
  /** `--max-steps`: the most model steps the run may take. */
  maxSteps?: number | null;
  /** `--timeout`, or its default: the most seconds the run may take. */
  timeout?: number | null;
  /** `--save-session <file>`: write the run's transcript there (see HeadlessSession). */
  saveSession?: string | null;
  /** `--job`: one turn of a cloud thread (cloudWorker.ts); its run replaces this one. */
  job?: CloudJob | null;
  /** Why the `--job` input couldn't be used. */
  jobError?: string | null;
  /** The cloud thread's saved conversation, when an earlier turn ran. */
  resume?: string | null;
  /** The folder that persists between a cloud thread's turns (`/work`). */
  workDir?: string | null;
  /** `GITHUB_TOKEN` is set for the cloud turn. */
  githubToken?: boolean;
  /** `--host`: the cloud sessions of an account (src/host); nothing else here applies. */
  host?: boolean;
}

/** What `--save-session` writes: the run as an eval can check it. `events` are the same objects
 *  `--format json` prints; `messages` are the model messages the turn saved, tool calls and
 *  results included. */
export interface HeadlessSession {
  version: 1;
  startedAt: string;
  durationMs: number;
  model: string;
  cwd: string;
  permissionMode: PermissionMode;
  maxSteps: number | null;
  prompt: string;
  status: "ok" | "error";
  error?: string;
  events: Record<string, unknown>[];
  messages: ModelMessage[];
  result: { text: string; usage: CacheStats | null; denied: string[] } | null;
}

/** What a headless run talks to, swapped in tests. */
export interface HeadlessDeps {
  chat: typeof streamChat;
  now: () => number;
}

/** How long a turn stopped for its time may take to end before the run leaves it behind. */
const STOP_GRACE_MS = 10_000;

const MODES: PermissionMode[] = ["ask", "acceptEdits", "plan", "auto", "skip"];

export function stripStreamMarkers(text: string): string {
  return text
    .replace(/⟦TOOLEND⟧[\s\S]*?⟦\/TOOLEND⟧/g, "")
    .replace(/⟦TOOL⟧[\s\S]*?⟦\/TOOL⟧/g, "")
    .replace(/⟦REASONING⟧[\s\S]*?⟦\/REASONING⟧/g, "")
    .replace(/⟦TODO⟧|⟦PLAN⟧/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function headlessPermissionMode(value: string | null | undefined): PermissionMode {
  return MODES.includes(value as PermissionMode) ? (value as PermissionMode) : "acceptEdits";
}

/** Models a headless run can use: API models and Claude Code. The other agent CLIs take no step
 *  limit and keep their own sessions, so evals can't drive them the same way. */
export function headlessCanUse(model: ModelInfo): boolean {
  return model.provider === "claude-code" || !runsInCli(model.provider);
}

export async function runHeadless(args: HeadlessArgs, deps: HeadlessDeps = { chat: streamChat, now: Date.now }): Promise<void> {
  if (args.host) {
    const { runHost } = await import("./host");
    await runHost();
    return;
  }
  if (args.job || args.jobError) {
    await runCloudTurn(args);
    return;
  }
  const json = args.format === "json";
  const write = (text: string, stderr = false) => invoke("nyxs_headless_write", { text, stderr }).catch(() => undefined);
  const events: Record<string, unknown>[] = [];
  const event = (obj: Record<string, unknown>) => {
    events.push(obj);
    return json ? write(`${JSON.stringify(obj)}\n`) : Promise.resolve(undefined);
  };
  const say = (line: string) => (json ? Promise.resolve(undefined) : write(`${line}\n`, true));
  const exit = (code: number) => invoke("nyxs_headless_exit", { code });

  if (isCloudPath(args.cwd)) {
    const message = `${args.cwd} is in the Nyxs cloud, and a run from this computer can't work there. Start a session in that folder from the app.`;
    await event({ type: "error", message });
    await say(`nyxs: ${message}`);
    await exit(2);
    return;
  }

  const settings = loadSettings();
  const available = getActiveModels(settings).filter(headlessCanUse);
  if (args.model && !getModel(args.model, settings)) {
    const list = available.map((m) => m.id).join(", ");
    await event({ type: "error", message: `Unknown model ${args.model}`, available: available.map((m) => m.id) });
    await say(`nyxs: unknown model ${args.model}. Available: ${list}`);
    await exit(2);
    return;
  }
  const wanted = args.model || loadSelectedModel();
  const model = (wanted && getModel(wanted, settings)) || available[0];
  if (!model || !headlessCanUse(model)) {
    await event({ type: "error", message: "No usable model. Pass --model provider:model (an API model or Claude Code) or pick one in the app first." });
    await say("nyxs: no usable model. Pass --model provider:model (an API model or Claude Code) or pick one in the app first.");
    await exit(2);
    return;
  }

  const mode = headlessPermissionMode(args.permissionMode);
  const maxSteps = args.maxSteps && args.maxSteps > 0 ? args.maxSteps : null;
  // The project's settings, as the app would apply them there: an untrusted project's allow
  // rules, hooks and MCP servers stay off (there's no one to ask), its deny rules apply.
  setSettingsWorkspace(args.cwd || null);
  await getMergedSettings();
  const rules = loadFileRules();
  const denied: string[] = [];
  const started = deps.now();
  await event({ type: "start", model: model.id, cwd: args.cwd, permissionMode: mode, ...(maxSteps ? { maxSteps } : {}) });

  let usage: CacheStats | null = null;
  let messages: ModelMessage[] = [];
  const seenTools = new Set<string>();
  let full = "";
  let failure: string | null = null;
  // A provider that never answers left the process running for good, with nobody to see it.
  const seconds = args.timeout && args.timeout > 0 ? args.timeout : null;
  const stop = new AbortController();
  const timers: ReturnType<typeof setTimeout>[] = [];
  const overdue = new Promise<never>((_, reject) => {
    if (!seconds) return;
    const late = new Error(`stopped after ${seconds} s (--timeout)`);
    timers.push(setTimeout(() => {
      stop.abort(late);
      timers.push(setTimeout(() => reject(late), STOP_GRACE_MS));
    }, seconds * 1000));
  });
  try {
    const turn = deps.chat({
      modelId: model.id,
      history: [{ role: "user", content: args.prompt }],
      settings,
      workspace: args.cwd,
      planMode: mode === "plan",
      confirmBeforeWrite: false,
      onChunk: () => undefined,
      onTool: (id, detail) => {
        if (detail.streaming || seenTools.has(id)) return;
        seenTools.add(id);
        void event({ type: "tool", id, name: detail.name, detail: detail.detail });
        void say(`→ ${detail.name}${detail.detail ? ` ${detail.detail}` : ""}`);
      },
      onTodos: (todos) => void event({ type: "todos", todos }),
      onCacheStats: (stats) => {
        // What a chat's next turn needs of this one; a run has no next turn.
        const { lastRequest: _, ...spent } = stats;
        usage = spent;
      },
      onOutputLimit: (hit) => {
        void event({ type: "output_limit", ...hit });
        const limit = hit.limit ? ` (${hit.limit} tokens; raise generation.maxOutputTokens in settings.json)` : "";
        void say(
          hit.cut
            ? `! the reply was cut off: the model ran out of output tokens${limit}`
            : `! the model ran out of output tokens while thinking and was asked to act${limit}`,
        );
      },
      onReplyStopped: (stop) => {
        void event({ type: "reply_stopped", ...stop });
        const category = stop.category ? ` (${stop.category})` : "";
        void say(
          stop.reason === "safety"
            ? `! the provider's safety filter stopped the reply${category}`
            : "! the reply was stopped: it didn't match the required output format",
        );
      },
      // Each call carries the turn's messages so far (an injected message splits them in parts).
      onMessages: (msgs, segment) => {
        messages = segment ? [...messages, ...msgs] : msgs;
      },
      gate: async (toolName, input) => {
        const verdict = checkPermission(toolName, input, mode, rules);
        if (verdict === "allow" && (await permitCommand(toolName, input, args.cwd, commandLetThrough(toolName, input, mode, rules))) === "granted") return true;
        const what = describePermission(toolName, input);
        denied.push(what);
        void event({ type: "permission_denied", tool: toolName, detail: what });
        void say(`✗ not allowed in ${mode} mode: ${what}`);
        return false;
      },
      askUser: async () => null,
      effort: "medium",
      sessionKey: `headless-${started}`,
      signal: stop.signal,
      ...(maxSteps ? { maxSteps } : {}),
    });
    full = await Promise.race([turn, overdue]);
    // One that's stopped ends as if it were done, with what it had.
    if (stop.signal.aborted) failure = describeFailure(stop.signal.reason);
  } catch (err) {
    failure = describeFailure(stop.signal.aborted ? stop.signal.reason : err);
  } finally {
    timers.forEach(clearTimeout);
  }

  const text = failure === null ? stripStreamMarkers(full) : "";
  if (failure !== null) {
    await event({ type: "error", message: failure });
    await say(`nyxs: ${failure}`);
  } else if (json) await event({ type: "result", text, usage, denied });
  else await write(`${text}\n`);

  if (args.saveSession) {
    const session: HeadlessSession = {
      version: 1,
      startedAt: new Date(started).toISOString(),
      durationMs: Math.max(0, deps.now() - started),
      model: model.id,
      cwd: args.cwd,
      permissionMode: mode,
      maxSteps,
      prompt: args.prompt,
      status: failure === null ? "ok" : "error",
      ...(failure !== null ? { error: failure } : {}),
      events,
      messages,
      result: failure === null ? { text, usage, denied } : null,
    };
    try {
      const where = await invoke<string>("nyxs_headless_save_session", { json: `${JSON.stringify(session, null, 2)}\n` });
      await say(`nyxs: session saved to ${where}`);
    } catch (err) {
      await say(`nyxs: couldn't save the session: ${err instanceof Error ? err.message : String(err)}`);
      if (failure === null) {
        await exit(1);
        return;
      }
    }
  }
  await exit(failure === null ? 0 : 1);
}
