import { invoke } from "@/lib/ipc";

const MAX_CHARS = 6000;
export const NESTED_TAG_RE = /<nested-instructions path="([^"]+)">/g;

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

function parentDir(p: string): string | null {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : null;
}

export function nestedInstructionDirs(filePath: string, workspace: string): string[] {
  const root = norm(workspace);
  const dirs: string[] = [];
  let dir = parentDir(filePath);
  while (dir) {
    const n = norm(dir);
    if (n === root || !n.startsWith(`${root}/`)) break;
    dirs.push(dir);
    dir = parentDir(dir);
  }
  return dirs;
}

export async function nestedInstructionsFor(
  filePath: string,
  workspace: string,
  seen: Set<string>,
  scope: string,
): Promise<string> {
  const dirs = nestedInstructionDirs(filePath, workspace).filter((dir) => !seen.has(norm(dir)));
  if (!dirs.length) return "";
  // Before waiting, so another Read of the same step doesn't attach them too.
  for (const dir of dirs) seen.add(norm(dir));
  const found = await invoke<({ name: string; text: string } | null)[]>("agent_folder_instructions", { dirs, scope }).catch(() => null);
  const blocks: string[] = [];
  for (const [i, dir] of dirs.entries()) {
    const file = found?.[i];
    if (!file?.text.trim()) continue;
    const { name, text } = file;
    const body = text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n[… truncated]` : text;
    blocks.unshift(
      `<nested-instructions path="${norm(dir)}">\nInstructions for files under ${dir} (from ${name}). Follow them when working there.\n\n${body.trim()}\n</nested-instructions>`,
    );
  }
  return blocks.join("\n\n");
}

export function seenNestedDirs(texts: Iterable<string>): Set<string> {
  const seen = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(NESTED_TAG_RE)) seen.add(m[1]);
  return seen;
}
