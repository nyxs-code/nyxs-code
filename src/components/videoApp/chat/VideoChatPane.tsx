import { useEffect, useMemo, useRef, useState } from "react";
import { Message } from "@/components/Message";
import { ScrollToBottom } from "@/components/ScrollToBottom";
import { TurnPrompts } from "@/components/TurnPrompts";
import { ClaudeChatInput, type SendPayload } from "@/components/ui/claude-style-chat-input";
import type { AttachedFile, PastedSnippet } from "@/components/ui/chat-input/types";
import { ReplyFooter } from "@/components/message/replyFooter";
import { lastParts } from "@/lib/chatMessages";
import type { EffortLevel } from "@/lib/effort";
import { useTranslations } from "@/lib/i18n";
import { useJsonStable } from "@/lib/stableProps";
import type { PendingApproval, PendingQuestion } from "@/lib/usePermissionPrompts";
import { useChatScroll } from "@/lib/useChatScroll";
import { VIDEO_ASK_EVENT, type VideoAsk } from "@/lib/video/editorSelection";
import { getBackdrops, getMarks, giveBackMarks, marksPlace, removeMarks } from "@/lib/video/marksStore";
import { openVideoManageModels, openVideoProviders } from "./modelDialogs";
import { PendingDrawing } from "./PendingDrawing";
import { replyChanges } from "./replyFoot";
import { ReplyChat } from "./replyChat";
import { useChatModel } from "./useChatModel";
import { useHasDrawing } from "./useHasDrawing";
import { useVideoChat, VideoChatSendError } from "./useVideoChat";
import { videoChatFillRef } from "./videoChatInput";
import { withDrawing } from "@/lib/video/marksSend";

/** What the start's composer asked for, sent once as the new project's first message. */
export interface VideoFirstMessage {
  text: string;
  model: string;
  effort: EffortLevel;
  files: AttachedFile[];
  pastedContent: PastedSnippet[];
  format?: string;
  duration?: number;
}

export interface VideoChatPaneProps {
  /** The folder the video projects are in: the chat's session is saved there. */
  workspace: string;
  project: { slug: string; name: string; path: string };
  /** The session to show (the one whose agent opened the project); without it, the project's own. */
  chatId?: string;
  firstMessage?: VideoFirstMessage | null;
  onFirstMessageSent?: () => void;
  /** The session the pane shows (null until it exists), and again when its title changes. */
  onSession?: (session: { id: string; title: string } | null) => void;
}

const noop = () => {};

/**
 * The open project's chat, at the left of the editor: Nyxs' own conversation (its messages, cards
 * and composer) for the session that edits this project. The session runs in Nyxs' window; this
 * shows it and sends to it (useVideoChat). Transparent: the window paints the theme behind it.
 */
