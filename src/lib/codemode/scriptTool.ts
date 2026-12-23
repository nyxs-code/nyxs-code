import { asSchema, tool, type ToolSet } from "ai";
import { z } from "zod";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { buildToolDetail, patchFileStats } from "@/lib/toolDetail";
import { reportToolProgress } from "@/lib/toolProgress";
import { APPLY_PATCH_TOOL_NAME } from "@/tools/ApplyPatch/tool";
import { wasRefused } from "@/tools/gate";
import { truncateMiddle } from "@/tools/limits";
import type { ScriptCallOptions } from "@/tools/scriptCall";
import { groupNamed, rankDeferredTools, toolGroupLines, type DeferredToolInfo } from "@/tools/ToolSearch/prompt";
import { declareTool, scriptName } from "./declare";
import { runScript, type ScriptHost } from "./sandbox";
import { scriptSource, totalCalls, type ScriptCalls, type ScriptOutput } from "./scriptDetail";

/** What the model reads of a script: enough for a table, little enough that filtering pays. */
const MAX_RESULT_CHARS = 40_000;
/** A server's tools come with their whole descriptions up to this size; past it, one line each. */
const MAX_WHOLE_CHARS = 12_000;
const MAX_API_CHARS = 40_000;

const EDITING_TOOLS = new Set(["Write", "Edit", "MultiEdit", APPLY_PATCH_TOOL_NAME]);
const FAILED_ANSWER = /^(?:Permission denied|ERROR\b|Error: |Blocked by a PreToolUse hook|Not run: |Command not run: |Tool reported an error:|WebFetch failed |WebFetch: \S+ returned |WebSearch failed |Failed to read |\w+ is blocked: plan mode|Bash is limited to read-only commands in plan mode)/;

type Execute = (input: unknown, options: unknown) => unknown;

export interface ScriptToolOptions {
  /** The turn's tools, read when the script calls one: the turn's guards (permissions, hooks,
   *  repeated calls) go around them after this tool is made. */
  tools: ToolSet;
  /** The names a script may call. */
  names: string[];
  /** The callable tools whose schema isn't in the prompt, and what each group is for. */
  hidden: DeferredToolInfo[];
  groupSummaries: Record<string, string>;
  /** The model already reads the list of hidden tools, in ToolSearch's description. */
  listed: boolean;
  workspace?: string | null;
  /** A file a script changed, with its lines, for the turn's changes card. */
  onEdit?: (edit: { path: string; added: number; removed: number }) => void;
  run?: typeof runScript;
}

function description(o: ScriptToolOptions): string {
  const hidden = new Set(o.hidden.map((t) => t.name));
  const atHand = o.names.filter((n) => !hidden.has(n)).map(scriptName);
  return `Run a JavaScript script that calls your other tools and returns only what you need. The results of its calls stay out of your context: you read just what the script prints or returns.

Use it when a task takes many calls or returns much more than you need: the same call over a list, joining or filtering data of a connector, counting or searching across many files. Don't use it for one or two calls, or when you must read the content yourself (before editing a file, for one).

- The code is the body of an async function: \`await\` and \`return\` work at the top. Plain JavaScript, no imports, no network, files or timers of its own.
- \`await tools.Name(args)\` calls a tool with the same arguments as a direct call. Run independent calls together with \`Promise.all\` (8 run at once). A failed or refused call throws; use \`Promise.allSettled\` to keep the rest.
- What a call gives: connectors' tools, parsed JSON when they answer JSON, else text. \`Read\`, the file's text without line numbers. \`Glob\` and \`ListDir\`, an array of paths. \`Bash\`, \`{ exit_code, output }\`. The others, their text.
- Calls are real and ask the user for the same permissions; what ran before an error is not undone.
- \`return value\` or \`console.log(value)\` gives you the result, up to ${MAX_RESULT_CHARS} characters: return a summary, not raw data.
- You don't know the shape of a connector's answer until you see one: when unsure, first run a script that returns one item, then the whole.

Callable: ${atHand.join(", ") || "none directly"}.${
    o.hidden.length
      ? `\nAlso ${o.listed ? "every deferred tool ToolSearch lists that is a connector's or one of these" : "the ones below"}, without activating it. Get its arguments with \`return await api("server name")\`, \`api("tool name")\` or \`api("words to search")\`.${o.listed ? "" : `\n${toolGroupLines(o.hidden, o.groupSummaries).join("\n")}`}`
      : ""
  }

