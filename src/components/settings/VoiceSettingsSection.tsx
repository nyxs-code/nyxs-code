import { useTranslations } from "@/lib/i18n";
import { connectedVoiceServices, connectVoiceService, disconnectVoiceService, VOICE_SERVICES, type VoiceService } from "@/lib/voiceKeys";
import { ServiceKeysGroup } from "./ServiceKeysGroup";
import { PaneRow } from "./settingsControls";

/** The voices a video can be narrated with, as a group of rows under `title`: Nyxs' free voice
 *  and the services that take the user's key. */
export function VoiceSettingsSection({ title }: { title?: string }) {
  const v = useTranslations().voiceSettings;
  const about: Record<VoiceService, string> = { cartesia: v.cartesiaDesc, elevenlabs: v.elevenlabsDesc };
  return (
    <ServiceKeysGroup
      title={title}
      services={VOICE_SERVICES.map((s) => ({ ...s, desc: about[s.id], tip: v.limitTip }))}
      connectedServices={connectedVoiceServices}
      connect={connectVoiceService}
      disconnect={disconnectVoiceService}
    >
      <PaneRow label={v.nyxsVoice} desc={v.nyxsVoiceDesc}>
        <span className="rounded-[6px] bg-text-100/[0.07] px-1.5 py-0.5 text-[12px] text-text-300">{v.free}</span>
      </PaneRow>
    </ServiceKeysGroup>
  );
}
