import { useState } from "react";
import { agentCliEffortLevels, agentCliOf } from "@/lib/agentCli";
import { useModelOptions } from "@/lib/app/useModelOptions";
import { claudeCodeEffectiveEffort, claudeCodeEffortLevels } from "@/lib/claudeCodeModels";
import { EFFORT_LEVELS, loadEffort, saveEffort, type EffortLevel } from "@/lib/effort";
import { useTranslations } from "@/lib/i18n";
import { getModel } from "@/lib/models";
import { loadSelectedModel, saveSelectedModel } from "@/lib/settings";
import { useWindowSettings } from "@/lib/windowSettings";

/** The model chip of the project's chat: the models Nyxs' picker offers, the chat's model and
 *  effort, or the ones picked here for its next message. A chat not started yet takes the one
 *  picked in Nyxs and the start; picking here picks it there too, as Nyxs' picker does. */
export function useChatModel(chatModel: string | undefined, chatEffort: EffortLevel | undefined) {
  const t = useTranslations();
  // The window's copy: what its dialogs connect or switch on shows here at once.
  const [settings] = useWindowSettings();
  const models = useModelOptions({ t, settings });
  const [picked, setPicked] = useState<string | null>(null);
  const [pickedEffort, setPickedEffort] = useState<EffortLevel | null>(null);
  const wanted = picked ?? chatModel ?? loadSelectedModel();
  const selected = models.some((m) => m.id === wanted) ? wanted : (models[0]?.id ?? wanted);
  const current = getModel(selected, settings);
  const provider = current?.provider;
  // The same levels the chat's picker offers: Claude Code and the agent CLIs take only some.
  const claude = current && provider === "claude-code" ? current : undefined;
  const cli = current && provider && agentCliOf(provider) ? current : undefined;
  const effortLevels = claude ? claudeCodeEffortLevels(claude) : cli ? agentCliEffortLevels(cli) : EFFORT_LEVELS;
  const effort = pickedEffort ?? chatEffort ?? loadEffort();
  const shownEffort =
    (claude && claudeCodeEffectiveEffort(claude, effort)) ||
    (cli && effortLevels && !effortLevels.includes(effort) ? effortLevels[effortLevels.length - 1] : effort);
  return {
    models,
    selectedModel: selected,
    effort: shownEffort,
    effortLevels,
    onModelChange: (id: string) => {
      setPicked(id);
      saveSelectedModel(id);
    },
    onEffortChange: (level: EffortLevel) => {
      setPickedEffort(level);
      saveEffort(level);
    },
  };
}
