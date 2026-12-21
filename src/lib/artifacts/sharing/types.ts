import type { ArtifactType, ShareRole, ShareUser } from "../types";

// The shapes of shared artifacts as the app uses them (docs/artefactos-compartidos-spec.md).

export type { ShareRole, ShareUser };

export interface ShareMember extends ShareUser {
  role: ShareRole;
}

export interface ShareInvite {
  id: string;
  email: string;
  role: Exclude<ShareRole, "owner">;
  preview: boolean;
  createdAt: string;
  expiresAt: string;
}

/** `target`: `artifact`, `part:<part>` or `region:<part>#<regionId>`. With `everyone` it holds
 *  for everybody but the owner; without, only for `userIds`. */
export interface ShareLock {
  target: string;
  everyone: boolean;
  userIds: number[];
}

export interface ShareDetails {
  remoteId: string;
  name: string;
  role: ShareRole;
  owner: ShareUser;
  members: ShareMember[];
  invites: ShareInvite[];
  locks: ShareLock[];
}

export interface IncomingInvite {
  id: string;
  artifact: { id: string; name: string; kind: ArtifactType };
  from: ShareUser;
  role: Exclude<ShareRole, "owner">;
  message?: string;
  preview: boolean;
  lockedForYou: number;
  createdAt: string;
  expiresAt: string;
}

export interface InvitePreview {
  kind: ArtifactType;
  parts: { part: string; content: string }[];
  locks: ShareLock[];
}

export interface PresenceUser {
  userId: number;
  name?: string;
  picture?: string;
  where?: string;
  agent?: boolean;
}

/** A shared artifact in the account's list (`GET /api/artifacts`). */
export interface RemoteSummary {
  id: string;
  name: string;
  kind: ArtifactType;
  role: ShareRole;
  owner: ShareUser;
  members: number;
  rev: number;
  createdAt: string;
  updatedAt: string;
  updatedBy?: { id: number; name?: string } | null;
  deletedAt?: string | null;
}

export interface RemotePartInfo {
  part: string;
  version: number;
  bytes?: number;
  updatedBy?: { id: number; name?: string } | null;
  updatedAt?: string;
}

/** `GET /api/artifacts/{id}`. */
export interface RemoteDetails {
  artifact: RemoteSummary;
  members: { userId: number; email: string; name?: string; picture?: string; role: ShareRole }[];
  invites?: ShareInvite[];
  locks: ShareLock[];
  parts: RemotePartInfo[];
}

export interface RemotePart {
  part: string;
  version: number;
  content: string;
}
