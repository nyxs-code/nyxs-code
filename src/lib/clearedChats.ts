import { useEffect, useSyncExternalStore } from "react";
import type { Chat } from "@/lib/chatStore";
import { closeClaudeCodeChat } from "@/lib/claudeCode";
import { invoke } from "@/lib/ipc";
import { withoutOldToolImages } from "@/lib/toolImageHistory";

// Undo and redo of `/clear`. Clearing puts the conversation away and undoing changes it for the one
// before, so whatever was written after the clear is put away too, for the redo: neither loses a
// message. It's kept beside the session's files, so it works after a restart.

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** What `/clear` empties in a chat. */
export type Conversation = Pick<Chat, "messages" | "contextTokens" | "summary" | "compactedUpTo" | "compactions" | "plan">;

interface ClearHistory {
  /** The conversations before this one, the last one cleared at the end. */
  past: Conversation[];
  /** The ones an undo left, the next one to redo at the end. */
  future: Conversation[];
}

export type ClearStep = "undo" | "redo";
type PatchChat = (chatId: string, patch: Partial<Chat>) => void;

/** Conversations kept per chat: the oldest ones go. */
const MAX_KEPT = 10;

/** How long an emptied chat keeps its notice and the veil behind its column. */
export const CLEARED_NOTICE_MS = 10_000;

const EMPTY: ClearHistory = { past: [], future: [] };
const histories = new Map<string, ClearHistory>();
const loading = new Map<string, Promise<ClearHistory>>();
const listeners = new Set<() => void>();

const emptied = (): Conversation => ({ messages: [], contextTokens: 0, summary: "", compactedUpTo: 0, compactions: [], plan: "" });

const conversationOf = (c: Chat): Conversation => ({
  messages: c.messages,
  contextTokens: c.contextTokens,
  summary: c.summary,
  compactedUpTo: c.compactedUpTo,
  compactions: c.compactions,
  plan: c.plan,
});

/** The same messages: a cleared session opened again from its transcript, which a clear with
 *  nothing written after it doesn't change, has them all back already. */
const sameMessages = (a: Conversation, b: Conversation) =>
  a.messages.length === b.messages.length && a.messages.every((m, i) => m.id === b.messages[i].id);

function keep(id: string, history: ClearHistory): void {
  histories.set(id, history);
  for (const l of listeners) l();
}

function load(id: string, workspace: string | null | undefined): Promise<ClearHistory> {
  const known = histories.get(id);
  if (known) return Promise.resolve(known);
  let read = loading.get(id);
  if (!read) {
    const file = isTauri && workspace ? invoke<string>("nyxs_session_read_cleared", { workspace, sessionId: id }) : Promise.resolve("");
    read = file
      .then((json) => {
        const saved = (json ? JSON.parse(json) : {}) as Partial<ClearHistory>;
        const history = { past: saved.past ?? [], future: saved.future ?? [] };
        // A clear made meanwhile wins.
        if (!histories.has(id)) keep(id, history);
        return histories.get(id)!;
      })
      .finally(() => loading.delete(id));
    loading.set(id, read);
  }
  return read;
}

/** The changes of one chat run one at a time: each writes the whole file. */
const queues = new Map<string, Promise<unknown>>();
function inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(id) ?? Promise.resolve()).then(work, work);
  const tail = next.catch(() => undefined).then(() => {
    if (queues.get(id) === tail) queues.delete(id);
  });
  queues.set(id, tail);
  return next;
}

async function save(id: string, workspace: string | null | undefined, history: ClearHistory): Promise<void> {
  keep(id, history);
  if (!isTauri || !workspace) return;
  const slim = (list: Conversation[]) => list.map((c) => ({ ...c, messages: withoutOldToolImages(c.messages) }));
  const json = history.past.length || history.future.length ? JSON.stringify({ past: slim(history.past), future: slim(history.future) }) : "";
  await invoke("nyxs_session_write_cleared", { workspace, sessionId: id, json }).catch((e: unknown) =>
    // It can still be undone until the app closes.
    console.warn(`[clear] couldn't keep what was cleared in ${id}:`, e),
  );
}

/** Ends the agent process of the conversation being put away: the next turn starts, or resumes, the
 *  session of the one that takes its place. */
const endAgent = (chat: Chat) => closeClaudeCodeChat(chat.id, chat.messages.map((m) => m.responseMessages));

/** `/clear`: empties the chat, keeping its conversation for the undo. */
export function clearChat(chat: Chat, patchChat: PatchChat): Promise<void> {
  endAgent(chat);
  patchChat(chat.id, emptied());
  if (!chat.messages.length) return Promise.resolve();
  return inTurn(chat.id, async () => {
    // An unreadable file: a new history would be written over it, so this clear is only undone
    // while the app runs.
    const read = await load(chat.id, chat.workspace).catch((e: unknown) => {
      console.warn(`[clear] couldn't read what was cleared before in ${chat.id}:`, e);
      return null;
    });
    // What an undo had left stays within reach, behind this one.
    const before = [...(read?.past ?? []), ...(read?.future ?? []).filter((c) => c.messages.length)];
    const history = { past: [...before, conversationOf(chat)].slice(-MAX_KEPT), future: [] };
    if (read) await save(chat.id, chat.workspace, history);
    else keep(chat.id, history);
  });
}

/** Brings back the conversation from before a `/clear`, or goes back to the one from after it. False
 *  when there was none. `chatNow` gives the chat as it is when its turn comes. */
export function stepClear(step: ClearStep, id: string, chatNow: () => Chat | undefined, patchChat: PatchChat): Promise<boolean> {
  return inTurn(id, async () => {
    const workspace = chatNow()?.workspace;
    const history = await load(id, workspace);
    const chat = chatNow();
    if (!chat || chat.messages.some((m) => m.streaming)) return false;
    const current = conversationOf(chat);
    const from = [...(step === "undo" ? history.past : history.future)];
    const to = [...(step === "undo" ? history.future : history.past)];
    while (from.length && sameMessages(from[from.length - 1], current)) from.pop();
    const target = from.pop();
    if (target) to.push(current);
    await save(id, workspace, step === "undo" ? { past: from, future: to } : { past: to, future: from });
    if (!target) return false;
    endAgent(chat);
    patchChat(id, { ...emptied(), ...target });
    return true;
  });
}

/** A session moved to another project goes on under a new id, with what was cleared in it. */
export async function carryClearHistory(from: { id: string; workspace: string }, to: { id: string; workspace: string }): Promise<void> {
  const history = await load(from.id, from.workspace).catch(() => EMPTY);
  if (history.past.length || history.future.length) await save(to.id, to.workspace, history);
}

/** Whether a clear of the chat can be undone or redone. It's read from disk the first time. */
export function useClearHistory(id: string, workspace: string | null | undefined, enabled = true): { undo: boolean; redo: boolean } {
  useEffect(() => {
    if (enabled) void load(id, workspace).catch((e: unknown) => console.warn(`[clear] couldn't read what was cleared in ${id}:`, e));
  }, [id, workspace, enabled]);
  const history = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => histories.get(id) ?? EMPTY,
  );
  return { undo: enabled && history.past.length > 0, redo: enabled && history.future.length > 0 };
}

/** Test hook: forgets what is in memory, as a restart does. */
export function __forgetClearHistories(): void {
  histories.clear();
  loading.clear();
}
