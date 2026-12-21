import { Dialog, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ProvidersSection } from "@/components/settings/ProvidersSection";
import { useTranslations } from "@/lib/i18n";
import { useWindowSettings } from "@/lib/windowSettings";

/** Settings › Providers of Nyxs, in a dialog of Nyxs Video's window: the same page (connect a
 *  provider or an agent, switch its models on), over this window's settings. */
export function ProvidersDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations().settings;
  const [settings, setSettings] = useWindowSettings();
  return (
    <Dialog open onClose={onClose} className="max-w-[760px] h-[min(760px,100%)] overflow-hidden">
      <DialogHeader className="h-11 pl-4 pr-4 pt-0 pb-0 border-b border-bg-300">
        <DialogTitle>{t.providers}</DialogTitle>
      </DialogHeader>
      {/* As in Settings: its margins, and menus opened from it keep the dialog's colour over a theme. */}
      <div data-settings-pane className="flex-1 min-h-0 overflow-y-auto custom-scrollbar pl-4 pr-[30px] pt-4 pb-6">
        <ProvidersSection settings={settings} onChange={setSettings} />
      </div>
    </Dialog>
  );
}

export default ProvidersDialog;