export function VideoChatPane({ workspace, project, chatId: asked, firstMessage, onFirstMessageSent, onSession }: VideoChatPaneProps) {
  const t = useTranslations().videoApp;
  const tApp = useTranslations().app;
  const ref = useMemo(() => ({ workspace, slug: project.slug, name: project.name, path: project.path }), [workspace, project.slug, project.name, project.path]);
  const chat = useVideoChat(ref, asked);
  const { chatId, head, messages } = chat.state;
  const model = useChatModel(head?.model, head?.effort);
  const [error, setError] = useState<string | null>(null);
  const working = !!head?.working;

  // New functions on every render of the window: read through a ref, never as an effect's dependency.
  const latest = useRef({ chat, model, onFirstMessageSent, onSession });
  useEffect(() => { latest.current = { chat, model, onFirstMessageSent, onSession }; });

  const send = async (payload: SendPayload, start?: { format?: string; duration?: number }, effort?: EffortLevel) => {
    setError(null);
    // What is drawn over the video goes with the message: it comes off the video as soon as its picture is taken,
    // and is drawn again if the message doesn't go.
    const marks = getMarks();
    const place = marksPlace();
    const backdrops = getBackdrops();
    let gone = false;
    try {
      const video = marks.length ? await withDrawing(payload.video) : payload.video;
      if (video?.drawing) {
        removeMarks(marks.map((m) => m.id));
        gone = true;
      }
      await latest.current.chat.send({ ...payload, video }, effort ?? latest.current.model.effort, start);
    } catch (e) {
      if (gone && place) giveBackMarks(place, marks, backdrops);
      setError(e instanceof VideoChatSendError && e.reason === "model" ? t.chatModelUnusable : t.chatSendFailed);
      throw e;
    }
  };
  const sendRef = useRef(send);
  useEffect(() => { sendRef.current = send; });

  const title = head?.title ?? "";
  useEffect(() => {
    latest.current.onSession?.(chatId ? { id: chatId, title } : null);
  }, [chatId, title]);

  // The start's request goes once, as the session's first message.
  const firstSent = useRef(false);
  useEffect(() => {
    if (!firstMessage || firstSent.current) return;
    firstSent.current = true;
    const { text, model: m, effort, files, pastedContent, format, duration } = firstMessage;
    void sendRef.current({ message: text, files, pastedContent, model: m, isThinkingEnabled: false }, { format, duration }, effort)
      .catch(noop)
      .finally(() => latest.current.onFirstMessageSent?.());
  }, [firstMessage]);

  // The editor's "Ask Nyxs…": the user's words, with what was selected there.
  useEffect(() => {
    const onAsk = (e: Event) => {
      const { text, selection } = (e as CustomEvent<VideoAsk>).detail;
      const payload = { message: text, files: [], pastedContent: [], model: latest.current.model.selectedModel, isThinkingEnabled: false, video: selection };
      void sendRef.current(payload).catch(noop);
    };
    window.addEventListener(VIDEO_ASK_EVENT, onAsk);
    return () => window.removeEventListener(VIDEO_ASK_EVENT, onAsk);
  }, []);

  const scrollKey = chatId ?? `video:${workspace}:${project.slug}`;
  const { scrollRef, handleChatScroll, followOutput } = useChatScroll(scrollKey, messages);

  // The real cards take the app's pending requests; their answer goes to Nyxs by id.
  const pending: PendingApproval[] = useMemo(
    () => (head?.pending ?? []).map((p) => ({ ...p, chatId: chatId ?? "", resolve: noop })),
    [head?.pending, chatId],
  );
  const question: PendingQuestion | null = head?.question ? { ...head.question, chatId: chatId ?? "", resolve: noop } : null;
  const sentHistory = useJsonStable(messages.filter((m) => m.role === "user" && !m.notice && !m.fromSession && m.content.trim()).map((m) => m.content));
  const lastId = messages.at(-1)?.id;
  const hasDrawing = useHasDrawing();
  // Which parts of a reply go before its last one: almost always none, so the replies aren't drawn again.
  const last = new Set(lastParts(messages).values());
  const earlier = useJsonStable(messages.filter((m) => m.role === "assistant" && !m.notice && !last.has(m.id)).map((m) => m.id));
  const replyChat = useMemo(() => ({ chatId, earlier }), [chatId, earlier]);

  return (
    <ReplyFooter value={replyChanges}>
    <ReplyChat value={replyChat}>
    <section aria-label={title || project.name} data-file-drop-zone className="relative flex h-full min-h-0 min-w-0 flex-col">
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scrollRef} onScroll={handleChatScroll} className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pt-3">
          {/* One element always: useChatScroll watches the first child's size to follow the reply. */}
          <div className="flex min-h-full flex-col">
            {messages.length === 0 ? (
              <div className="flex flex-1 items-center justify-center px-6 text-center">
                <p className="text-[13px] text-text-400">{t.chatEmpty}</p>
              </div>
            ) : (
              messages.map((m) => (
                <Message
                  key={m.id}
                  message={m}
                  chatId={chatId ?? undefined}
                  canFork={false}
                  awaitingPermission={m.id === lastId && pending.length > 0}
                  awaitingAnswer={m.id === lastId && !!question}
                  // Nyxs' side panel isn't in this window: its views open in Nyxs, on this chat.
                  onOpenView={(view) => chat.openInNyxs(view)}
                  onReviewChanges={(path) => chat.openInNyxs("diff", path)}
                />
              ))
            )}
          </div>
        </div>
        <ScrollToBottom containerRef={scrollRef} onJump={followOutput} label={tApp.scrollToBottom} working={working} />
      </div>
      <TurnPrompts
        widthClass="max-w-none"
        planReady={false}
        onApplyPlan={noop}
        pending={pending}
        onRespondPermission={(decision) => pending[0] && chat.decide(pending[0].id, decision)}
        question={question}
        onAnswerQuestion={(answers) => question && chat.answer(question.id, answers)}
      />
      <div className="shrink-0 px-4 py-2">
        {error && (
          <p role="status" className="px-1 pb-1.5 text-[12px] text-danger">
            {error}
          </p>
        )}
        <ClaudeChatInput
          widthClass="max-w-none"
          models={model.models}
          selectedModel={model.selectedModel}
          onModelChange={model.onModelChange}
          effort={model.effort}
          onEffortChange={model.onEffortChange}
          effortLevels={model.effortLevels}
          onOpenSettings={openVideoProviders}
          onManageModels={openVideoManageModels}
          onSendMessage={(payload) => send(payload)}
          // Written while it works: Nyxs runs it once the turn ends.
          onQueue={(payload) => void send(payload).catch(noop)}
          isStreaming={working}
          onStop={chat.stop}
          placeholder={t.chatPlaceholder}
          lockWorkspace
          workspace={workspace}
          draftKey={`video:${workspace}:${project.slug}`}
          fillRef={videoChatFillRef}
          history={sentHistory}
          videoChat
          extra={hasDrawing && <PendingDrawing />}
        />
      </div>
    </section>
    </ReplyChat>
    </ReplyFooter>
  );
}
