import { useState } from "react";
import { agentCliEffortLevels, agentCliOf } from "@/lib/agentCli";
import { useModelOptions } from "@/lib/app/useModelOptions";
import { claudeCodeEffectiveEffort, claudeCodeEffortLevels } from "@/lib/claudeCodeModels";
import { EFFORT_LEVELS, loadEffort, saveEffort, type EffortLevel } from "@/lib/effort";
import { useTranslations } from "@/lib/i18n";
import { getModel } from "@/lib/models";
import { loadSelectedModel, saveSelectedModel } from "@/lib/settings";
import { useWindowSettings } from "@/lib/windowSettings";

/** The model chip of the start's composer: the models the user switched on, the one picked in
 *  Nyxs (picking here picks it there too, as the chat's picker does) and its reasoning effort. */
export function useHomeModel() {
  const t = useTranslations();
  // The window's one copy, which follows what Nyxs and the model dialogs change.
  const [settings] = useWindowSettings();
  const models = useModelOptions({ t, settings });
  const [selected, setSelected] = useState(loadSelectedModel);
  const [effort, setEffort] = useState<EffortLevel>(loadEffort);
  const current = getModel(selected, settings) ?? getModel(models[0]?.id ?? "", settings);
  const provider = current?.provider;
  // The same levels the chat's picker offers: Claude Code and the agent CLIs take only some.
  const claude = current && provider === "claude-code" ? current : undefined;
  const cli = current && provider && agentCliOf(provider) ? current : undefined;
  const effortLevels = claude ? claudeCodeEffortLevels(claude) : cli ? agentCliEffortLevels(cli) : EFFORT_LEVELS;
  const shownEffort =
    (claude && claudeCodeEffectiveEffort(claude, effort)) ||
    (cli && effortLevels && !effortLevels.includes(effort) ? effortLevels[effortLevels.length - 1] : effort);
  return {
    models,
    selectedModel: current?.id ?? selected,
    effort: shownEffort,
    effortLevels,
    onModelChange: (id: string) => {
      setSelected(id);
      saveSelectedModel(id);
    },
    onEffortChange: (level: EffortLevel) => {
      setEffort(level);
      saveEffort(level);
    },
  };
}
