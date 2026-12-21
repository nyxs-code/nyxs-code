import { PaneGroup, PaneRow, PaneSegmented, SettingsToggle } from "@/components/settings/settingsControls";
import { SettingSelect } from "@/components/settings/SettingSelect";
import { VoiceSettingsSection } from "@/components/settings/VoiceSettingsSection";
import { getLanguage, useTranslations } from "@/lib/i18n";
import { CAPTION_STYLE_IDS, CAPTION_STYLE_LABEL_KEY, type CaptionStyleId } from "@/lib/video/captionStyles";
import { setLightCopiesEnabled, useLightCopiesEnabled } from "@/lib/video/lightCopies";
import { SUBTITLE_LANGUAGES, subtitleLanguageName } from "@/lib/video/subtitleLanguages";
import { timelineActions } from "@/lib/video/timelineStore";
import { TRACK_SIZES, type TrackSize } from "@/lib/video/trackHeights";
import { setVideoSettings, useVideoSettings } from "@/lib/video/videoSettings";

/** Settings › Editor: how the timeline and the player start. */
export function EditorSettingsPage() {
  const t = useTranslations().videoSettings;
  const s = useVideoSettings();
  const light = useLightCopiesEnabled();
  const sizeLabel: Record<TrackSize, string> = { s: t.trackSmall, m: t.trackMedium, l: t.trackLarge };
  return (
    <>
      <PaneGroup title={t.timeline}>
        <PaneRow label={t.snapping} desc={t.snappingDesc}>
          <SettingsToggle
            checked={s.snapping}
            label={t.snapping}
            onChange={(snapping) => {
              setVideoSettings({ snapping });
              // The magnet of the video open now follows at once.
              timelineActions.setSnapping(snapping);
            }}
          />
        </PaneRow>
        <PaneRow label={t.trackSize} desc={t.trackSizeDesc}>
          <PaneSegmented
            ariaLabel={t.trackSize}
            value={s.trackSize}
            options={TRACK_SIZES.map((id) => ({ id, label: sizeLabel[id] }))}
            onChange={(trackSize) => setVideoSettings({ trackSize })}
          />
        </PaneRow>
      </PaneGroup>
      <PaneGroup title={t.player}>
        <PaneRow label={t.safeAreas} desc={t.safeAreasDesc}>
          <SettingsToggle checked={s.safeAreas} label={t.safeAreas} onChange={(safeAreas) => setVideoSettings({ safeAreas })} />
        </PaneRow>
        <PaneRow label={t.lightCopies} desc={t.lightCopiesDesc}>
          <SettingsToggle checked={light} label={t.lightCopies} onChange={setLightCopiesEnabled} />
        </PaneRow>
      </PaneGroup>
    </>
  );
}

/** Settings › Audio and voice: the voices a video is narrated with (the same list Nyxs keeps). */
export function AudioSettingsPage() {
  const t = useTranslations().videoSettings;
  return <VoiceSettingsSection title={t.narrationVoices} />;
}

const AUTO = "auto";

/** Settings › Subtitles: the style new captions get and the language they're translated into. */
export function SubtitlesSettingsPage() {
  const tr = useTranslations();
  const t = tr.videoSettings;
  const s = useVideoSettings();
  const styleName = (id: CaptionStyleId) => tr.videoLibrary.captionStyles[CAPTION_STYLE_LABEL_KEY[id] as keyof typeof tr.videoLibrary.captionStyles];
  const ui = getLanguage();
  return (
    <>
      <PaneGroup title={t.newCaptions}>
        <PaneRow label={t.captionStyle} desc={t.captionStyleDesc}>
          <SettingSelect
            pane
            ariaLabel={t.captionStyle}
            value={s.captionStyle}
            options={CAPTION_STYLE_IDS.map((id) => ({ id, label: styleName(id) }))}
            onChange={(captionStyle) => setVideoSettings({ captionStyle })}
          />
        </PaneRow>
      </PaneGroup>
      <PaneGroup title={t.translation}>
        <PaneRow label={t.translateTo} desc={t.translateToDesc}>
          <SettingSelect
            pane
            ariaLabel={t.translateTo}
            value={s.subtitleLanguage ?? AUTO}
            options={[
              { id: AUTO, label: t.languageAuto, description: t.languageAutoDesc },
              ...SUBTITLE_LANGUAGES.map((code) => ({ id: code, label: subtitleLanguageName(code, ui) })),
            ]}
            onChange={(id) => setVideoSettings({ subtitleLanguage: id === AUTO ? null : id })}
          />
        </PaneRow>
      </PaneGroup>
    </>
  );
}

/** Settings › Record: the recorder's switches, the same ones its panel shows. */
export function RecordSettingsPage() {
  const tr = useTranslations();
  const t = tr.videoSettings;
  const r = tr.videoRecord;
  const { record } = useVideoSettings();
  const toggle = (key: keyof typeof record, label: string) => (
    <SettingsToggle checked={record[key]} label={label} onChange={(on) => setVideoSettings({ record: { ...record, [key]: on } })} />
  );
  return (
    <>
      <PaneGroup title={t.voice}>
        <PaneRow label={r.silence} desc={t.silenceDesc}>{toggle("silence", r.silence)}</PaneRow>
        <PaneRow label={r.countdown}>{toggle("countdown", r.countdown)}</PaneRow>
      </PaneGroup>
      <PaneGroup title={t.screenCamera}>
        <PaneRow label={t.withMic}>{toggle("mic", t.withMic)}</PaneRow>
        <PaneRow label={r.system}>{toggle("system", r.system)}</PaneRow>
      </PaneGroup>
    </>
  );
}
