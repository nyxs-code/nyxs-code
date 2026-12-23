// What the app tells the video tools about its chats: which one is on screen, each one's folder,
// its permission mode and the user's Stop. Kept apart from videoControl.ts, which brings the
// editor's engine with it, so a turn (assistantTurn.ts, which Nyxs Code runs too) can say this
// without loading that.

import type { Settings } from "@/lib/settings";

/** The model a chat answers with, for what the editor asks it on its own (translating subtitles). */
export interface ChatModel {
  modelId: string;
  settings: Settings;
}

/** What a chat's turn runs with. */
export interface WorkingChat extends ChatModel {
  workspace?: string | null;
}

let activeChat: () => string | undefined = () => undefined;
let workspaceOfChat: (chat: string) => string | null | undefined = () => undefined;
let abortChat: (chat: string) => void = () => undefined;
let modelOfChat: (chat: string | undefined) => ChatModel | null = () => null;
const working = new Map<string, WorkingChat>();

const planChats = new Set<string>();
const stoppedChats = new Set<string>();
const turns = new Map<string, number>();
/** The reply each chat's last turn writes: the id of its first message. */
const replies = new Map<string, string>();
const turnListeners = new Set<(chat: string) => void>();

/** The chats' engine (useVideoEngine.ts) says which one is on screen and what folder each one has. */
export function setVideoChatContext(ctx: { active: () => string | undefined; workspaceOf: (chat: string) => string | null | undefined }): void {
  activeChat = ctx.active;
  workspaceOfChat = ctx.workspaceOf;
}

/** The app says how to stop a chat's turn, for the editor's Stop button. */
export function setVideoAgentStopper(stop: (chat: string) => void): void {
  abortChat = stop;
}

/** The app says which model each chat has; without a chat, the one picked in the composer. */
export function setVideoModelSource(source: (chat: string | undefined) => ChatModel | null): void {
  modelOfChat = source;
}

/** A turn starts in `chat` with this model and folder; call what it returns when the turn ends. A run
 *  without the window has nothing else to tell the agent's tools: they would work in the folder the window
 *  had open last. */
export function noteWorkingChat(chat: string | undefined, turn: WorkingChat): () => void {
  if (!chat) return () => undefined;
  working.set(chat, turn);
  return () => {
    if (working.get(chat) === turn) working.delete(chat);
  };
}

/** The model `chat` (or the chat on screen) is working with, or the one it would answer with. */
export function videoChatModel(chat = activeChat()): ChatModel | null {
  return (chat && working.get(chat)) || modelOfChat(chat);
}

/** A turn starts in `chat`: the user's Stop lasts until they send something, and the MCP path
 *  has no other way to learn the chat's permission mode. `reply`: the message the turn answers in, which
 *  its changes to a video are kept under. */
export function noteVideoChatTurn(chat: string | undefined, permissionMode: string, reply?: string): void {
  if (!chat) return;
  stoppedChats.delete(chat);
  if (permissionMode === "plan") planChats.add(chat);
  else planChats.delete(chat);
  turns.set(chat, videoChatTurn(chat) + 1);
  if (reply) replies.set(chat, reply);
  else replies.delete(chat);
  for (const l of [...turnListeners]) l(chat);
}

/** Which of its turns `chat` is in, counted since the app opened. */
export const videoChatTurn = (chat: string | undefined): number => turns.get(chat ?? "") ?? 0;

/** What a reply's changes to a video are kept under (`by` in historySteps.ts). */
export const replyKey = (chat: string, reply: string): string => `${chat}/${reply}`;

/** The key of the reply `chat` is writing, or wrote last. */
export function currentReply(chat: string | undefined): string | undefined {
  const reply = chat && replies.get(chat);
  return reply ? replyKey(chat, reply) : undefined;
}

/** Whether a reply's key is of this chat. */
export const isReplyOf = (key: string, chat: string | undefined): boolean => !!chat && key.startsWith(`${chat}/`);

/** The editor, once loaded, wants to know when a turn starts. */
export function onVideoChatTurn(listener: (chat: string) => void): void {
  turnListeners.add(listener);
}

export function chatInPlanMode(chat: string | undefined): boolean {
  return !!chat && planChats.has(chat);
}

/** The chat an agent works in is the one the user is looking at (or it names none). */
export function isVideoChatOnScreen(chat: string | undefined): boolean {
  return !chat || chat === activeChat();
}

/** The folder `chat` works in, as the app knows it or as its turn started. */
export function workspaceOfVideoChat(chat: string): string | null | undefined {
  return workspaceOfChat(chat) ?? working.get(chat)?.workspace;
}

/** Ends `chat`'s turn, and refuses its video edits until the user writes to it again. */
export function stopVideoChat(chat: string): void {
  stoppedChats.add(chat);
  abortChat(chat);
}

export function videoChatStopped(chat: string | undefined): boolean {
  return !!chat && stoppedChats.has(chat);
}

/** Test hook: forgets every chat. */
export function resetVideoChatsForTests(): void {
  planChats.clear();
  stoppedChats.clear();
  turns.clear();
  replies.clear();
  working.clear();
  activeChat = () => undefined;
  workspaceOfChat = () => undefined;
  modelOfChat = () => null;
}
