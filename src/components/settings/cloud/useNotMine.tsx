import type { ReactNode } from "react";
import { logoutAll, signOut } from "@/lib/auth";
import { removeDevice } from "@/lib/cloud/keySync";
import { useTranslations } from "@/lib/i18n";
import { reloadApp } from "@/lib/reloadCause";
import { useConfirm } from "@/lib/useConfirm";

/** "It's not mine": removes the computer, which signs it out, and opens the account's page, with its
 *  open sessions. One that used this very session means it was copied, so the way out is to sign
 *  out everywhere. Throws what the cloud refused. Render the returned element. */
export function useNotMine(openAccount: () => void): [(device: string) => Promise<void>, ReactNode] {
  const c = useTranslations().cloud;
  const [confirm, element] = useConfirm();
  const notMine = async (device: string) => {
    const { sameSession } = await removeDevice(device);
    if (sameSession && (await confirm({ title: c.copiedTitle, message: c.copiedMessage, confirmLabel: c.signOutAll, cancelLabel: c.later }))) {
      await logoutAll();
      await signOut();
      reloadApp("signed out");
      return;
    }
    openAccount();
  };
  return [notMine, element];
}
