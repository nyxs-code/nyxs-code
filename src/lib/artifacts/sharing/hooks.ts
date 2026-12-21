import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { AUTH_CHANGED_EVENT } from "@/lib/auth";
import { localizedError } from "@/lib/i18n";
import { afterStartup } from "@/lib/splash";
import { useArtifacts } from "../artifactStore";
import {
  detailsOf,
  incomingSnapshot,
  onShareSyncError,
  presenceOf,
  refreshDetails,
  refreshIncoming,
  startAccountSync,
  startPresence,
  subscribeSharing,
  watchSharedArtifact,
  type DetailsEntry,
} from "./sync";
import type { IncomingInvite, PresenceUser, ShareDetails, ShareLock } from "./types";

// The React side of sharing: each hook reads sync.ts's small stores and, while mounted, keeps the
// artifact's stream open (one per artifact, however many hooks).

const NO_LOCKS: ShareLock[] = [];
const NO_PRESENCE: PresenceUser[] = [];

/** The server id of a local artifact, as the store has it now (re-renders when it's published). */
function useRemoteId(localId: string | null): string | null {
  const { artifacts } = useArtifacts();
  return localId ? (artifacts.find((a) => a.id === localId)?.share?.remoteId ?? null) : null;
}

/** Keeps the artifact's stream open while mounted (nothing for one that isn't shared). */
function useWatch(localId: string | null, remoteId: string | null): void {
  useEffect(() => {
    if (!localId || !remoteId) return;
    return watchSharedArtifact(localId);
  }, [localId, remoteId]);
}

function useDetailsEntry(localId: string | null): DetailsEntry | undefined {
  return useSyncExternalStore(subscribeSharing, () => (localId ? detailsOf(localId) : undefined));
}

export function useShareDetails(localId: string | null): { details: ShareDetails | null; loading: boolean; error: string | null; refresh: () => void } {
  const remoteId = useRemoteId(localId);
  useWatch(localId, remoteId);
  const entry = useDetailsEntry(localId);
  useEffect(() => {
    if (localId && remoteId) void refreshDetails(localId);
  }, [localId, remoteId]);
  const refresh = useCallback(() => {
    if (localId) void refreshDetails(localId);
  }, [localId]);
  return {
    details: remoteId ? (entry?.details ?? null) : null,
    loading: !!remoteId && (entry?.loading ?? true),
    error: remoteId && entry?.error ? localizedError(entry.error) : null,
    refresh,
  };
}

/** The artifact's locks, kept fresh by its stream while mounted. */
export function useShareLocks(localId: string | null): ShareLock[] {
  const remoteId = useRemoteId(localId);
  useWatch(localId, remoteId);
  const entry = useDetailsEntry(localId);
  const has = !!entry;
  useEffect(() => {
    if (localId && remoteId && !has) void refreshDetails(localId);
  }, [localId, remoteId, has]);
  return remoteId ? (entry?.details?.locks ?? NO_LOCKS) : NO_LOCKS;
}

/** Who else has the artifact open (and whose agent works on it), with the user's own presence
 *  sent every 20 s while mounted. Includes the user themself, as the server lists them. */
export function useArtifactPresence(localId: string | null): PresenceUser[] {
  const remoteId = useRemoteId(localId);
  useWatch(localId, remoteId);
  useEffect(() => {
    if (!localId || !remoteId) return;
    return startPresence(localId);
  }, [localId, remoteId]);
  const list = useSyncExternalStore(subscribeSharing, () => (localId ? presenceOf(localId) : undefined));
  return remoteId ? (list ?? NO_PRESENCE) : NO_PRESENCE;
}

export function useIncomingInvites(): { invites: IncomingInvite[]; loading: boolean; refresh: () => void } {
  const snap = useSyncExternalStore(subscribeSharing, incomingSnapshot);
  useEffect(() => {
    void refreshIncoming();
  }, []);
  const refresh = useCallback(() => void refreshIncoming(), []);
  return { invites: snap.invites, loading: snap.loading && !snap.loaded, refresh };
}

/** The last thing that failed in the background for this artifact (a push refused, a conflict),
 *  in the user's language, until dismissed or the artifact changes. */
export function useShareSyncError(localId: string | null): { error: string | null; dismiss: () => void } {
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  useEffect(() => {
    if (!localId) return;
    return onShareSyncError((e) => {
      if (e.localId === localId) setError({ id: localId, text: localizedError(e.error) });
    });
  }, [localId]);
  const dismiss = useCallback(() => setError(null), []);
  return { error: error && error.id === localId ? error.text : null, dismiss };
}

/** Mounted once by the app: follows the account's shared list and invitations while signed in,
 *  starting once the window has settled and again when the account changes. */
export function useSharedArtifactsSync(): void {
  useEffect(() => {
    let stop: (() => void) | null = null;
    const start = () => {
      stop?.();
      stop = startAccountSync();
    };
    const cancel = afterStartup(start);
    window.addEventListener(AUTH_CHANGED_EVENT, start);
    return () => {
      cancel();
      stop?.();
      window.removeEventListener(AUTH_CHANGED_EVENT, start);
    };
  }, []);
}
