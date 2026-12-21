import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { CRF } from "@/components/video/render/renderOptions";
import { PaneGroup, PaneRow, PaneSegmented, SettingsToggle } from "@/components/settings/settingsControls";
import { SettingSelect } from "@/components/settings/SettingSelect";
import { useTranslations } from "@/lib/i18n";
import { graphicsCardName } from "@/lib/video/gpuName";
import { EXPORT_FORMATS, EXPORT_QUALITIES, EXPORT_SCALES, setVideoSettings, useVideoSettings, type ExportQuality } from "@/lib/video/videoSettings";

const IN_PROJECT = "project";
const CHOSEN = "chosen";
const PICK = "pick";

/** The folder's own name, for the menu's button. */
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Settings › Export: what the export dialog starts with (a change there counts for that export
 *  only), and what happens once a file is done. */
export function ExportSettingsPage() {
  const tr = useTranslations();
  const t = tr.videoSettings;
  const tp = tr.videoPanel;
  const s = useVideoSettings();
  const [card] = useState(graphicsCardName);
  const quality: Record<ExportQuality, string> = { high: tp.qualityHigh, medium: tp.qualityMedium, low: tp.qualityLow };
  const gif = s.exportFormat === "gif";

  const pickFolder = async () => {
    const picked = await open({ directory: true, multiple: false, title: t.pickFolderTitle, defaultPath: s.exportFolder ?? undefined }).catch(() => null);
    if (typeof picked === "string") setVideoSettings({ exportFolder: picked });
  };

  const folderOptions = [
    { id: IN_PROJECT, label: t.inProject },
    ...(s.exportFolder ? [{ id: CHOSEN, label: folderName(s.exportFolder), description: s.exportFolder }] : []),
    { id: PICK, label: t.pickFolder },
  ];

  return (
    <>
      <PaneGroup title={t.formatQuality}>
        <PaneRow label={t.format} desc={tp.formatHints[s.exportFormat]}>
          <SettingSelect
            pane
            ariaLabel={t.format}
            value={s.exportFormat}
            options={EXPORT_FORMATS.map((id) => ({ id, label: tp.formats[id], description: tp.formatHints[id] }))}
            onChange={(exportFormat) => setVideoSettings({ exportFormat })}
          />
        </PaneRow>
        {CRF[s.exportFormat] && (
          <PaneRow label={t.quality}>
            <PaneSegmented
              ariaLabel={t.quality}
              value={s.exportQuality}
              options={EXPORT_QUALITIES.map((id) => ({ id, label: quality[id] }))}
              onChange={(exportQuality) => setVideoSettings({ exportQuality })}
            />
          </PaneRow>
        )}
        <PaneRow label={t.resolution} desc={t.resolutionDesc}>
          <SettingSelect
            pane
            ariaLabel={t.resolution}
            value={String(s.exportScale)}
            options={EXPORT_SCALES.map((scale) => {
              const pct = String(Math.round(scale * 100));
              return { id: String(scale), label: scale === 1 ? t.scaleOriginal.replace("{n}", pct) : `${pct}%` };
            })}
            onChange={(v) => setVideoSettings({ exportScale: Number(v) })}
          />
        </PaneRow>
      </PaneGroup>

      <PaneGroup title={t.sound}>
        <PaneRow label={tp.includeAudio}>
          <SettingsToggle checked={s.exportAudio && !gif} disabled={gif} label={tp.includeAudio} onChange={(exportAudio) => setVideoSettings({ exportAudio })} />
        </PaneRow>
        <PaneRow label={tp.normalizeAudio} desc={tp.normalizeHint}>
          <SettingsToggle
            checked={s.exportNormalize && s.exportAudio && !gif}
            disabled={!s.exportAudio || gif}
            label={tp.normalizeAudio}
            onChange={(exportNormalize) => setVideoSettings({ exportNormalize })}
          />
        </PaneRow>
      </PaneGroup>

      <PaneGroup title={t.whenExporting}>
        <PaneRow label={t.whereSaved}>
          <SettingSelect
            pane
            ariaLabel={t.whereSaved}
            value={s.exportFolder ? CHOSEN : IN_PROJECT}
            options={folderOptions}
            onChange={(id) => {
              if (id === IN_PROJECT) setVideoSettings({ exportFolder: null });
              else if (id === PICK) void pickFolder();
            }}
          />
        </PaneRow>
        <PaneRow label={t.gpu} desc={s.exportGpu ? [card, t.gpuDesc].filter(Boolean).join(". ") : t.gpuOffDesc}>
          <SettingsToggle checked={s.exportGpu} label={t.gpu} onChange={(exportGpu) => setVideoSettings({ exportGpu })} />
        </PaneRow>
        <PaneRow label={t.reveal}>
          <SettingsToggle checked={s.exportReveal} label={t.reveal} onChange={(exportReveal) => setVideoSettings({ exportReveal })} />
        </PaneRow>
      </PaneGroup>
    </>
  );
}
