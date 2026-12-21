import type { PickedElement } from "@/lib/pickedElement";
import { LocalizedError } from "@/lib/localizedError";
import { artifactById } from "../artifactStore";
import type { Artifact } from "../types";
import { pagePart } from "./localParts";
import { markRegion, regionTarget } from "./locks";
import { publishArtifact, setLock, sharedPartNow, storeLocalPart, writeSharedPart } from "./sync";
import type { ShareLock } from "./types";

// Shared artifacts, as the UI uses them (docs/artefactos-compartidos-spec.md). The UI imports only
// this module.

export type { ShareRole, ShareUser, ShareMember, ShareInvite, ShareLock, ShareDetails, IncomingInvite, InvitePreview, PresenceUser } from "./types";
export type { ShareSyncError } from "./sync";
export {
  shareRole,
  isSharedWithMe,
  shareArtifact,
  setMemberRole,
  removeMember,
  revokeInvite,
  resendInvite,
  fetchInvitePreview,
  acceptInvite,
  declineInvite,
  leaveArtifact,
  setLock,
  removeLock,
  currentUserId,
  publishArtifact,
  onShareSyncError,
  setPresenceWhere,
  refreshDetails,
} from "./sync";
export { lockFor, lockIncludes, partTarget, regionTarget, parseRegionTarget, REGION_ATTR } from "./locks";
export { pagePart } from "./localParts";
export { useShareDetails, useShareLocks, useArtifactPresence, useIncomingInvites, useShareSyncError, useSharedArtifactsSync } from "./hooks";

const pickNotFound = () => new LocalizedError("sharedArtifactPickNotFound", {}, "Couldn't find that element in the artifact's page.");

/**
 * Locks the element the owner picked in the panel: marks it `data-nyxs-part="<id>"` in the page
 * (a normal write of the part, when it isn't marked yet) and then puts the lock. `part` is the
 * page by default; for an artboard of a design, `board:<id>`. Publishes the artifact first if it
 * isn't shared yet.
 */
export async function lockPickedElement(localId: string, picked: PickedElement, who: { everyone: boolean; userIds: number[] }, part?: string): Promise<ShareLock> {
  const a: Artifact | undefined = artifactById(localId);
  if (!a) throw new Error(`No artifact ${localId}.`);
  if (a.share && a.share.role !== "owner") throw new LocalizedError("sharedArtifactNotOwner", {}, "Only the artifact's owner can do that.");
  await publishArtifact(localId);
  const target = part ?? pagePart(a);
  const html = await sharedPartNow(localId, target);
  const first = markRegion(html, picked);
  if (!first) throw pickNotFound();
  if (first.html !== html) {
    const sent = await writeSharedPart(localId, target, (current) => {
      const m = markRegion(current, picked, first.regionId);
      if (!m) throw pickNotFound();
      return m.html;
    });
    await storeLocalPart(localId, target, sent);
  }
  const lock: ShareLock = { target: regionTarget(target, first.regionId), everyone: who.everyone, userIds: who.userIds };
  await setLock(localId, lock);
  return lock;
}
