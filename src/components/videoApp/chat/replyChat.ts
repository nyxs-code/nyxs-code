import { createContext } from "react";

/** The chat on screen, and the parts of its replies that aren't the last one: a reply cut in two has its button
 *  under all of it. */
export const ReplyChat = createContext<{ chatId: string | null; earlier: readonly string[] }>({ chatId: null, earlier: [] });
