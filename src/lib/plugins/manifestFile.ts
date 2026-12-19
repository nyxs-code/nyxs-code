import { invoke } from "@/lib/ipc";
import { parsePluginManifest, type PluginManifest } from "./schema";

/** An installed plugin's manifest, from whichever of its usual places has one. */
export async function readManifest(installLocation: string): Promise<PluginManifest | null> {
  const paths = [".nyxs-plugin/plugin.json", ".claude-plugin/plugin.json", "plugin.json"].map((rel) => `${installLocation}/${rel}`);
  for (const raw of await invoke<string[]>("nyxs_read_texts", { paths }).catch(() => [])) {
    try {
      if (raw.trim()) return parsePluginManifest(JSON.parse(raw)).manifest;
    } catch {
      /* try next */
    }
  }
  return null;
}
