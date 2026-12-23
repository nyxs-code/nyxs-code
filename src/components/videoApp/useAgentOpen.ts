import { useEffect, useRef, useState } from "react";
import { workspaceOfVideoChat } from "@/lib/video/videoChats";
import { OPEN_VIDEO_EVENT, requestVideoOpen, type VideoOpenRequest } from "@/lib/video/videoOpen";

/** The chat whose agent opened or made a project here, and that project. */
export interface AgentOpen {
  chat: string;
  slug: string;
}

/**
 * The agent's `open_project` and `create_project` ask for the project with `OPEN_VIDEO_EVENT`,
 * which the Video view honors (it is mounted at the start too). This adds what the view can't know:
 * which chat asked, so the column goes on with that one beside the new project, and its folder,
 * which the window switches to first when it is another (then asks again, once the view is on it).
 * A request from another chat while a project is open is left alone, as the view leaves it: that
 * agent edits without showing it.
 */
export function useAgentOpen(chatId: string | undefined, workspace: string | null, switchTo: (ws: string) => Promise<void>): AgentOpen | null {
  const [asked, setAsked] = useState<AgentOpen | null>(null);
  const live = useRef({ chatId, workspace });
  const again = useRef<VideoOpenRequest | null>(null);

  useEffect(() => {
    live.current = { chatId, workspace };
    const req = again.current;
    if (!req?.chat || workspaceOfVideoChat(req.chat) !== workspace) return;
    again.current = null;
    requestVideoOpen(req);
  }, [chatId, workspace]);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const req = (e as CustomEvent<VideoOpenRequest>).detail;
      const { chatId: shown, workspace: folder } = live.current;
      if (!req?.chat || (shown && req.chat !== shown)) return;
      setAsked({ chat: req.chat, slug: req.slug });
      const ws = workspaceOfVideoChat(req.chat);
      if (ws && ws !== folder) {
        again.current = req;
        void switchTo(ws);
      }
    };
    window.addEventListener(OPEN_VIDEO_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_VIDEO_EVENT, onOpen);
  }, [switchTo]);

  return asked;
}
