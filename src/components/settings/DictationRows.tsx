import { useMemo } from "react";
import { deviceOptions, useAudioDevices } from "@/lib/audioDevices";
import { DICTATION_LANGUAGES, languageOptions, type VoiceSettings } from "@/lib/capabilitySettings";
import { getLanguage, useTranslations } from "@/lib/i18n";
import { useSettings } from "@/lib/useSettings";
import { SettingSelect } from "./SettingSelect";
import { PaneRow } from "./settingsControls";

// The microphone and the dictation's language, in both apps: each has its own choice.

export function MicrophoneRow() {
  const cp = useTranslations().settings.capabilitiesPane;
  const t = useTranslations().chatInput;
  const mics = useAudioDevices("audioinput");
  return (
    <PaneRow label={cp.microphone}>
      <SettingSelect<string>
        pane
        ariaLabel={cp.microphone}
        value={mics.value}
        options={deviceOptions(mics.devices, t.voiceDefaultMic, t.voiceMicFallback)}
        // The names show once the microphone is allowed: asked for when the menu opens.
        onOpenChange={(open) => {
          if (open) void mics.refresh(true);
        }}
        onChange={mics.choose}
      />
    </PaneRow>
  );
}

export function DictationLanguageRow() {
  const cp = useTranslations().settings.capabilitiesPane;
  const { settings, update } = useSettings();
  const saved = (settings as { voice?: VoiceSettings }).voice?.dictationLanguage;
  const languages = useMemo(() => languageOptions(DICTATION_LANGUAGES, getLanguage()), []);
  return (
    <PaneRow label={cp.dictationLanguage}>
      <SettingSelect<string>
        pane
        ariaLabel={cp.dictationLanguage}
        value={DICTATION_LANGUAGES.find((c) => c === saved) ?? "auto"}
        options={[{ id: "auto", label: cp.dictationAuto }, ...languages]}
        onChange={(dictationLanguage) => void update({ voice: { dictationLanguage } } as Parameters<typeof update>[0], "user")}
      />
    </PaneRow>
  );
}
