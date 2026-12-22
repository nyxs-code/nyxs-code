import { stepClear, type ClearStep } from "@/lib/clearedChats";
import { clearSystemPromptCache } from "@/lib/systemPrompt";
import type { AppScope } from "./appScope";

/** Undoes or redoes a `/clear` of a chat in memory: from its empty conversation or its menu. */
export async function stepSessionClear(step: ClearStep, chatId: string, { liveChatsRef, setChats }: Pick<AppScope, "liveChatsRef" | "setChats">): Promise<void> {
  const done = await stepClear(
    step,
    chatId,
    () => liveChatsRef.current.find((c) => c.id === chatId),
    (id, patch) => setChats((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c))),
  ).catch((e: unknown) => {
    console.warn(`[clear] couldn't ${step} the clear of ${chatId}:`, e);
    return false;
  });
  if (done) clearSystemPromptCache();
}
