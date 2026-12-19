import { invoke } from "@/lib/ipc";

// A session started without a folder works in one of its own, which Nyxs makes among its data
// (src-tauri/src/agent/scratch.rs). For the user it has none: those folders are never listed as
// projects, and a new session doesn't go on in another's.

const SCRATCH = /[\\/]scratch-\d{4}-\d{2}-\d{2}-[0-9a-f]{6}[\\/]*$/;

export const isScratchFolder = (path: string | null | undefined): boolean => !!path && SCRATCH.test(path);

/** The folder the user chose, if any: null for a session's own. */
export const chosenFolder = (path: string | null | undefined): string | null => (path && !isScratchFolder(path) ? path : null);

/** The one made for the message on its way, which no session has yet. */
let fresh: string | null = null;

/** A folder for the next session. The same one until a session takes it: the message is sent again
 *  once the app has it open, which can take more than one try. */
export async function newScratchFolder(): Promise<string> {
  fresh ??= await invoke<string>("nyxs_scratch_new");
  return fresh;
}

/** Whether a new session can start in `path`: not in another's folder. */
export const isFreshScratch = (path: string): boolean => fresh === path;

/** It has its session. */
export function scratchTaken(path: string): void {
  if (fresh === path) fresh = null;
}
