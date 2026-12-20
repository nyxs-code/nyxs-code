/** A video's history on disk (src-tauri/src/video/history/): its undo steps and its versions. */
import { invoke } from "@/lib/ipc";
import type { StepFiles, StepsDelta, StepsWritten, StoredHistory } from "./historySteps";

export type VersionReason = "auto" | "close" | "agent" | "restore" | "named";

/** What changed, counted. `first`: there is nothing before to compare it with. */
export interface VersionChanges {
  added: number;
  removed: number;
  changed: number;
  texts: number;
  scenes: number;
  format: boolean;
  first: boolean;
}

export interface VideoVersion {
  id: string;
  /** Milliseconds since the epoch. */
  at: number;
  reason: VersionReason;
  name?: string;
  /** Since the version before. */
  changes: VersionChanges;
  /** Names of its media that are no longer in the project. */
  missing: string[];
  /** It has scenes with code. */
  scenes: boolean;
}

export interface VersionList {
  /** Newest first. */
  versions: VideoVersion[];
  bytes: number;
}

/** A version against the video as it is: `added` is what the version has and the video doesn't. */
export interface VersionDifference {
  changes: VersionChanges;
  /** Clip ids. */
  added: string[];
  removed: string[];
  changed: string[];
  /** Files of the scenes. */
  scenes: string[];
}

export const openSteps = (workspace: string, slug: string) => invoke<StoredHistory | null>("video_history_open", { workspace, slug });

/** Steps that led to a document that is already on disk. */
export const appendSteps = (workspace: string, slug: string, json: string, steps: StepsDelta) =>
  invoke<StepsWritten | null>("video_history_append", { workspace, slug, json, steps });

/** Saves the document with the steps that led to it. */
export async function writeWithSteps(workspace: string, slug: string, json: string, steps: StepsDelta | null): Promise<{ hash: string | null; steps: StepsWritten | null }> {
  const r = await invoke<string | { hash: string; steps: StepsWritten | null } | null>("video_write_timeline", { workspace, slug, json, ...(steps ? { steps } : {}) });
  return r && typeof r === "object" ? r : { hash: r ?? null, steps: null };
}

/** Keeps the video as it is on disk; null when it is the last version again. `open`: what there was no
 *  time to keep when it was closed. */
export const saveVersion = (workspace: string, slug: string, reason: "auto" | "close" | "open" | "agent" | "named", name?: string) =>
  invoke<Omit<VideoVersion, "missing" | "scenes"> | null>("video_version_save", { workspace, slug, reason, name: name ?? null });

export const listVersions = (workspace: string, slug: string) => invoke<VersionList>("video_versions", { workspace, slug });
export const versionDocument = (workspace: string, slug: string, id: string) => invoke<string>("video_version_document", { workspace, slug, id });
export const compareVersion = (workspace: string, slug: string, id: string) => invoke<VersionDifference>("video_version_compare", { workspace, slug, id });
export const renameVersion = (workspace: string, slug: string, id: string, name: string) => invoke<void>("video_version_name", { workspace, slug, id, name });
export const deleteVersion = (workspace: string, slug: string, id: string) => invoke<void>("video_version_delete", { workspace, slug, id });

/** Keeps what there is and puts the version's scenes back; its document is the caller's to write. */
export const putVersionBack = (workspace: string, slug: string, id: string) =>
  invoke<StepFiles & { document: string; files: boolean }>("video_version_restore", { workspace, slug, id });

/** The scenes as in version `to`, after they were left as in `expect`. `skipped`: files that changed
 *  since, left as they are. */
export const versionFiles = (workspace: string, slug: string, to: string, expect: string) =>
  invoke<{ skipped: string[] }>("video_version_files", { workspace, slug, to, expect });
