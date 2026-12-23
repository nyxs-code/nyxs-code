import { openOtherApp } from "@/lib/otherApp";

/** "Edit in Video" on a video file, inside Nyxs Video: the editor makes a project from
 *  the file. Same pattern as videoOpen.ts: an event for a mounted editor, and a pending request
 *  for one that mounts afterwards. */
export const EDIT_VIDEO_FILE_EVENT = "nyxs:edit-video-file";

export const VIDEO_FILE_RE = /\.(mp4|mov|webm|mkv|avi|m4v)$/i;

let pending: string | null = null;

/** "Edit in Video" from Nyxs Code (the Files panel): Nyxs Video opens, or comes up, on the file's
 *  folder and hands the file to its editor. */
export function editInNyxsVideo(workspace: string | null, file: string): void {
  void openOtherApp({ ...(workspace ? { workspace } : {}), file }).catch((e) => console.warn("couldn't open Nyxs Video", e));
}

export function requestEditVideoFile(path: string): void {
  pending = path;
  window.dispatchEvent(new CustomEvent<string>(EDIT_VIDEO_FILE_EVENT, { detail: path }));
}

/** The project whose folder holds this file (its render in out/, its media): editing it means
 *  that project, not a new one holding another copy. */
export function projectOwningFile<T extends { path: string }>(projects: T[], file: string): T | null {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const f = norm(file);
  return projects.find((p) => f.startsWith(`${norm(p.path)}/`)) ?? null;
}

export function takePendingEditVideoFile(): string | null {
  const p = pending;
  pending = null;
  return p;
}