Example:
const files = await tools.Glob({ pattern: "src/**/*.ts" });
const texts = await Promise.all(files.map((file_path) => tools.Read({ file_path })));
return files.map((f, i) => [f, texts[i].split("\\n").length]).sort((a, b) => b[1] - a[1]).slice(0, 10);`;
}

const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The tool a script means by `name`: exact, written as an identifier or in another case, or a
 *  connector's tool by its own name when only one has it. */
export function findTool(names: string[], name: string): string | undefined {
  if (names.includes(name)) return name;
  const same = names.filter((n) => scriptName(n) === name);
  if (same.length === 1) return same[0];
  const want = flat(name);
  const alike = names.filter((n) => flat(n) === want);
  if (alike.length === 1) return alike[0];
  const own = names.filter((n) => n.startsWith("mcp__") && flat(n.split("__").slice(2).join("__")) === want);
  return own.length === 1 ? own[0] : undefined;
}

function unknownTool(o: ScriptToolOptions, name: string): string {
  if (o.tools[name]) return `${name} can't be called from a script: call it directly.`;
  const like = rankDeferredTools(o.names.map((n) => ({ name: n, summary: "" })), name.replace(/([a-z])([A-Z])/g, "$1 $2"), 5);
  return `There is no tool "${name}".${like.length ? ` Did you mean ${like.map((t) => scriptName(t.name)).join(", ")}?` : ""} Look it up with api("${name}").`;
}

