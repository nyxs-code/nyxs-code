import type { SendPayload } from "@/components/ui/claude-style-chat-input";

/** The composer of the chat on screen fills this in (ClaudeChatInput's `fillRef`). */
export const videoChatFillRef: { current: ((value: string | SendPayload) => void) | null } = { current: null };

/** Puts `text` in Nyxs Video's chat composer without sending it ("Ask Nyxs…" of the editor):
 *  false when no chat is on screen. */
export function fillVideoChat(text: string): boolean {
  if (!videoChatFillRef.current) return false;
  videoChatFillRef.current(text);
  return true;
}
