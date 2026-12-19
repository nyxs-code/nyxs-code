import { CLAUDE_CODE_CONNECTED, CLAUDE_CODE_DEFAULT_ENABLED, fetchClaudeCodeModels } from "@/lib/claudeCode";
import type { SettingsBinding } from "./keySync";

/** Claude Code's sign-in has just arrived from another of the user's computers: the provider is
 *  connected here too, when its CLI is installed. One that is connected already stays as it is. */
export async function connectReceivedClaude(binding: SettingsBinding): Promise<void> {
  if (binding.get()["claude-code"]?.apiKey?.trim()) return;
  const models = await fetchClaudeCodeModels();
  const available = new Set(models.map((m) => m.id));
  binding.set((prev) =>
    prev["claude-code"]?.apiKey?.trim()
      ? prev
      : { ...prev, "claude-code": { ...prev["claude-code"], apiKey: CLAUDE_CODE_CONNECTED, models, enabled: CLAUDE_CODE_DEFAULT_ENABLED.filter((m) => available.has(m)) } },
  );
}
