import { createContext, useContext } from "react";
import type { VideoProjectRef } from "@/lib/chatStore";
import type { VideoEngine } from "./useVideoEngine";

export const VideoChatsContext = createContext<VideoEngine | null>(null);
/** The project each chat edits: apart, as it's the same function always, so what only needs it
 *  isn't drawn again as the chats change. */
export const ChatProjectsContext = createContext<(chatId: string) => VideoProjectRef | undefined>(() => undefined);

/** The window's chats (VideoChats.tsx). */
export function useVideoChats(): VideoEngine {
  const engine = useContext(VideoChatsContext);
  if (!engine) throw new Error("useVideoChats needs <VideoChats> around it.");
  return engine;
}

export const useChatProjects = () => useContext(ChatProjectsContext);
