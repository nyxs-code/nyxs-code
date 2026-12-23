import { useState } from "react";
import { AccountSection } from "@/components/settings/AccountSection";
import { AppearanceSettingsSection } from "@/components/settings/AppearanceSettingsSection";
import { NotificationsSection } from "@/components/settings/NotificationsSection";
import { PrivacySection } from "@/components/settings/PrivacySection";
import { ProvidersSection } from "@/components/settings/ProvidersSection";
import { SettingsShell } from "@/components/settings/SettingsShell";
import { UsageSection } from "@/components/settings/usage/UsageSection";
import { YourNyxsSection } from "@/components/settings/YourNyxsSection";
import { useTranslations } from "@/lib/i18n";
import { useWindowSettings } from "@/lib/windowSettings";
import { ExportSettingsPage } from "./ExportSettingsPage";
import { StorageSettingsPage } from "./StorageSettingsPage";
import { VideoDesktopPage } from "./VideoDesktopPage";
import { AudioSettingsPage, EditorSettingsPage, RecordSettingsPage, SubtitlesSettingsPage } from "./VideoSettingsPages";
import { pageIcon, VIDEO_SETTINGS_SEARCH, videoSettingsNav, type VideoSettingsPage } from "./videoSettingsNav";

/**
 * Nyxs Video's Settings: the same dialog as Nyxs', with its own pages (Editor, Export, Audio and
 * voice, Subtitles, Record, Storage) and the ones every app has, which are the same components as
 * Nyxs Code's over this app's own account, providers and preferences.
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
        return <VideoDesktopPage />;
      case "tunyxs":
        return <YourNyxsSection />;
      case "notificaciones":
        return <NotificationsSection />;
      case "privacidad":
        return <PrivacySection title={tr.settings.privacy} />;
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
      {page()}
    </SettingsShell>
  );
}

export default VideoSettingsDialog;
