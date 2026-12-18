import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { getLanguage, useTranslations } from "@/lib/i18n";
import type { CloudDevice } from "@/lib/cloud/devices";
import { placeName, platformName } from "@/lib/cloud/deviceName";
import { answered, approveDevice } from "@/lib/cloud/keySync";
import { useCloudSyncState } from "@/lib/cloud/useCloudSync";
import { cloudErrorText } from "./cloudText";
import { useNotMine } from "./useNotMine";

/** On an approved computer, when a new one signs in to the account: whether it's the user's. Asked
 *  once; after "Later" it waits in Settings. */
export function NewDeviceDialog({ onOpenAccount }: { onOpenAccount: () => void }) {
  const { asking } = useCloudSyncState();
  const [notMine, element] = useNotMine(onOpenAccount);
  return (
    <>
      {asking && <Ask key={asking.id} device={asking} notMine={notMine} />}
      {element}
    </>
  );
}

function Ask({ device, notMine }: { device: CloudDevice; notMine: (id: string) => Promise<void> }) {
  const c = useTranslations().cloud;
  const bodyId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const place = placeName(device.location, getLanguage());
  const text = (place ? c.askBody.replace("{location}", place) : c.askBodyNoPlace).replace("{system}", platformName(device.platform));
  const [before, after] = text.split("{name}");
  const run = async (answer: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await answer();
      answered(device.id);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  const later = () => answered(device.id);
  return (
    <Dialog open onClose={later} role="alertdialog" describedBy={bodyId} stacked className="max-w-md">
      <div className="px-4 pt-4">
        <DialogTitle className="text-[15px] font-semibold">{c.askTitle}</DialogTitle>
        <p id={bodyId} className="mt-2 text-[13px] leading-relaxed text-text-300 break-words">
          {before}
          <span className="font-semibold text-text-100">{device.name}</span>
          {after}
        </p>
        {error !== null && <p role="alert" className="mt-2 text-[13px] leading-relaxed text-danger">{cloudErrorText(c, error)}</p>}
      </div>
      <DialogFooter>
        <Button variant="ghost" className="mr-auto" disabled={busy} onClick={later}>{c.later}</Button>
        <Button disabled={busy} onClick={() => void run(() => notMine(device.id))}>{c.notMine}</Button>
        <Button variant="primary" disabled={busy} onClick={() => void run(() => approveDevice(device.id))}>{c.approve}</Button>
      </DialogFooter>
    </Dialog>
  );
}
