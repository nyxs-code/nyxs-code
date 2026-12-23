import { useId, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useTranslations } from "@/lib/i18n";
import { desktopOs } from "@/lib/desktopOs";
import { keepAwakeEnabled, setDesktopSettings } from "@/lib/desktopSettings";
import {
  DEFAULT_BINDINGS,
  chordOf,
  clashesWith,
  isModifierOnly,
  overridesFor,
  problemWith,
  useBindings,
} from "@/lib/keyBindings";
import { subscribeSettings, type NyxsSettings } from "@/lib/settingsRuntime";
import { useSettings } from "@/lib/useSettings";
import { SettingSelect } from "../SettingSelect";
import { PaneRow, SettingsToggle } from "../settingsControls";
import { ShortcutField } from "./ShortcutField";

// The rows of Settings › Desktop app that Nyxs Code and Nyxs Video both have.

type DictationChoice = "default" | "custom" | "off";

/** The shortcut that starts and stops dictation in the box being written in. One of the app's
 *  shortcuts: Keyboard shortcuts lists it too. */
export function DictationShortcutRow() {
  const tr = useTranslations();
  const tp = tr.settings.desktopAppPane;
  const { update } = useSettings();
  const mac = desktopOs() === "macos";
  const bindings = useBindings();
  const [pickedCustom, setPickedCustom] = useState(false);
  const descId = useId();
  const dictation = bindings.dictation;
  const choice: DictationChoice = dictation === null ? "off" : dictation === DEFAULT_BINDINGS.dictation && !pickedCustom ? "default" : "custom";
  const saveChord = async (chord: string | null) => {
    await update({ shortcuts: overridesFor("dictation", chord) } as Partial<NyxsSettings>, "user");
  };
  const readChord = (e: KeyboardEvent<HTMLElement>) => {
    if (isModifierOnly(e.nativeEvent)) return null;
    const chord = chordOf(e.nativeEvent);
    if (!chord) return "modifier" as const;
    const problem = problemWith(chord);
    if (problem?.kind === "needsModifier") return "modifier" as const;
    return chord;
  };
  const saveCustom = async (chord: string | null) => {
    if (chord) {
      const problem = problemWith(chord);
      if (problem?.kind === "reserved") throw new Error(tr.shortcutsModal.reserved);
      const clash = clashesWith("dictation", chord, bindings)[0];
      if (clash) {
        const name = (tr.shortcutsModal as Record<string, string>)[clash] ?? clash;
        throw new Error(tr.shortcutsModal.usedBy.replace("{name}", name));
      }
    }
    await saveChord(chord);
  };

  return (
    <PaneRow label={tp.dictation} desc={<span id={descId}>{tp.dictationDesc}</span>}>
      <div className="flex flex-col items-end gap-2">
        <div className="w-[220px]">
          <SettingSelect<DictationChoice>
            pane
            ariaLabel={tp.dictation}
            value={choice}
            options={[
              { id: "default", label: mac ? "⌘D" : tp.shortcutCtrlD },
              { id: "custom", label: tp.custom },
              { id: "off", label: tp.noShortcut },
            ]}
            onChange={(v) => {
              setPickedCustom(v === "custom");
              if (v === "default") void saveChord(DEFAULT_BINDINGS.dictation);
              else if (v === "off") void saveChord(null);
              else if (dictation === null) void saveChord(DEFAULT_BINDINGS.dictation);
            }}
          />
        </div>
        {choice === "custom" && (
          <ShortcutField
            value={dictation}
            label={tp.dictation}
            describedBy={descId}
            read={readChord}
            display={(v) => v}
            save={saveCustom}
            clearable={false}
          />
        )}
      </div>
    </PaneRow>
  );
}

/** The computer doesn't sleep while the app is open. `desc` says what for. */
export function KeepAwakeRow({ desc }: { desc: string }) {
  const tp = useTranslations().settings.desktopAppPane;
  const keepAwake = useSyncExternalStore(subscribeSettings, keepAwakeEnabled, keepAwakeEnabled);
  return (
    <PaneRow label={tp.keepAwake} desc={desc}>
      <SettingsToggle checked={keepAwake} onChange={(v) => void setDesktopSettings({ keepAwake: v })} label={tp.keepAwake} />
    </PaneRow>
  );
}
