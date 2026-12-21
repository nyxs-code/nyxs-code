import { createContext, type ReactNode } from "react";
import type { ChatMessage } from "@/components/Message";

export type ReplyFooterFn = (message: ChatMessage) => ReactNode;

/** What a window puts under each finished reply (Nyxs Video, taking back what it did to the video). One
 *  function for as long as the chat is on screen: another each time would draw every row again. */
export const ReplyFooter = createContext<ReplyFooterFn | null>(null);