/** A tool's answer as a script wants it; a failed call's throws. */
export function scriptValue(name: string, output: unknown): unknown {
  const o = output as { __mcpContent?: boolean; text?: unknown; __readImage?: boolean; value?: unknown } | null;
  if (o && typeof o === "object") {
    if (o.__readImage) throw new Error("A script can't look at a picture: call Read on it directly.");
    if (o.__mcpContent) return scriptValue(name, `${String(o.text ?? "")}\n[pictures in the answer were left out]`.trim());
    return typeof o.value === "string" ? scriptValue(name, o.value) : JSON.parse(JSON.stringify(output));
  }
  if (typeof output !== "string") return output ?? null;
  if (wasRefused(output) || FAILED_ANSWER.test(output)) throw new Error(output.slice(0, 2000));
  if (name === "Bash") {
    const m = /^\[exit code: (-?\d+|null)[^\]]*\]\n?/.exec(output);
    return m ? { exit_code: m[1] === "null" ? null : Number(m[1]), output: output.slice(m[0].length) } : { exit_code: null, output };
  }
  if (name.startsWith("mcp__") && /^\s*[[{]/.test(output)) {
    try {
      return JSON.parse(output);
    } catch {
      return output;
    }
  }
  return output;
}

async function schemaOf(tools: ToolSet, name: string): Promise<unknown> {
  return asSchema(tools[name].inputSchema as Parameters<typeof asSchema>[0]).jsonSchema;
}

async function describeApi(o: ScriptToolOptions, query: unknown): Promise<string> {
  const about = (name: string) => String((o.tools[name] as { description?: string }).description ?? "");
  const declare = async (name: string, whole: boolean) => declareTool(name, about(name), await schemaOf(o.tools, name), whole);
  const list = async (names: string[]) => {
    const whole = (await Promise.all(names.map((n) => declare(n, true)))).join("\n\n");
    if (whole.length <= MAX_WHOLE_CHARS || names.length === 1) return whole.slice(0, MAX_API_CHARS);
    const short = (await Promise.all(names.map((n) => declare(n, false)))).join("\n");
    return short.length <= MAX_API_CHARS ? short : `${names.length} tools; ask for one by name:\n${names.map(scriptName).join("\n")}`;
  };
  const wanted = (Array.isArray(query) ? query : [query]).map(String).filter((q) => q.trim());
  if (!wanted.length) return `Tools: ${o.names.map(scriptName).join(", ")}`;
  const parts: string[] = [];
  for (const q of wanted) {
    const exact = findTool(o.names, q);
    const group = groupNamed(o.hidden, q);
    const server = o.names.filter((n) => n.startsWith("mcp__") && flat(n.split("__")[1] ?? "") === flat(q));
    const hits = exact ? [exact] : group ? o.hidden.filter((t) => t.group === group).map((t) => t.name) : server;
    if (hits.length) parts.push(await list(hits));
    else {
      const found = rankDeferredTools(o.names.map((name) => ({ name, summary: about(name).slice(0, 300) })), q, 6);
      parts.push(found.length ? await list(found.map((t) => t.name)) : `No tool matches "${q}".`);
    }
  }
  return parts.join("\n\n");
}

/** Lines the call changes, read before it runs: after it there is nothing to compare with. */
async function editsOf(name: string, input: unknown, workspace: string | null | undefined): Promise<{ path: string; added: number; removed: number }[]> {
  if (!EDITING_TOOLS.has(name)) return [];
  if (name === APPLY_PATCH_TOOL_NAME) return patchFileStats(String((input as { input?: unknown })?.input ?? ""));
  const d = await buildToolDetail(name, input, workspace ?? undefined).catch(() => null);
  return d ? [{ path: d.detail, added: d.added ?? 0, removed: d.removed ?? 0 }] : [];
}

/** Answers what a script asks for with the turn's own tools, and counts its calls. */
function hostOf(o: ScriptToolOptions, options: { toolCallId?: string; messages?: unknown; abortSignal?: AbortSignal }, calls: Map<string, ScriptCalls>): ScriptHost {
  let seq = 0;
  const report = () => {
    const n = totalCalls([...calls.values()]);
    const t = getTranslations(getLanguage()).message;
    reportToolProgress(options.toolCallId, n === 1 ? t.scriptCallsOne : t.scriptCalls.replace("{n}", String(n)));
  };
  return async (kind, asked, args, signal) => {
    if (kind === "api") return describeApi(o, args);
    const name = findTool(o.names, asked);
    if (!name) throw new Error(unknownTool(o, asked));
    const count = calls.get(name) ?? { name, count: 0, failed: 0 };
    calls.set(name, count);
    count.count++;
    report();
    try {
      const def = o.tools[name];
      const checked = await asSchema(def.inputSchema as Parameters<typeof asSchema>[0]).validate?.(args);
      if (checked && !checked.success) throw new Error(`Wrong arguments for ${scriptName(name)}: ${checked.error.message.slice(0, 600)}`);
      const input = checked?.success ? checked.value : args;
      const edits = await editsOf(name, input, o.workspace);
      const callOptions: ScriptCallOptions & Record<string, unknown> = {
        ...options,
        toolCallId: `${options.toolCallId ?? "script"}.${++seq}`,
        abortSignal: options.abortSignal ? AbortSignal.any([options.abortSignal, signal]) : signal,
        fromScript: true,
      };
      const value = scriptValue(name, await (def.execute as Execute)(input, callOptions));
      for (const edit of edits) o.onEdit?.(edit);
      return value;
    } catch (e) {
      count.failed++;
      throw e;
    }
  };
}

/** The Script tool: the model writes a script that calls the turn's other tools, and reads only
 *  what it returns. Each call goes through the same permissions and hooks as a direct one. */
export function createScriptTool(o: ScriptToolOptions) {
  return tool({
    description: description(o),
    inputSchema: z.object({
      title: z.string().describe("What the script does, in 3 to 7 words and in the user's language. The user sees it as the call's title."),
      code: z.string().describe("The JavaScript to run: the body of an async function."),
    }),
    execute: async ({ code }, options): Promise<ScriptOutput> => {
      const calls = new Map<string, ScriptCalls>();
      const { ok, output, error } = await (o.run ?? runScript)(scriptSource(code), hostOf(o, options, calls), options.abortSignal);
      const made = [...calls.values()];
      const total = totalCalls(made);
      const text = truncateMiddle(output, MAX_RESULT_CHARS, 2 / 3);
      const value = ok
        ? text || `(The script finished after ${total} calls and returned nothing. Return or print what you need to know.)`
        : `${text ? `${text}\n\n` : ""}The script failed: ${error}${total ? `\nIt had made ${total} calls (${made.map((c) => `${scriptName(c.name)} ×${c.count}`).join(", ")}); what they did stays done.` : ""}`;
      return { value, script: { calls: made, failed: !ok } };
    },
    toModelOutput: ({ output }) => ({ type: "text", value: output.value }),
  });
}
