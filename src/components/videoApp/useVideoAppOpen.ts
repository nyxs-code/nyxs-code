import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { requestEditVideoFile } from "@/components/video/editVideoFile";
import { invoke } from "@/lib/ipc";
import type { AppOpenRequest } from "@/lib/otherApp";
import { requestVideoOpen } from "@/lib/video/videoOpen";

/** Only says a request is waiting: `app_take_open` hands it over, once. */
export const APP_OPEN_EVENT = "app-open-request";

const takeOpen = () => invoke<AppOpenRequest | null>("app_take_open").catch(() => null);

function handOver(req: AppOpenRequest): void {
  if (req.file) requestEditVideoFile(req.file);
  else if (req.slug) requestVideoOpen({ slug: req.slug });
}

/**
 * Follows what Nyxs Code asks to open here ("Edit in Video"): a folder, a file to make a project
 * from, or a project of the folder by its slug. A request for another folder switches to it (it's
 * then this app's folder, as if picked here) and hands the file or project to the Video view only once the view is on that folder:
 * handed over at once, the switch would close what it opened.
 */
export function useVideoAppOpen(workspace: string | null, switchTo: (ws: string) => Promise<void>): void {
  const shown = useRef(workspace);
  const waiting = useRef<AppOpenRequest | null>(null);

  // After the Video view's effects (a child's run first), so it already listens on the new folder.
  useEffect(() => {
    shown.current = workspace;
    const req = waiting.current;
    if (!req || req.workspace !== workspace) return;
    waiting.current = null;
    handOver(req);
  }, [workspace]);

  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    const take = async () => {
      const req = await takeOpen();
      if (gone || !req) return;
      if (req.workspace && req.workspace !== shown.current) {
        waiting.current = req;
        void switchTo(req.workspace);
      } else handOver(req);
    };
    void listen(APP_OPEN_EVENT, () => void take()).then(
      (un) => {
        if (gone) return un();
        off = un;
        // A request made before this window listened (the one that opened it) is waiting already.
        void take();
      },
      () => {},
    );
    return () => {
      gone = true;
      off?.();
    };
  }, [switchTo]);
}
