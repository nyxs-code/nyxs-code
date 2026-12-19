import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { getLanguage, useTranslations, type Translations } from "@/lib/i18n";
import { deviceName } from "@/lib/cloud/deviceName";
import { holders, isAnothers, keyPlace, shareCloudKey, takeKeyHere, type CloudKeyInfo, type CloudSyncState, type KeyPlace } from "@/lib/cloud/keySync";
import { useConfirm } from "@/lib/useConfirm";
import { SettingSelect, type SettingSelectOption } from "../SettingSelect";
import { paneButtonClass } from "../settingsControls";
import { listOf, sentences } from "./cloudText";

/** Where a key really is, from what each computer last took. */
export function whereItIs(c: Translations["cloud"], locale: string, sync: CloudSyncState, key: string, hasOne: boolean): string {
  const item = sync.items?.find((i) => i.key === key);
  if (!item) return c.atHere;
  const entry = sync.ledger.entries[item.key];
  if (!item.devices) {
    if (!hasOne) return c.synced;
    if (entry?.follows === "none") return sentences(locale, [c.synced, c.oldCopyHere]);
    return sentences(locale, entry?.keptIn?.length ? [c.atCloudAndHere, c.oldCopyIn.replace("{devices}", listOf(locale, entry.keptIn))] : [c.atCloudAndHere]);
  }
  const others = holders(sync.devices, item.updatedAt, sync.device?.id).map((d) => d.name);
  const here = hasOne && entry?.follows === "devices" && entry.version === item.updatedAt;
  if (!others.length) return here ? c.atCloudAndHere : hasOne ? sentences(locale, [c.synced, c.ownKey]) : c.synced;
  const names = (here ? [...others, deviceName()] : others).sort((a, b) => a.localeCompare(b, locale));
  const where = listOf(locale, [c.synced, ...names]);
  return hasOne && !here ? sentences(locale, [where, c.ownKey]) : where;
}

export interface PlacedKey {
  /** Its name in the cloud. */
  key: string;
  /** What it's of, as the user knows it. */
  name: string;
  /** This computer has one. */
  here: boolean;
  /** It means the same on the account's other computers. */
  shareable: boolean;
  /** A token of an account, not a provider's key: the cloud may be using another one. */
  token?: boolean;
}

export interface KeyPlaces {
  /** Where the user has it. One this computer doesn't have, or of which it has another, is `here`. */
  place: (k: PlacedKey) => KeyPlace;
  busy: string | null;
  /** This computer can share with the others. */
  approved: boolean;
  /** Puts it there, asking before it's taken from somewhere or replaces another. */
  put: (k: PlacedKey, to: KeyPlace) => Promise<void>;
  /** Deletes from the cloud one this computer doesn't have, asking first. */
  forget: (k: PlacedKey) => Promise<void>;
  /** Takes again one that was taken off this computer. */
  take: (key: string) => Promise<void>;
}

/** The control of where each key is, with what it asks before a change that takes it from somewhere,
 *  the element to render once for that, and what the control does, for one drawn another way. */
export function useKeyPlaces(sync: CloudSyncState): [(k: PlacedKey) => ReactNode, ReactNode, KeyPlaces] {
  const c = useTranslations().cloud;
  const locale = getLanguage();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, confirmElement] = useConfirm();
  const approved = sync.device?.status === "approved";

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    try {
      await action();
    } finally {
      setBusy(null);
    }
  };
  const choose = async ({ key, name, token }: PlacedKey, item: CloudKeyInfo | undefined, from: KeyPlace, to: KeyPlace) => {
    if (from === to) return;
    if (to === "here" && item) {
      const places = [c.cloudPlace, ...(item.devices ? holders(sync.devices, item.updatedAt, sync.device?.id).map((d) => d.name) : [])];
      const message = c.onlyHereMessage.replace("{places}", listOf(locale, places));
      if (!(await confirm({ title: c.onlyHereTitle.replace("{provider}", name), message, confirmLabel: c.onlyHereConfirm, cancelLabel: c.cancel }))) return;
    }
    if (item && from === "here") {
      const [title, message] = token && !item.devices ? [c.replaceTokenTitle, c.replaceTokenMessage] : [c.replaceTitle, c.replaceMessage];
      if (!(await confirm({ title, message: message.replace("{provider}", name), confirmLabel: c.replaceConfirm, cancelLabel: c.cancel }))) return;
    }
    await run(key, () => shareCloudKey(key, to));
  };
  const forget = async ({ key, name }: PlacedKey) => {
    const ok = await confirm({ title: c.deleteKeyTitle.replace("{provider}", name), message: c.deleteKeyMessage, confirmLabel: c.remove, cancelLabel: c.cancel, danger: true });
    if (ok) await run(key, () => shareCloudKey(key, "here"));
  };

  // A computer that waits for approval has none of the shared keys: this one is its own.
  const placeOf = (k: PlacedKey): KeyPlace => {
    const item = sync.items?.find((i) => i.key === k.key);
    return !k.here || (item?.devices && !approved) || (k.token && isAnothers(sync, k.key)) ? "here" : keyPlace(sync, k.key);
  };
  const places: KeyPlaces = {
    place: placeOf,
    busy,
    approved,
    put: (k, to) => choose(k, sync.items?.find((i) => i.key === k.key), placeOf(k), to),
    forget,
    take: (key) => run(key, () => takeKeyHere(key)),
  };

  const control = (k: PlacedKey): ReactNode => {
    if (busy === k.key) return <Loader2 className="size-4 animate-spin text-text-400" />;
    const item = sync.items?.find((i) => i.key === k.key);
    if (!k.here) {
      if (!item) return null;
      if (!item.devices) return <button type="button" className={paneButtonClass} onClick={() => void forget(k)}>{c.remove}</button>;
      if (!approved || !sync.ledger.declined.includes(k.key)) return null;
      return <button type="button" className={paneButtonClass} onClick={() => void places.take(k.key)}>{c.useHere}</button>;
    }
    const place = placeOf(k);
    const locked = approved ? undefined : c.approveFirst;
    const options: SettingSelectOption<KeyPlace>[] = [
      { id: "here", label: c.placeHere, description: c.placeHereDesc },
      { id: "cloud", label: c.placeCloud, description: c.placeCloudDesc, disabledNote: item?.devices ? locked : undefined },
      ...(k.shareable ? [{ id: "devices" as const, label: c.placeDevices, description: c.placeDevicesDesc, disabledNote: locked }] : []),
    ];
    return <SettingSelect<KeyPlace> pane value={place} ariaLabel={k.name} options={options} onChange={(to) => void choose(k, item, place, to)} />;
  };
  return [control, confirmElement, places];
}
