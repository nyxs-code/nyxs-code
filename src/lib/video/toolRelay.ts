// The agent's video tools between the two windows. Agents run in Nyxs' main window, but the
// editor's document has one owner, Nyxs Video's window: the main window checks a call (plan mode,
// the permission gate) and relays it, and the video window runs it against the live editor
// (useToolHost.ts). Two windows running them would be two writers of the same timeline.json.

import { emitTo, listen } from "@tauri-apps/api/event";
import { invoke } from "@/lib/ipc";
import type { VideoCallContext } from "./videoControl";
import type { VideoToolDef, VideoToolResult } from "./tools/toolDef";
import { onVideoChatsChange, stopVideoChat, videoChatsState, workspaceOfVideoChat } from "./videoChats";

export const VIDEO_WINDOW = "video";
export const MAIN_WINDOW = "main";

/** Events between the windows; the Rust ones are in video_window.rs. */
export const RELAY_EVENTS = {
  /** Rust → video: run a call ({ id, request }). */
  call: "video-relay-call",
  /** Rust → video: stop the call with this id. */
  cancel: "video-relay-cancel",
  /** Rust → main: the video page listens again (opened or reloaded). */
  ready: "video-app-ready",
  /** Main → video: the chats' state (VideoChatsState). */
  chats: "video-relay:chats",
  /** Video → main: the user pressed Stop on this chat's work in the editor. */
  stop: "video-relay:stop",
  /** Video → main: a file is about to change ({ call, request, path }). */
  trackEdit: "video-relay:track-edit",
  /** Main → video: that file's backup is made (the request's id). */
  trackEditDone: "video-relay:track-edit-done",
} as const;

/** One call, as the video window gets it. */
export interface VideoRelayRequest {
  tool: string;
  args: Record<string, unknown>;
  chat?: string;
  workspace?: string | null;
  toolCallId?: string;
  /** The caller makes its file edits revertible: ask the main window before each. */
  tracksEdits: boolean;
}

export type VideoRelayReply = { ok: true; result: VideoToolResult } | { ok: false; error: string };

export interface TrackEditRequest {
  call: string;
  request: string;
  path: string;
}

let relaying = false;

/** Whether this window relays the video tools instead of running them (Nyxs' main window). */
export const videoToolsRelayed = (): boolean => relaying;

const trackers = new Map<string, (path: string) => Promise<void>>();

/** Makes this window (Nyxs' main one) relay every video tool call to Nyxs Video's window, and
 *  keeps that window told of the chats' turns, plan mode and Stop. Called once at start. */
export function installVideoToolRelay(): void {
  if (relaying) return;
  relaying = true;
  const sendChats = () => void emitTo(VIDEO_WINDOW, RELAY_EVENTS.chats, videoChatsState()).catch(() => undefined);
  onVideoChatsChange(sendChats);
  void listen(RELAY_EVENTS.ready, sendChats);
  void listen<string>(RELAY_EVENTS.stop, ({ payload }) => stopVideoChat(payload));
  void listen<TrackEditRequest>(RELAY_EVENTS.trackEdit, async ({ payload }) => {
    await trackers.get(payload.call)?.(payload.path).catch(() => undefined);
    void emitTo(VIDEO_WINDOW, RELAY_EVENTS.trackEditDone, payload.request).catch(() => undefined);
  });
}

/** Runs one call in Nyxs Video's window (opening it behind the user's when closed) and answers
 *  with its result. The turn's abort stops it there. */
export async function runVideoToolRemote(tool: string, args: Record<string, unknown>, ctx: VideoCallContext): Promise<VideoToolResult> {
  if (ctx.signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const id = crypto.randomUUID();
  const request: VideoRelayRequest = {
    tool,
    args,
    chat: ctx.chat,
    // The video window doesn't know the chats' folders: they are told with each call.
    workspace: ctx.workspace ?? (ctx.chat ? workspaceOfVideoChat(ctx.chat) : undefined) ?? null,
    toolCallId: ctx.toolCallId,
    tracksEdits: !!ctx.trackEdit,
  };
  if (ctx.trackEdit) trackers.set(id, ctx.trackEdit);
  const cancel = () => void invoke("video_relay_cancel", { id }).catch(() => undefined);
  ctx.signal?.addEventListener("abort", cancel, { once: true });
  try {
    const reply = await invoke<VideoRelayReply>("video_relay_call", { id, request });
    if (!reply.ok) throw new Error(reply.error);
    return reply.result;
  } finally {
    trackers.delete(id);
    ctx.signal?.removeEventListener("abort", cancel);
  }
}

/** Runs a video tool where its editor is: relayed from the main window, else right here (the
 *  video window, and tests). */
export function runVideoTool(def: Pick<VideoToolDef, "name" | "run">, args: Record<string, unknown>, ctx: VideoCallContext): Promise<VideoToolResult> {
  return relaying ? runVideoToolRemote(def.name, args, ctx) : def.run(args, ctx);
}

/** Test hook. */
export function resetVideoToolRelayForTests(): void {
  relaying = false;
  trackers.clear();
}
