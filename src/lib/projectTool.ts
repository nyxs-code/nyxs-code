import { invoke } from "@/lib/ipc";

/** A command-line tool of an npm package. */
export interface NpmTool {
  package: string;
  tool: string;
}

interface ToolCommand {
  command: string;
  env: Record<string, string> | undefined;
}

/** The ones that only worked through npx, by workspace and tool: they go straight to it. */
const npxOnly = new Set<string>();

export const forgetNpxOnly = (): void => npxOnly.clear();

/** The same command with `node` running the project's own copy of the tool; null when it can't be
 *  told that npx would run that one (see `local_tool.rs`). */
async function withoutNpx(workspace: string, { command, env }: ToolCommand, npm: NpmTool, envRef: (name: string) => string): Promise<ToolCommand | null> {
  const prefix = `npx --no-install ${npm.tool} `;
  if (!command.startsWith(prefix)) return null;
  const script = await invoke<string | null>("agent_local_tool", { workspace, ...npm }).catch(() => null);
  if (typeof script !== "string" || !script) return null;
  // In a variable, like the file's name: a folder's name is no shell text either.
  return { command: `node "${envRef("NYXS_TOOL")}" ${command.slice(prefix.length)}`, env: { ...env, NYXS_TOOL: script } };
}

/**
 * Runs a check's or formatter's command. One of an npm tool runs it directly, since `npx` takes some
 * 0.4 s to find it, and again through `npx` when that didn't work: what it says is then what counts.
 */
export async function runProjectTool<R>(o: ToolCommand & {
  workspace: string;
  npm: NpmTool | undefined;
  envRef: (name: string) => string;
  run: (c: ToolCommand) => Promise<R>;
  worked: (res: R) => boolean;
}): Promise<R> {
  const asWritten = { command: o.command, env: o.env };
  const key = `${o.workspace}::${o.npm?.tool}`;
  const direct = o.npm && !npxOnly.has(key) ? await withoutNpx(o.workspace, asWritten, o.npm, o.envRef) : null;
  if (!direct) return o.run(asWritten);
  const res = await o.run(direct).catch(() => null);
  if (res !== null && o.worked(res)) return res;
  const again = await o.run(asWritten);
  if (o.worked(again)) npxOnly.add(key);
  return again;
}
