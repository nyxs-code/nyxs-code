import { useSyncExternalStore } from "react";
import { isSessionEnded } from "@/lib/auth";
import { useTranslations } from "@/lib/i18n";
import { isRemotePath } from "@/lib/remote";
import { useCrossing, useHeld } from "./away";
import { useCloudList } from "./cloudAccount";
import { subscribeAuth, useCloudStart } from "./cloudPlace";

/** The session a menu is open for. */
export interface CrossTarget {
  id: string;
  cloud?: boolean;
  saved: boolean;
  hasMessages: boolean;
  workspace: string | null;
  /** It goes on in the cloud already. */
  gone?: boolean;
}

export interface CrossOffer {
  to: "cloud" | "here";
  /** Why it can't, under its name. */
  reason?: string;
  disabled: boolean;
  /** Picked, it signs in instead. */
  signIn?: boolean;
}

/** What a session's menu offers so that it changes sides; null when there is nothing to offer. */
export function useCrossOffer({ id, cloud, saved, hasMessages, workspace, gone }: CrossTarget): CrossOffer | null {
  const t = useTranslations().cloudSessions;
  const { access, rows } = useCloudList();
  const signedOut = useSyncExternalStore(subscribeAuth, isSessionEnded);
  const held = useHeld(id);
  const crossing = useCrossing(id);
  const busy = held || !!crossing;
  const local = !cloud && saved && !gone && access === "yes" && workspace && !isRemotePath(workspace) ? workspace : null;
  const start = useCloudStart(signedOut ? null : local, false);
  if (cloud) {
    const row = rows.find((r) => r.id === id);
    if (!row || row.readOnly) return null;
    const other = row.handoff && !busy ? t.takingIt.replace("{device}", row.handoff.device) : undefined;
    // One the server hasn't got yet has nothing to bring.
    return { to: "here", disabled: busy || !!other || !row.rev, ...(other ? { reason: other } : {}) };
  }
  if (!local) return null;
  if (signedOut) return { to: "cloud", reason: t.signIn, disabled: false, signIn: true };
  return { to: "cloud", disabled: busy || !hasMessages || !start, ...(start === null ? { reason: t.noRemote } : {}) };
}
