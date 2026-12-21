import { useState } from "react";
import { Link } from "@/components/artifacts/design/claudeIcons";
import { AccountSection } from "@/components/settings/AccountSection";
import { AppearanceSettingsSection } from "@/components/settings/AppearanceSettingsSection";
import { DesktopAppSection } from "@/components/settings/DesktopAppSection";
import { ProvidersSection } from "@/components/settings/ProvidersSection";
import { SettingsShell } from "@/components/settings/SettingsShell";
import { UsageSection } from "@/components/settings/usage/UsageSection";
import { useTranslations } from "@/lib/i18n";
import { useWindowSettings } from "@/lib/windowSettings";
import { ExportSettingsPage } from "./ExportSettingsPage";
import { StorageSettingsPage } from "./StorageSettingsPage";
import { AudioSettingsPage, EditorSettingsPage, RecordSettingsPage, SubtitlesSettingsPage } from "./VideoSettingsPages";
import { isSharedPage, pageIcon, VIDEO_SETTINGS_SEARCH, videoSettingsNav, type VideoSettingsPage } from "./videoSettingsNav";

/** Over a page Nyxs Video shares with Nyxs Code. */
function SharedNote() {
  const t = useTranslations().videoSettings;
  return (
    <div className="mb-6 flex items-start gap-2 rounded-[8px] bg-text-100/[0.04] px-3 py-[9px] text-[13px] leading-[18px] text-text-300">
      <Link className="mt-px size-4 shrink-0 text-text-400" aria-hidden />
      <span>{t.sharedNote}</span>
    </div>
  );
}

/**
 * Nyxs Video's Settings: the same dialog as Nyxs', with its own pages (Editor, Export, Audio and
 * voice, Subtitles, Record, Storage) and, under their own title, Nyxs' pages that both apps share,
 * as they are. Those save where Nyxs reads them: the providers through this window's copy
 * (windowSettings.ts), the rest through their own stores.
 */
export function VideoSettingsDialog({ initial = "editor", page: shown, onPage, workspace, onClose }: {
  initial?: VideoSettingsPage;
  /** The page on screen, when whoever opened it keeps it: the agent reads it and changes it too. */
  page?: VideoSettingsPage;
  onPage?: (page: VideoSettingsPage) => void;
  workspace: string | null;
  onClose: () => void;
}) {
  const tr = useTranslations();
  const [own, setOwn] = useState<VideoSettingsPage>(initial);
  const active = shown ?? own;
  const setActive = onPage ?? setOwn;
  const [settings, setSettings] = useWindowSettings();

  const page = () => {
    switch (active) {
      case "editor":
        return <EditorSettingsPage />;
      case "export":
        return <ExportSettingsPage />;
      case "audio":
        return <AudioSettingsPage />;
      case "subtitles":
        return <SubtitlesSettingsPage />;
      case "record":
        return <RecordSettingsPage />;
      case "storage":
        return <StorageSettingsPage workspace={workspace} />;
      case "cuenta":
        return <AccountSection title={tr.settings.account} />;
      case "providers":
        return <ProvidersSection settings={settings} onChange={setSettings} />;
      case "uso":
        return <UsageSection settings={settings} />;
      case "apariencia":
        return <AppearanceSettingsSection />;
      case "escritorio":
        return <DesktopAppSection />;
    }
  };

  return (
    <SettingsShell
      title={tr.settings.title}
      groups={videoSettingsNav(tr)}
      active={active}
      onSelect={setActive}
      onClose={onClose}
      search={VIDEO_SETTINGS_SEARCH}
      searchIcon={pageIcon}
    >
      {isSharedPage(active) && <SharedNote />}
      {page()}
    </SettingsShell>
  );
}

export default VideoSettingsDialog;
