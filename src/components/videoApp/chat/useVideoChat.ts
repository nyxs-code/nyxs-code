import { useEffect, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { PermissionDecision } from "@/components/PermissionCard";
import type { SendPayload } from "@/components/ui/claude-style-chat-input";
import type { AskAnswer } from "@/lib/agentTools";
import type { EffortLevel } from "@/lib/effort";
import { outgoingMessage } from "@/lib/outgoingMessage";
import {
  applyUpdate,
  EMPTY_MIRROR,
  MAIN_WINDOW,
  VIDEO_CHAT_EVENT,
  type MirrorState,
  type SendFailure,
  type SendReply,
  type SendRequest,
  type VideoChatProject,
  type VideoChatUpdate,
} from "@/lib/videoChatMirror";

/** How long a message waits for Nyxs' window to take it. */
const SEND_TIMEOUT_MS = 20_000;

const emit = (event: string, payload: unknown) => void emitTo(MAIN_WINDOW, event, payload).catch(() => undefined);

/** A message Nyxs' window didn't take, and why. */
export class VideoChatSendError extends Error {
  readonly reason: SendFailure;
  constructor(reason: SendFailure) {
    super(reason);
    this.reason = reason;
  }
}

/**
 * The project's chat as Nyxs' window runs it (useVideoChatMirror there): its messages and cards,
 * kept up to date, and what the user does to it from here.
 */
export function useVideoChat(project: VideoChatProject, chatId?: string) {
  const [state, setState] = useState<MirrorState>(EMPTY_MIRROR);
  const stateRef = useRef(state);
  const projectRef = useRef(project);
  useEffect(() => { projectRef.current = project; });
  const waiting = useRef(new Map<string, (reply: SendReply) => void>());
  /** The first message's way to Nyxs: one sent before its chat exists waits for it. */
  const creating = useRef<Promise<string | null> | null>(null);
  const { workspace, slug } = project;

  useEffect(() => {
    // The pane is mounted again for another project (VideoApp keys it by project): it starts empty.
    // Outside Tauri (a page in a browser) listening fails, and the pane stays empty.
    const subscribe = () => emit(VIDEO_CHAT_EVENT.subscribe, { project: { workspace, slug }, ...(chatId && { chatId }) });
    const offs = [
      listen<VideoChatUpdate>(VIDEO_CHAT_EVENT.update, ({ payload }) => {
        const next = applyUpdate(stateRef.current, payload);
        if (next === "resubscribe") return subscribe();
        stateRef.current = next;
        setState(next);
      }),
      listen(VIDEO_CHAT_EVENT.mainReady, subscribe),
      listen<SendReply>(VIDEO_CHAT_EVENT.sent, ({ payload }) => {
        waiting.current.get(payload.requestId)?.(payload);
        waiting.current.delete(payload.requestId);
      }),
    ];
    void Promise.all(offs).then(subscribe, () => undefined);
    return () => { for (const off of offs) void off.then((fn) => fn(), () => undefined); };
  }, [workspace, slug, chatId]);

  const request = (req: SendRequest) =>
    new Promise<SendReply>((resolve) => {
      const timer = setTimeout(() => {
        waiting.current.delete(req.requestId);
        resolve({ requestId: req.requestId, error: "failed" });
      }, SEND_TIMEOUT_MS);
      waiting.current.set(req.requestId, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      emit(VIDEO_CHAT_EVENT.send, req);
    });

  /** Sends what the composer sends; throws `VideoChatSendError` when Nyxs doesn't take it, so the
   *  composer gets it back. Its files are read here, where they were picked. */
  const send = async (payload: SendPayload, effort: EffortLevel, start?: SendRequest["start"]) => {
    const outgoing = await outgoingMessage(payload);
    if (!outgoing) return;
    const chatId = stateRef.current.chatId ?? (creating.current ? await creating.current : null);
    const req: SendRequest = { requestId: crypto.randomUUID(), chatId, project: projectRef.current, outgoing, model: payload.model, effort, start };
    if (chatId) {
      const reply = await request(req);
      if (reply.error) throw new VideoChatSendError(reply.error);
      return;
    }
    const made = request(req).then((reply) => {
      if (reply.error) throw new VideoChatSendError(reply.error);
      return reply.chatId ?? null;
    });
    creating.current = made.catch(() => null);
    await made.finally(() => { creating.current = null; });
  };

  const shown = state.chatId;
  return {
    state,
    send,
    stop: () => { if (shown) emit(VIDEO_CHAT_EVENT.stop, { chatId: shown }); },
    decide: (id: string, decision: PermissionDecision) => emit(VIDEO_CHAT_EVENT.permission, { id, decision }),
    answer: (id: string, answers: AskAnswer[] | null) => emit(VIDEO_CHAT_EVENT.question, { id, answers }),
    /** A card that opens a view of Nyxs (the plan, the changes): Nyxs comes to the front on this chat. */
    openInNyxs: (view?: string, path?: string) => { if (shown) emit(VIDEO_CHAT_EVENT.openInNyxs, { chatId: shown, view, path }); },
  };
}
