import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import type { VideoProjectRef } from "@/lib/chatStore";
import { requestVideoOpen } from "@/lib/video/videoOpen";
import { useChatProjects } from "./chat/videoChatsContext";

/** A clicked notification opens the project of the chat it came from (agent/notify.rs brings the
 *  window to the front): in its folder first when it is another one, as `useVideoAppOpen` does. */
export function useNotificationOpen(workspace: string | null, switchTo: (ws: string) => Promise<void>): void {
  const projectOf = useChatProjects();
  const waiting = useRef<VideoProjectRef | null>(null);
  const shown = useRef(workspace);

  // After the Video view's effects, so it already listens on the new folder.
  useEffect(() => {
    shown.current = workspace;
    const project = waiting.current;
    if (!project || project.workspace !== workspace) return;
    waiting.current = null;
    requestVideoOpen({ slug: project.slug });
  }, [workspace]);

  useEffect(() => {
    const off = listen<string>("notification-open", ({ payload }) => {
      const project = payload ? projectOf(payload) : undefined;
      if (!project) return;
      if (project.workspace === shown.current) return requestVideoOpen({ slug: project.slug });
      waiting.current = project;
      void switchTo(project.workspace);
    });
    return () => void off.then((fn) => fn(), () => undefined);
  }, [projectOf, switchTo]);
}
