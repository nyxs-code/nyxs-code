import { TechnicalDetails, VersionRow } from "@/components/settings/AboutPage";
import { DictationShortcutRow, KeepAwakeRow } from "@/components/settings/desktop/DesktopRows";
import { PaneGroup } from "@/components/settings/settingsControls";
import { useTranslations } from "@/lib/i18n";
import { useInstalledVersion } from "@/lib/useInstalledVersion";

/** Settings › Desktop app of Nyxs Video: its version and updates, the dictation shortcut and keeping
 *  the computer awake. The tray, Quick Entry, starting with the system and the browser are Nyxs Code's. */
export function VideoDesktopPage() {
  const tr = useTranslations();
  const version = useInstalledVersion();
  return (
    <div>
      <h2 className="sr-only">{tr.settings.desktopApp}</h2>
      <PaneGroup title={tr.settings.desktopApp}>
        {version && <VersionRow version={version} />}
        <DictationShortcutRow />
        <KeepAwakeRow desc={tr.videoSettings.keepAwakeDesc} />
      </PaneGroup>
      {version && (
        <div className="mt-2">
          <TechnicalDetails version={version} />
        </div>
      )}
    </div>
  );
}
