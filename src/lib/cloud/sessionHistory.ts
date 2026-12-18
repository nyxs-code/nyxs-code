// A whole conversation in one text, to go on with it in another computer: "Continue in the cloud"
// takes it to the session's host and "Bring to this computer" back (docs/nube-spec.md). Both ends use
// this file. Unlike the events, it has the model's own copy of each turn (`responseMessages`), so the
// next one starts with all the context.
//
// What only works where it was made stays behind: the folders, the agent CLIs' own sessions (they
// start another one, given the conversation as text) and the history of the files' changes.
import type { ChatMessage } from "@/components/Message";
import type { Chat } from "@/lib/chatStore";

const VERSION = 1;

/** What goes with the messages. */
const FIELDS = ["title", "summary", "compactedUpTo", "compactions", "plan", "contextTokens", "usageTotals", "goal", "model", "effort", "permissionMode"] as const;
export type CarriedChat = Pick<Chat, (typeof FIELDS)[number] | "messages">;

/** An image that a reply names by its path: the other computer doesn't have the file. */
export interface HistoryImage {
  name: string;
  mime: string;
  /** In base64. */
  data: string;
}

export interface SessionHistory {
  chat: CarriedChat;
  /** The folder it worked in. The conversation names files under it. */
  from: string | null;
  /** By the path, as `imageRefs` gives it. */
  images: Record<string, HistoryImage>;
}

/** As the chat reads them (message/markdown.tsx). */
const IMAGE = /!\[[^\]]*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g;
/** What any computer can open, and what isn't a file. */
const ELSEWHERE = /^(?:data:|blob:|(?!file:)[a-z][a-z0-9+.-]*:\/\/)/i;

/** The images on disk that a reply shows, as it names them. */
export function imageRefs({ role, content, toolData }: ChatMessage): string[] {
  if (role !== "assistant") return [];
  const refs = new Set<string>();
  if (content.includes("![")) for (const [, ref] of content.matchAll(IMAGE)) if (!ELSEWHERE.test(ref)) refs.add(ref);
  for (const { thumbnail } of Object.values(toolData ?? {})) if (thumbnail) refs.add(thumbnail);
  return [...refs];
}

/** The conversation as text. `images`: what the app could read of `imageRefs`; the rest shows as
 *  missing there. */
export function exportHistory(chat: Chat, images: Record<string, HistoryImage> = {}): string {
  const carried: Record<string, unknown> = { messages: chat.messages };
  for (const field of FIELDS) if (chat[field] !== undefined) carried[field] = chat[field];
  return JSON.stringify({ v: VERSION, from: chat.worktree?.path ?? chat.workspace ?? null, chat: carried, images });
}

/** A message without what names a session of an agent's CLI, which is only in the other computer. */
function movable(m: ChatMessage): ChatMessage {
  const { streaming: _was, responseMessages, ...rest } = m;
  if (!responseMessages) return rest;
  return {
    ...rest,
    responseMessages: responseMessages.map((r) => {
      const { providerOptions, ...own } = r as typeof r & { providerOptions?: Record<string, { sessionId?: unknown } | undefined> };
      if (!providerOptions) return r;
      const kept = Object.entries(providerOptions).filter(([, o]) => typeof o?.sessionId !== "string");
      return (kept.length ? { ...own, providerOptions: Object.fromEntries(kept) } : own) as typeof r;
    }),
  };
}

const isMessage = (m: unknown): m is ChatMessage => {
  const { id, role, content } = (m ?? {}) as Partial<ChatMessage>;
  return typeof id === "string" && (role === "user" || role === "assistant") && typeof content === "string";
};

/** Throws when it isn't one, or it is of a newer Nyxs. */
export function importHistory(text: string): SessionHistory {
  const read = JSON.parse(text) as { v?: unknown; from?: unknown; chat?: Partial<CarriedChat>; images?: Record<string, HistoryImage> } | null;
  const messages: unknown = read?.chat?.messages;
  if (read?.v !== VERSION || !Array.isArray(messages) || !messages.every(isMessage)) throw new Error("That isn't a conversation of this version of Nyxs.");
  const chat: Record<string, unknown> = { title: "", messages: messages.map(movable) };
  for (const field of FIELDS) if (read.chat![field] !== undefined) chat[field] = read.chat![field];
  return { chat: chat as unknown as CarriedChat, from: typeof read.from === "string" ? read.from : null, images: read.images ?? {} };
}
