/** The kinds of artifact, in the order the Artifacts page shows them ("Make something new"). */
export const ARTIFACT_TYPES = ["document", "slides", "sheet", "design", "data", "whiteboard"] as const;

export type ArtifactKind = (typeof ARTIFACT_TYPES)[number];
/** "other": anything the agent made that isn't one of the kinds (a page, a tool, a game). */
export type ArtifactType = ArtifactKind | "other";

/** The kinds still marked as Beta. */
export const BETA_TYPES: ReadonlySet<ArtifactType> = new Set(["sheet", "whiteboard"]);

export const isArtifactType = (v: unknown): v is ArtifactType => v === "other" || (ARTIFACT_TYPES as readonly unknown[]).includes(v);

export const ARTIFACT_NAME_MAX = 120;

/** Who someone is on a shared artifact (docs/artefactos-compartidos-spec.md, "Modelo"). */
export type ShareRole = "owner" | "editor" | "viewer";

export interface ShareUser {
  id: number;
  email: string;
  name?: string;
  picture?: string;
}

/** What makes a local artifact a shared one: the server's copy it follows. */
export interface ArtifactShare {
  /** The server's id (a uuid). Pulled artifacts are stored locally as `shared-<remoteId>`. */
  remoteId: string;
  role: ShareRole;
  owner: ShareUser;
  /** The server's version of each part as this computer last synced it. */
  versions: Record<string, number>;
  /** Set once the owner deleted it on the server (it stays readable a few days). */
  deletedAt?: string | null;
  /** The server's revision of the artifact as last seen, to skip catch-ups with nothing new. */
  rev?: number;
}

/** An artifact as the app keeps it (`agent/artifacts.rs` stores it whole as JSON). */
export interface Artifact {
  id: string;
  name: string;
  type: ArtifactType;
  createdAt: number;
  /** When its page last changed. */
  updatedAt: number;
  /** When the user last opened it; the page sorts by this by default. */
  openedAt: number;
  /** The page's current version (each write is one). */
  version: number;
  description?: string;
  /** Pinned in the sidebar ("Fijar en la barra lateral"). */
  pinned?: boolean;
  folderId?: string;
  projectId?: string;
  /** The session that made it or last changed it, where opening it continues. */
  sessionId?: string;
  workspace?: string | null;
  /** Present when it's shared through the account (sharing/sync.ts keeps it). */
  share?: ArtifactShare;
  /** Set by the list, not saved: it has a thumbnail, taken at `thumbAt`. */
  thumb?: boolean;
  thumbAt?: number;
}

export interface ArtifactFolder {
  id: string;
  name: string;
  createdAt: number;
}
