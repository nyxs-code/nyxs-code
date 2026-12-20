import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { requestEditVideoFile } from "@/components/video/editVideoFile";
import { invoke } from "@/lib/ipc";
import { requestVideoOpen } from "@/lib/video/videoOpen";

/** What Nyxs asks this window to open (`video_app_open` in video_window.rs): a folder, a file to
 *  make a project from ("Edit in Video"), or a project of the folder by its slug. */
export interface VideoAppOpen {
  workspace?: string | null;
  file?: string | null;
  slug?: string | null;
}

/** Only says a request is waiting: `video_app_take_open` hands it over, once. */
export const VIDEO_APP_OPEN_EVENT = "video-app-open";

const takeOpen = () => invoke<VideoAppOpen | null>("video_app_take_open").catch(() => null);

function handOver(req: VideoAppOpen): void {
  if (req.file) requestEditVideoFile(req.file);
  else if (req.slug) requestVideoOpen({ slug: req.slug });
}

/**
 * Follows Nyxs' requests to open something here. A request for another folder switches to it
 * first and hands the file or project to the Video view only once the view is on that folder:
 * handed over at once, the switch would close what it opened.
 */
export function useVideoAppOpen(workspace: string | null, setWorkspace: (ws: string) => void): void {
  const shown = useRef(workspace);
  const waiting = useRef<VideoAppOpen | null>(null);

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
        setWorkspace(req.workspace);
      } else handOver(req);
    };
    void listen(VIDEO_APP_OPEN_EVENT, () => void take()).then(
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
  }, [setWorkspace]);
}
