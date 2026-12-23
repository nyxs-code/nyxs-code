import { useSyncExternalStore } from "react";
import { PromptDialog } from "@/components/ui/prompt-dialog";
import { useTranslations } from "@/lib/i18n";
import { otherAppName, otherAppOffer } from "@/lib/otherApp";

/** Opening the app that wasn't chosen in the installer: asks whether to add it. */
export function OtherAppOffer() {
  const t = useTranslations();
  const offer = useSyncExternalStore(otherAppOffer.subscribe, otherAppOffer.get, otherAppOffer.get);
  if (!offer) return null;
  const app = otherAppName();
  return (
    <PromptDialog
      title={t.addApp.title.replace("{app}", app)}
      body={t.addApp.body.replace("{app}", app)}
      cancelLabel={t.modals.cancel}
      confirmLabel={t.addApp.confirm}
      onCancel={() => void otherAppOffer.answer(false)}
      onConfirm={() => void otherAppOffer.answer(true).catch((e) => console.warn(`couldn't open ${app}`, e))}
    />
  );
}
