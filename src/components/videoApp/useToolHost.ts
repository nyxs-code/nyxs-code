import { useEffect } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { invoke } from "@/lib/ipc";
import { MAIN_WINDOW, RELAY_EVENTS, type TrackEditRequest, type VideoRelayReply, type VideoRelayRequest } from "@/lib/video/toolRelay";
import { applyVideoChatsState, setVideoAgentStopper, setVideoChatContext, type VideoChatsState } from "@/lib/video/videoChats";
import { loadVideoTools } from "@/lib/videoToolCatalog";

/** A file backup the main window didn't confirm by then is given up on: the edit goes ahead. */
const TRACK_EDIT_WAIT_MS = 10_000;

/** The chat this window shows, for the tools (an agent's work shows only in its own chat). */
let shownChat: string | undefined;
/** Each chat's folder, as its calls bring it: the main window knows them, this one doesn't. */
const folders = new Map<string, string>();
const editWaits = new Map<string, () => void>();

/** Asks the main window to make `path` revertible before the call changes it. */
function trackEditThere(call: string, path: string): Promise<void> {
  const request = crypto.randomUUID();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      editWaits.delete(request);
      resolve();
    };
    const timer = setTimeout(done, TRACK_EDIT_WAIT_MS);
    editWaits.set(request, done);
    const ask: TrackEditRequest = { call, request, path };
    void emitTo(MAIN_WINDOW, RELAY_EVENTS.trackEdit, ask).catch(done);
  });
}

async function runCall(id: string, request: VideoRelayRequest, signal: AbortSignal): Promise<VideoRelayReply> {
  try {
    if (request.chat && request.workspace) folders.set(request.chat, request.workspace);
    const def = (await loadVideoTools()).VIDEO_TOOLS.find((d) => d.name === request.tool);
    if (!def) throw new Error(`Unknown video tool: ${request.tool}`);
    const result = await def.run(request.args, {
      chat: request.chat,
      workspace: request.workspace,
      signal,
      toolCallId: request.toolCallId,
      trackEdit: request.tracksEdits ? (path) => trackEditThere(id, path) : undefined,
    });
    return { ok: true, result };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Makes Nyxs Video's window the one that runs the agent's video tools, against its live editor:
 *  the main window checks each call and relays it here (src/lib/video/toolRelay.ts). `chat` is the
 *  chat this window shows, undefined on the start screen. Mount it once, in VideoApp. */
export function useToolHost(chat: string | undefined): void {
  useEffect(() => {
    shownChat = chat;
  }, [chat]);

  useEffect(() => {
    setVideoChatContext({ active: () => shownChat, workspaceOf: (c) => folders.get(c) });
    // The editor's Stop ends the turn where it runs, in the main window.
    setVideoAgentStopper((c) => void emitTo(MAIN_WINDOW, RELAY_EVENTS.stop, c).catch(() => undefined));
    const running = new Map<string, AbortController>();
    let alive = true;
    const listening = Promise.all([
      listen<{ id: string; request: VideoRelayRequest }>(RELAY_EVENTS.call, ({ payload }) => {
        const controller = new AbortController();
        running.set(payload.id, controller);
        void runCall(payload.id, payload.request, controller.signal).then((reply) => {
          running.delete(payload.id);
          return invoke("video_relay_reply", { id: payload.id, response: reply }).catch(() => undefined);
        });
      }),
      listen<string>(RELAY_EVENTS.cancel, ({ payload }) => running.get(payload)?.abort()),
      listen<VideoChatsState>(RELAY_EVENTS.chats, ({ payload }) => applyVideoChatsState(payload)),
      listen<string>(RELAY_EVENTS.trackEditDone, ({ payload }) => editWaits.get(payload)?.()),
    ]);
    // Only once every listener is on: a call sent before would be lost.
    void listening.then(() => alive && invoke("video_app_ready").catch(() => undefined));
    return () => {
      alive = false;
      for (const c of running.values()) c.abort();
      void listening.then((offs) => offs.forEach((off) => off()));
    };
  }, []);
}
