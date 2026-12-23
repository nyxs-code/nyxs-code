import type { ReactNode } from "react";
import { useVideoEngine } from "./useVideoEngine";
import { ChatProjectsContext, VideoChatsContext } from "./videoChatsContext";

/** Runs the window's chats, for as long as the window lives. What reads them renders again as they
 *  change; `children` don't, so a reply being written never draws the editor. */
export function VideoChats({ children }: { children: ReactNode }) {
  const engine = useVideoEngine();
  return (
    <VideoChatsContext value={engine}>
      <ChatProjectsContext value={engine.actions.projectOf}>{children}</ChatProjectsContext>
    </VideoChatsContext>
  );
}
