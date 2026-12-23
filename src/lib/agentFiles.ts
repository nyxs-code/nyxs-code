import { invoke } from "@/lib/ipc";
import { homeDir } from "@tauri-apps/api/path";
import { homeFolderName } from "@/lib/paths";

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface FileAgentDef {
  name: string;
  description: string;
  whenToUse: string;
  tools?: string[];
  model?: string;
  color?: string;
  body: string;
  source: "project" | "user";
  dir: string;
}

function parseFrontmatter(content: string): { fm: Record<string, string>; body: string } {
  const normalized = content.replace(/^\uFEFF/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(normalized);
  if (!match) return { fm: {}, body: normalized };
  const fm: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    fm[m[1].toLowerCase()] = value;
  }
  return { fm, body: match[2] };
}

function parseToolList(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/^\[|\]$/g, "").trim();
  if (!cleaned || /^(all|\*|inherit)$/i.test(cleaned)) return undefined;
  const list = cleaned.split(/[\s,]+/).map((t) => t.trim()).filter(Boolean);
  return list.length ? list : undefined;
}

function firstParagraph(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim();
    if (t && !t.startsWith("#")) return t;
  }
  return "Custom sub-agent.";
}

interface AgentsDir {
  dir: string;
  source: "project" | "user";
}

function agentsIn({ dir, source }: AgentsDir, entries: { name: string; text: string }[]): FileAgentDef[] {
  const out: FileAgentDef[] = [];
  for (const { name: entry, text } of entries) {
    if (!text.trim()) continue;
    const { fm, body } = parseFrontmatter(text);
    const name = (fm.name || entry.replace(/\.md$/i, "")).trim();
    if (!name) continue;
    out.push({
      name,
      description: fm.description || firstParagraph(body),
      whenToUse: fm.when_to_use || fm["when-to-use"] || fm.whentouse || fm.description || firstParagraph(body),
      tools: parseToolList(fm.tools),
      model: fm.model?.trim() || undefined,
      color: fm.color?.trim() || undefined,
      body: body.trim(),
      source,
      dir,
    });
  }
  return out;
}

export async function loadAgentFiles(workspace: string | null): Promise<FileAgentDef[]> {
  if (!isTauri) return [];
  const dirs: AgentsDir[] = [];
  if (workspace) {
    dirs.push({ dir: `${workspace.replace(/[\\/]+$/, "")}/.nyxs/agents`, source: "project" });
  }
  try {
    const home = (await homeDir()).replace(/[\\/]+$/, "");
    dirs.push({ dir: `${home}/${homeFolderName()}/agents`, source: "user" });
  } catch {
    /* no home dir available */
  }
  const files = await invoke<{ name: string; text: string }[][]>("nyxs_markdown_files", { dirs: dirs.map((d) => d.dir) }).catch(() => null);
  const groups = dirs.map((d, i) => agentsIn(d, files?.[i] ?? []));
  const seen = new Set<string>();
  const merged: FileAgentDef[] = [];
  for (const group of groups) {
    for (const a of group) {
      if (seen.has(a.name)) continue;
      seen.add(a.name);
      merged.push(a);
    }
  }
  return merged;
}
