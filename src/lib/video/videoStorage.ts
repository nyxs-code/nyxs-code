import { invoke } from "@/lib/ipc";

// Settings › Storage of Nyxs Video, and moving an export where Settings › Export says
// (src-tauri/src/video/storage.rs).

export interface VideoStorageUsage {
  projects: number;
  mediaBytes: number;
  unusedFiles: number;
  unusedBytes: number;
  historyBytes: number;
  cacheBytes: number;
}

export interface FreedSpace {
  files: number;
  bytes: number;
  failed: number;
}

export const storageUsage = (workspace: string) => invoke<VideoStorageUsage>("video_storage_usage", { workspace });

/** Deletes the media inside the folder's videos that none of them, nor their versions, uses. */
export const freeSpace = (workspace: string) => invoke<FreedSpace>("video_free_space", { workspace });

/** Moves a finished export of a video to `folder`; answers where it is now. */
export const moveExport = (workspace: string, slug: string, path: string, folder: string) =>
  invoke<string>("video_export_move", { workspace, slug, path, folder });
