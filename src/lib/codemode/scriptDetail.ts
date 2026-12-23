/** What the chat keeps of a script's run, for its row. Apart from the tool, so the chat doesn't load it. */

export const SCRIPT_TOOL_NAME = "Script";

/** The calls a script made to one tool. */
export interface ScriptCalls {
  name: string;
  count: number;
  /** How many of them failed or were refused. */
  failed: number;
}

export interface ScriptDetail {
  code: string;
  calls?: ScriptCalls[];
  /** The script itself ended with an error. */
  failed?: boolean;
}

/** What the tool returns: `value` is what the model reads. */
export interface ScriptOutput {
  value: string;
  script: { calls: ScriptCalls[]; failed: boolean };
}

const MAX_CODE_CHARS = 20_000;

/** The script as written, without the Markdown fence some models put around it. */
export function scriptSource(code: unknown): string {
  const text = String(code ?? "");
  return /^\s*```[\w-]*\r?\n([\s\S]*?)\r?\n?```\s*$/.exec(text)?.[1] ?? text;
}

export function scriptDetailOf(input: unknown): ScriptDetail {
  const code = scriptSource((input as { code?: unknown } | null)?.code).trim();
  return { code: code.length > MAX_CODE_CHARS ? `${code.slice(0, MAX_CODE_CHARS)}\n…` : code };
}

export function scriptResultOf(output: unknown): ScriptOutput["script"] | null {
  const script = (output as Partial<ScriptOutput> | null)?.script;
  return script && Array.isArray(script.calls) ? script : null;
}

export const totalCalls = (calls: ScriptCalls[]): number => calls.reduce((n, c) => n + c.count, 0);
