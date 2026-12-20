// What Nyxs' window and Nyxs Video's say to each other about the video project's chat. The chat
// runs in Nyxs' window (agents, saving, permissions); Nyxs Video's shows it and sends to it. Pure
// and light: both windows load it.

import type { ChatMessage } from "@/components/Message";
import type { PermissionDecision } from "@/components/PermissionCard";
import type { AskAnswer, AskQuestion } from "@/lib/agentTools";
import type { VideoProjectRef } from "@/lib/chatStore";
import type { EffortLevel } from "@/lib/effort";
import type { OutgoingMessage } from "@/lib/outgoingMessage";

/** The windows' labels (video_window.rs). */
export const MAIN_WINDOW = "main";
export const VIDEO_WINDOW = "video";

export const VIDEO_CHAT_EVENT = {
  /** Nyxs' window → Video: its page (re)loaded; Video subscribes again. */
  mainReady: "video-chat:main-ready",
  /** Video → Nyxs: show me this project's chat (`SubscribeRequest`). */
  subscribe: "video-chat:subscribe",
  /** Nyxs → Video: the chat changed (`VideoChatUpdate`). */
  update: "video-chat:update",
  /** Video → Nyxs: a message from the composer (`SendRequest`). */
  send: "video-chat:send",
  /** Nyxs → Video: where it went, or why not (`SendReply`). */
  sent: "video-chat:sent",
  /** Video → Nyxs: `{ chatId }`, the user's Stop. */
  stop: "video-chat:stop",
  /** Video → Nyxs: `{ id, decision }`, a permission card's answer. */
  permission: "video-chat:permission",
  /** Video → Nyxs: `{ id, answers }`, a question's answer (null: dismissed). */
  question: "video-chat:question",
  /** Video → Nyxs: `OpenInNyxs`, a card that opens a view of Nyxs (plan, changes). */
  openInNyxs: "video-chat:open-in-nyxs",
} as const;

/** A video project as the chat names it to the agent. */
export interface VideoChatProject extends VideoProjectRef {
  name: string;
  /** The project's own folder. */
  path: string;
}

export interface SubscribeRequest {
  project: VideoProjectRef;
  /** The chat to show (the one whose agent opened the project); without it, the project's own. */
  chatId?: string;
}

export interface MirroredPermission {
  id: string;
  toolName: string;
  input: unknown;
  label: string;
}

export interface MirroredQuestion {
  id: string;
  questions: AskQuestion[];
}

/** What the chat shows besides its messages. */
export interface VideoChatHead {
  title: string;
  /** A turn runs (or Nyxs is summarising the chat). */
  working: boolean;
  model?: string;
  effort?: EffortLevel;
  pending: MirroredPermission[];
  question: MirroredQuestion | null;
}

/** One message's change: its fields that changed (`set`), the ones it lost (`unset`), and text
 *  added at the end of its content while it streams (`append`), so a long reply isn't sent whole
 *  on every tick. */
export interface MessagePatch {
  id: string;
  set?: Partial<ChatMessage>;
  unset?: string[];
  append?: string;
}

/** A change of the chat. `reset`: the whole chat, from nothing (a new subscription, or a chat that
 *  isn't the one shown). Otherwise it follows the one numbered `seq - 1`; one missed means
 *  subscribing again. `chatId` null: the project has no chat yet. */
export interface VideoChatUpdate {
  chatId: string | null;
  seq: number;
  reset?: boolean;
  head?: VideoChatHead;
  /** The messages' order, when it changed (always with `reset`). */
  ids?: string[];
  patches?: MessagePatch[];
}

export interface SendRequest {
  requestId: string;
  /** Null: the project's first message, which creates its chat. */
  chatId: string | null;
  project: VideoChatProject;
  /** Built in Video's window from the composer's payload (outgoingMessage.ts): its files are read there. */
  outgoing: OutgoingMessage;
  model: string;
  effort: EffortLevel;
  /** What the start screen asked for, said to the agent with the first message. */
  start?: { format?: string; duration?: number };
}

export type SendFailure = "model" | "failed";

export interface SendReply {
  requestId: string;
  chatId?: string;
  error?: SendFailure;
}

export interface PermissionReply {
  id: string;
  decision: PermissionDecision;
}

export interface QuestionReply {
  id: string;
  answers: AskAnswer[] | null;
}

export interface OpenInNyxs {
  chatId: string;
  /** A view of Nyxs' side panel ("plan", "diff"), at a file for the changes. */
  view?: string;
  path?: string;
}

/** Fields of a message that stay in Nyxs' window: what the model got back, which the chat never draws. */
const KEPT_IN_MAIN = new Set<string>(["responseMessages"]);

