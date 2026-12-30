import type { ChatMessage } from "@/components/Message";
import type { SendPayload } from "@/components/ui/claude-style-chat-input";
import type { Chat, CompactionMark } from "@/lib/chatStore";
import { pickedElementsOf } from "@/lib/pickedElement";
import { closeOpenTools } from "@/lib/toolMarkers";

/** A compaction during the reply `replyId` (Nyxs' own or Claude Code's), as the divider `/compact`
 *  leaves: right before that reply, after the message it answers. It summarized what came before
 *  the reply, and the reply went on from the summary. */
export function compactionBeforeReply(messages: ChatMessage[], replyId: string, mark: Omit<CompactionMark, "afterId">): CompactionMark | null {
  const idx = messages.findIndex((m) => m.id === replyId);
  if (idx < 0) return null;
  // A reply with nothing before it (a turn Claude Code woke on its own) has the divider after it.
  return { afterId: messages[idx - 1]?.id ?? replyId, ...mark };
}

/** A plain text message for the chat box's send path. */
export const textPayload = (message: string, model: string): SendPayload => ({
  message,
  files: [],
  pastedContent: [],
  model,
  isThinkingEnabled: false,
});

/** A copy of `chat` up to and including `messageId`, as a new chat `id`. The summary comes along
 *  only if it covers messages the copy still has. Its worktree is the caller's to make: two sessions
 *  never share one. */
export function forkChat(chat: Chat, messageId: string, id: string, title: string): Chat | null {
  const idx = chat.messages.findIndex((m) => m.id === messageId);
  if (idx < 0) return null;
  const messages = chat.messages.slice(0, idx + 1).map((m) => ({ ...m, streaming: false }));
  const keepSummary = (chat.compactedUpTo ?? 0) <= messages.length;
  return {
    id,
    title,
    workspace: chat.workspace,
    messages,
    model: chat.model,
    permissionMode: chat.permissionMode,
    effort: chat.effort,
    environmentId: chat.environmentId,
    contextTokens: chat.contextTokens,
    summary: keepSummary ? chat.summary : undefined,
    compactedUpTo: keepSummary ? chat.compactedUpTo : undefined,
  };
}

/** Sending a user message again (or an edited version, `text`): the chat goes back to just
 *  before it and the message is sent with its pasted text and picked elements. Null when it
 *  can't be resent (not a user message, has images, or is empty). */
export function resendOf(
  messages: ChatMessage[],
  userMessageId: string,
  text: string | undefined,
  model: string,
): { messages: ChatMessage[]; payload: SendPayload } | null {
  const idx = messages.findIndex((m) => m.id === userMessageId);
  const original = messages[idx];
  if (!original || original.role !== "user" || original.images?.length) return null;
  const message = (text ?? original.content).trim();
  if (!message) return null;
  return {
    messages: messages.slice(0, idx),
    payload: {
      ...textPayload(message, model),
      pastedContent: (original.pasted ?? []).map((content, i) => ({ id: `resend-${i}`, content, timestamp: new Date() })),
      elements: pickedElementsOf(original),
      ...(original.video ? { video: original.video } : {}),
    },
  };
}

/** The user message a reply answered. */
export function userMessageBefore(messages: ChatMessage[], replyId: string): ChatMessage | undefined {
  const idx = messages.findIndex((m) => m.id === replyId);
  for (let i = idx - 1; i >= 0; i--) if (messages[i].role === "user") return messages[i];
  return undefined;
}

/** Whether the reply at `index` can be asked for again: the user message before it must not
 *  carry images, which aren't kept for resending. */
export function canResendBefore(messages: ChatMessage[], index: number): boolean {
  for (let i = index - 1; i >= 0; i--) {
    if (messages[i].role === "user") return !messages[i].images?.length;
  }
  return false;
}

/** The chat without the reply a reload cut short: everything after its last user message, or after
 *  the last reply that ended whole (only those have `responseMessages`): a turn Claude Code starts
 *  on its own comes after the reply before it, with no user message between them. */
export function dropInterruptedReply(messages: ChatMessage[]): ChatMessage[] {
  let end = messages.length;
  const cut = (m: ChatMessage) => m.role === "assistant" && (m.streaming || !m.responseMessages?.length);
  while (end > 0 && cut(messages[end - 1])) end--;
  return end === messages.length ? messages : messages.slice(0, end);
}

