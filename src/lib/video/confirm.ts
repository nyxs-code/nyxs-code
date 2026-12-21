import type { TemplateInfo, VideoProjectInfo } from "./videoApi";
import type { VideoVersion } from "./videoHistory";

/** What the editor asks the user to accept. The dialog and its words belong to the Video view. */
export type VideoConfirmRequest =
  | { kind: "delete-project"; project: VideoProjectInfo }
  | { kind: "delete-template"; template: TemplateInfo }
  | { kind: "delete-version"; version: VideoVersion }
  | { kind: "free-space"; files: number; bytes: number };

type Host = (request: VideoConfirmRequest, done: (accepted: boolean) => void) => void;

let host: Host | null = null;

/** The Video view registers the dialog its own delete button uses; null while it isn't mounted. */
export function registerVideoConfirmHost(next: Host): () => void {
  host = next;
  return () => {
    if (host === next) host = null;
  };
}

export function videoConfirmAvailable(): boolean {
  return !!host;
}

/** Resolves what the user chose. There is no host when the Video view isn't on screen. */
export function askVideoConfirm(request: VideoConfirmRequest): Promise<boolean> {
  const ask = host;
  if (!ask) return Promise.reject(new Error("no confirmation host"));
  return new Promise((resolve) => ask(request, resolve));
}