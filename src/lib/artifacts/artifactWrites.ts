import type { Artifact } from "./types";

// Every place that writes an artifact's content to disk tells this module, so the sharing sync
// (sharing/sync.ts) can push it to the server. It's a module of its own with no imports of the
// stores, so artifactStore, designStore, designAgent and assets can all call it without import
// cycles, and the sync can listen without the stores knowing about the server.

/** A part of an artifact's content was written locally: `page`, `design`, `board:<id>` or
 *  `asset:<name>` (assets as base64). The page of a design is reported as `page` too; the sync
 *  maps it to the design's `board:main`. */
export interface ArtifactPartWrite {
  id: string;
  part: string;
  content: string;
  /** The design editor saves often: the sync waits for a pause before pushing these. */
  frequent?: boolean;
}

type PartListener = (w: ArtifactPartWrite) => void;
type RenameListener = (a: Artifact, before: Artifact) => void;
/** Runs before an artifact's files are deleted; throwing keeps them. */
type DeleteGuard = (a: Artifact) => Promise<void>;

const partListeners = new Set<PartListener>();
const renameListeners = new Set<RenameListener>();
let deleteGuard: DeleteGuard | null = null;

export function notifyArtifactPartWrite(w: ArtifactPartWrite): void {
  partListeners.forEach((l) => {
    try {
      l(w);
    } catch (e) {
      console.warn("[artifacts] a write listener failed:", e);
    }
  });
}

export function onArtifactPartWrite(l: PartListener): () => void {
  partListeners.add(l);
  return () => partListeners.delete(l);
}

export function notifyArtifactRenamed(a: Artifact, before: Artifact): void {
  renameListeners.forEach((l) => l(a, before));
}

export function onArtifactRenamed(l: RenameListener): () => void {
  renameListeners.add(l);
  return () => renameListeners.delete(l);
}

export function setArtifactDeleteGuard(g: DeleteGuard | null): void {
  deleteGuard = g;
}

export async function guardArtifactDelete(a: Artifact): Promise<void> {
  if (deleteGuard) await deleteGuard(a);
}