/** What Nyxs' window last sent for the chat Video shows. */
export interface MirrorSent {
  chatId: string | null;
  seq: number;
  ids: string[];
  messages: Map<string, ChatMessage>;
  head: string;
}

function patchOf(prev: ChatMessage | undefined, next: ChatMessage): MessagePatch | null {
  if (prev === next) return null;
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  let append: string | undefined;
  const was = (prev ?? {}) as unknown as Record<string, unknown>;
  const now = next as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (KEPT_IN_MAIN.has(key) || was[key] === now[key]) continue;
    if (now[key] === undefined) {
      unset.push(key);
      continue;
    }
    const before = was[key];
    const after = now[key];
    if (key === "content" && typeof before === "string" && typeof after === "string" && before && after.startsWith(before)) {
      append = after.slice(before.length);
      continue;
    }
    set[key] = after;
  }
  const patch: MessagePatch = { id: next.id };
  if (Object.keys(set).length) patch.set = set as Partial<ChatMessage>;
  if (unset.length) patch.unset = unset;
  if (append) patch.append = append;
  return patch.set || patch.unset || patch.append ? patch : null;
}

/** What to send for the chat as it is now, after `sent`: null when nothing changed. Messages are
 *  compared by identity (the chats' state never changes one in place), so an unchanged chat costs
 *  a pass over its list. */
export function diffChat(
  sent: MirrorSent | null,
  chatId: string | null,
  messages: readonly ChatMessage[],
  head: VideoChatHead | null,
): { update: VideoChatUpdate; next: MirrorSent } | null {
  const reset = !sent || sent.chatId !== chatId;
  const seq = reset ? 1 : sent.seq + 1;
  const ids = messages.map((m) => m.id);
  const headJson = head ? JSON.stringify(head) : "";
  const patches: MessagePatch[] = [];
  for (const m of messages) {
    const patch = patchOf(reset ? undefined : sent.messages.get(m.id), m);
    if (patch) patches.push(patch);
  }
  const idsChanged = reset || ids.length !== sent.ids.length || ids.some((id, i) => id !== sent.ids[i]);
  const headChanged = reset || headJson !== sent.head;
  if (!reset && !idsChanged && !headChanged && !patches.length) return null;
  const update: VideoChatUpdate = { chatId, seq };
  if (reset) update.reset = true;
  if (headChanged && head) update.head = head;
  if (idsChanged) update.ids = ids;
  if (patches.length) update.patches = patches;
  return { update, next: { chatId, seq, ids, messages: new Map(messages.map((m) => [m.id, m])), head: headJson } };
}

/** The chat as Video's window holds it. */
export interface MirrorState {
  chatId: string | null;
  seq: number;
  head: VideoChatHead | null;
  messages: ChatMessage[];
}

export const EMPTY_MIRROR: MirrorState = { chatId: null, seq: 0, head: null, messages: [] };

/** `state` with `update` applied, or "resubscribe" when an update was missed. Messages no patch
 *  touched keep their object, so their rows don't render again. */
export function applyUpdate(state: MirrorState, update: VideoChatUpdate): MirrorState | "resubscribe" {
  if (!update.reset && (update.chatId !== state.chatId || update.seq !== state.seq + 1)) return "resubscribe";
  const byId = new Map(update.reset ? [] : state.messages.map((m) => [m.id, m]));
  for (const p of update.patches ?? []) {
    const base = byId.get(p.id) ?? ({ id: p.id, role: "assistant", content: "" } as ChatMessage);
    const next = { ...base, ...p.set } as ChatMessage & Record<string, unknown>;
    for (const key of p.unset ?? []) delete next[key];
    if (p.append) next.content = (next.content ?? "") + p.append;
    byId.set(p.id, next);
  }
  const order = update.ids ?? state.messages.map((m) => m.id);
  return {
    chatId: update.chatId,
    seq: update.seq,
    head: update.head ?? (update.reset ? null : state.head),
    messages: order.flatMap((id) => byId.get(id) ?? []),
  };
}

/** The note the agent gets with each message sent from Nyxs Video, so it knows what it edits. */
export function videoChatNote(project: VideoChatProject, start?: SendRequest["start"]): string {
  const asked = [
    start?.format ? `format ${start.format}` : "",
    start?.duration ? `about ${start.duration} seconds long` : "",
  ].filter(Boolean);
  return [
    `This chat edits the video project "${project.name}" (slug ${project.slug}, folder ${project.path}), open in Nyxs Video beside it: make the changes with the video tools on that project.`,
    asked.length ? `The user asked for a video ${asked.join(", ")}.` : "",
  ].filter(Boolean).join(" ");
}

/** The model's text with the note, as Nyxs adds its other notes. */
export function withVideoChatNote(modelText: string, note: string): string {
  return `${modelText}\n\n<system-reminder>\n${note}\n</system-reminder>`;
}