/** A reply's text without the markers the chat uses to place tool cards, todos and plans. */
export function stripToolMarkers(text: string): string {
  return text
    .replace(/⟦TOOLEND⟧[\s\S]*?⟦\/TOOLEND⟧/g, "")
    .replace(/⟦TOOL⟧[\s\S]*?⟦\/TOOL⟧/g, "")
    .replace(/⟦TODO⟧|⟦PLAN⟧/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A message that starts a turn in the minimap: one of yours with text, not a notice. */
export const isMinimapTurn = (m: { role: string; notice?: unknown; content?: string }) =>
  m.role === "user" && !m.notice && !!m.content?.trim();

/** A reply that ended without writing anything or calling a tool. One the provider stopped isn't:
 *  its notice says why. */
export const isEmptyReply = (m: ChatMessage) => m.role === "assistant" && !m.content.trim() && !m.toolData && !m.replyStop;

/** Drops the reply `id` if it ended up empty. */
export function withoutEmptyReply(messages: ChatMessage[], id: string): ChatMessage[] {
  return messages.filter((m) => m.id !== id || !isEmptyReply(m));
}

/** A saved chat without the messages that repeat another's id, which v0.8.102 and earlier could leave
 *  when the app reloaded with a reply running. The last one stays: it's the one in its place. */
export function withoutRepeated(messages: ChatMessage[]): ChatMessage[] {
  const last = new Map(messages.map((m, i) => [m.id, i]));
  return last.size === messages.length ? messages : messages.filter((m, i) => !m.id || last.get(m.id) === i);
}

/** Messages the user queued during a reply were delivered to the model mid-turn: the reply so
 *  far ends there (dropped if still empty), the queued messages follow it, and a new reply
 *  `nextId` starts after them. */
export function withNextSegment(
  messages: ChatMessage[],
  prevId: string,
  delivered: ChatMessage[],
  nextId: string,
  now: number,
): ChatMessage[] {
  const kept = withoutEmptyReply(messages, prevId).map((m) => (m.id === prevId ? { ...m, streaming: false } : m));
  const partOf = messages.find((m) => m.id === prevId)?.partOf ?? prevId;
  return [...kept, ...delivered, { id: nextId, role: "assistant", content: "", streaming: true, startedAt: now, createdAt: now, partOf }];
}

/** The reply a message is of: its own id, or its first part's when the reply was split. */
export const replyIdOf = (m: Pick<ChatMessage, "id" | "partOf">): string => m.partOf ?? m.id;

/** The last part of each reply, by reply: what goes under a whole reply (taking back its changes) goes there. */
export function lastParts(messages: readonly ChatMessage[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of messages) if (m.role === "assistant" && !m.notice) out.set(replyIdOf(m), m.id);
  return out;
}

/** Claude Code compacted in the middle of a reply: the reply so far ends there, with the divider
 *  after it, and goes on in `nextId`, whose clock keeps counting the whole turn. */
export function withCompactionSplit(
  messages: ChatMessage[],
  prevId: string,
  nextId: string,
  mark: Omit<CompactionMark, "afterId">,
  now: number,
): { messages: ChatMessage[]; mark: CompactionMark } {
  const startedAt = messages.find((m) => m.id === prevId)?.startedAt ?? now;
  const split = withNextSegment(messages, prevId, [], nextId, now).map((m) => (m.id === nextId ? { ...m, startedAt } : m));
  return { messages: split, mark: { afterId: split.at(-2)?.id ?? nextId, ...mark } };
}

/** What a reply the user stopped ends with, as it is kept: old chats have it and it's found by its text,
 *  so it never changes. `shownReply` says it in the app's language. */
export const INTERRUPTED_MARK = "_⏹ Interrumpido por el usuario._";

/** A reply as the chat draws it. */
export function shownReply(content: string, interrupted: string): string {
  const said = content.trimEnd();
  return said.endsWith(INTERRUPTED_MARK) ? `${said.slice(0, -INTERRUPTED_MARK.length)}_⏹ ${interrupted}_` : content;
}

/** The reply after the user stopped it: the tools it was still running show as stopped. */
export function interruptedReply(m: ChatMessage): ChatMessage {
  const content = m.content ? closeOpenTools(m.content.trimEnd()) : "";
  return { ...m, content: (content ? content + "\n\n" : "") + INTERRUPTED_MARK, streaming: false };
}
