import { invoke } from "@/lib/ipc";
import { isTauri } from "./paths";
import { joinPath } from "./catalog";
import { listInstalled } from "./install";
import { getEnabledPlugins } from "./pluginSettings";

export interface RawPluginSkill {
  name: string;
  dir: string;
  content: string;
  plugin: string;
}

let memo: RawPluginSkill[] | null = null;

export function clearPluginComponentsCache(): void {
  memo = null;
}

export async function loadPluginRawSkills(): Promise<RawPluginSkill[]> {
  if (!isTauri) return [];
  if (memo) return memo;

  const [installed, enabledIds] = await Promise.all([listInstalled(), getEnabledPlugins()]);
  const enabledSet = new Set(enabledIds);
  const enabled = installed.filter((p) => enabledSet.has(p.id));

  const found = enabled.length
    ? await invoke<{ name: string; content: string }[][]>("nyxs_plugin_skills", { roots: enabled.map((p) => p.installLocation) })
    : [];
  const out = enabled.flatMap((p, i): RawPluginSkill[] =>
    (found?.[i] ?? []).map(({ name, content }) => ({ name, dir: joinPath(p.installLocation, "skills", name), content, plugin: p.id })),
  );

  memo = out;
  return out;
}
