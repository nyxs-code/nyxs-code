import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { CompactingDivider, CompactionDivider } from "@/components/CompactionDivider";
import { LiveMessage } from "@/components/LiveMessage";
import { MessageErrorBoundary } from "@/components/MessageErrorBoundary";
import { MessageQueue } from "@/components/MessageQueue";
import { ScrollToBottom } from "@/components/ScrollToBottom";
import { TurnPrompts } from "@/components/TurnPrompts";
import { ClaudeChatInput, type SendPayload } from "@/components/ui/claude-style-chat-input";
import type { AttachedFile, PastedSnippet } from "@/components/ui/chat-input/types";
import { CommandRunContext } from "@/components/message/commandRun";
import { RemoteClaudeSetup } from "@/components/message/RemoteClaudeSetup";
import { ReplyFooter } from "@/components/message/replyFooter";
import { transcriptZoom, useAppearance } from "@/lib/appearance";
import { lastParts } from "@/lib/chatMessages";
import type { EffortLevel } from "@/lib/effort";
import { useTranslations } from "@/lib/i18n";
import { useJsonStable, useStableHandlers } from "@/lib/stableProps";
import { useChatScroll } from "@/lib/useChatScroll";
import { usePromptSuggestion } from "@/lib/usePromptSuggestion";
import { useSettings } from "@/lib/useSettings";
import { VIDEO_ASK_EVENT, type VideoAsk } from "@/lib/video/editorSelection";
import { useWindowSettings } from "@/lib/windowSettings";
import { getBackdrops, getMarks, giveBackMarks, marksPlace, removeMarks } from "@/lib/video/marksStore";
import { withDrawing } from "@/lib/video/marksSend";
import { openVideoManageModels, openVideoProviders } from "./modelDialogs";
import { PendingDrawing } from "./PendingDrawing";
import { PlanDialog } from "./PlanDialog";
import { replyChanges } from "./replyFoot";
import { ReplyChat } from "./replyChat";
import { useChatModel } from "./useChatModel";
import { useHasDrawing } from "./useHasDrawing";
import { VideoChatSendError } from "./useVideoEngine";
import { videoChatFillRef } from "./videoChatInput";
import { videoChatMode, type VideoStart } from "./videoChatProject";
import { useVideoChats } from "./videoChatsContext";

/** What the start's composer asked for, sent once as the new project's first message. */
export interface VideoFirstMessage extends VideoStart {
  text: string;
  model: string;
  effort: EffortLevel;
  files: AttachedFile[];
  pastedContent: PastedSnippet[];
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
const NO_MESSAGES: never[] = [];

/** Whether a reply left a plan (WritePlan, or an agent's own plan mode) for the user to approve. */
const leavesPlan = (m: { role: string; content: string } | undefined) => m?.role === "assistant" && m.content.includes("⟦PLAN⟧");

/**
 * The open project's chat, at the left of the editor: Nyxs' own conversation (its messages, cards
 * and composer) for the session that edits this project, run by this window (useVideoEngine).
 * Transparent: the window paints the theme behind it.
 */
export function VideoChatPane({ workspace, project, chatId: asked, firstMessage, onFirstMessageSent, onSession }: VideoChatPaneProps) {
  "use no memo"; // Its handlers read refs once they run, and the rows memoize themselves (Message).
  const t = useTranslations().videoApp;
  const tApp = useTranslations().app;
  const engine = useVideoChats();
  const { actions } = engine;
  const ref = useMemo(() => ({ workspace, slug: project.slug, name: project.name, path: project.path }), [workspace, project.slug, project.name, project.path]);
  // The agent that opened this project from another goes on here at once: its next tools ask which chat is on screen.
  const [chatId, setChatId] = useState<string | null>(() => (asked && engine.chats.some((c) => c.id === asked) ? asked : null));
  const [error, setError] = useState<string | null>(null);
  const [planOpen, setPlanOpen] = useState(false);

  const chat = chatId ? engine.chats.find((c) => c.id === chatId) : undefined;
  const messages = chat?.messages ?? NO_MESSAGES;
  const working = !!chatId && engine.busyIds.has(chatId);
  const pending = engine.pending.filter((p) => p.chatId === chatId);
  const question = engine.pendingQuestion && engine.pendingQuestion.chatId === chatId ? engine.pendingQuestion : null;
  const side = chatId ? engine.turnSide[chatId] : undefined;
  const summarising = !!chatId && engine.compactingIds.has(chatId);
  const compacting = summarising ? "summary" : side?.compacting ? "native" : undefined;
  const compactingSince = summarising ? engine.compactingSince.get(chatId) : side?.compacting;
  const model = useChatModel(chat?.model, chat?.effort);
  const [providers] = useWindowSettings();
  const suggestion = usePromptSuggestion({
    activeId: chatId,
    streaming: working,
    enabled: (useSettings().settings as { promptSuggestions?: boolean }).promptSuggestions ?? true,
    chats: engine.chats,
    settings: providers,
    model: model.selectedModel,
  });
  const zoom = transcriptZoom(useAppearance().transcriptTextSize);

  /** The chat to send to, once it's known: one written meanwhile waits for it, and so does a second
   *  message for the chat the first one makes. */
  const opening = useRef<Promise<string | null>>(Promise.resolve(null));
  const mounted = useRef(false);
  useEffect(() => {
    // Mounted again for another project (VideoApp keys it by project).
    let gone = false;
    mounted.current = true;
    actions.show(asked ?? null, ref);
    const found = actions.openFor(ref, asked).then((id) => {
      if (!gone && id) {
        actions.show(id, ref);
        setChatId(id);
      }
      return id;
    });
    opening.current = found;
    return () => {
      gone = true;
      mounted.current = false;
      actions.show(null);
    };
  }, [actions, ref, asked]);

  const latest = useRef({ model, onFirstMessageSent, onSession });
  useEffect(() => { latest.current = { model, onFirstMessageSent, onSession }; });

  const { send, retryFromCut, openView, stop, steer, applyPlan } = useStableHandlers({
    send: async (payload: SendPayload, start?: VideoStart, effort?: EffortLevel) => {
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
        const before = opening.current;
        const sent = before.then((id) => actions.send({ chatId: id, project: ref, payload: { ...payload, video }, effort: effort ?? latest.current.model.effort, start }));
        opening.current = Promise.all([before, sent.catch(() => null)]).then(([id, made]) => made ?? id);
        const id = await sent;
        if (id && id !== chatId && mounted.current) {
          actions.show(id, ref);
          setChatId(id);
        }
      } catch (e) {
        if (gone && place) giveBackMarks(place, marks, backdrops);
        if (!(e instanceof VideoChatSendError)) console.error("[video chat] a message couldn't be sent", e);
        setError(e instanceof VideoChatSendError ? t.chatModelUnusable : t.chatSendFailed);
        throw e;
      }
    },
    retryFromCut: (id: string) => actions.continueCut(id),
    openView: (view: string) => { if (view === "plan") setPlanOpen(true); },
    stop: () => { if (chatId) actions.stop(chatId); },
    steer: (payload: SendPayload) => { if (chatId) actions.steer(chatId, payload); },
    applyPlan: () => {
      setPlanOpen(false);
      if (chatId) actions.applyPlan(chatId);
    },
  });

  const title = chat?.title ?? "";
  useEffect(() => {
    latest.current.onSession?.(chatId ? { id: chatId, title } : null);
  }, [chatId, title]);

  // The start's request goes once, as the session's first message.
  const firstSent = useRef(false);
  useEffect(() => {
    if (!firstMessage || firstSent.current) return;
    firstSent.current = true;
    const { text, model: m, effort, files, pastedContent, format, duration } = firstMessage;
    void send({ message: text, files, pastedContent, model: m, isThinkingEnabled: false }, { format, duration }, effort)
      .catch(noop)
      .finally(() => latest.current.onFirstMessageSent?.());
  }, [firstMessage, send]);

  // The editor's "Ask Nyxs…": the user's words, with what was selected there.
  useEffect(() => {
    const onAsk = (e: Event) => {
      const { text, selection } = (e as CustomEvent<VideoAsk>).detail;
      const payload = { message: text, files: [], pastedContent: [], model: latest.current.model.selectedModel, isThinkingEnabled: false, video: selection };
      void send(payload).catch(noop);
    };
    window.addEventListener(VIDEO_ASK_EVENT, onAsk);
    return () => window.removeEventListener(VIDEO_ASK_EVENT, onAsk);
  }, [send]);

  const scrollKey = chatId ?? `video:${workspace}:${project.slug}`;
  const { scrollRef, handleChatScroll, followOutput } = useChatScroll(scrollKey, messages);

  const sentHistory = useJsonStable(messages.filter((m) => m.role === "user" && !m.notice && !m.fromSession && m.content.trim()).map((m) => m.content));
  const last = messages.at(-1);
  const hasDrawing = useHasDrawing();
  // Which parts of a reply go before its last one: almost always none, so the replies aren't drawn again.
  const ends = new Set(lastParts(messages).values());
  const earlier = useJsonStable(messages.filter((m) => m.role === "assistant" && !m.notice && !ends.has(m.id)).map((m) => m.id));
  const replyChat = useMemo(() => ({ chatId, earlier }), [chatId, earlier]);
  const runEnv = useMemo(() => ({ workspace, chatId: chatId ?? undefined }), [workspace, chatId]);
  // A plan waits for the user while nothing was said after it.
  const planWaits = !working && !!chat?.plan && leavesPlan(last);
  const { queue } = engine;

  return (
    <ReplyFooter value={replyChanges}>
    <ReplyChat value={replyChat}>
    <CommandRunContext value={runEnv}>
    <section aria-label={title || project.name} data-file-drop-zone className="relative flex h-full min-h-0 min-w-0 flex-col">
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scrollRef} onScroll={handleChatScroll} className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pt-3" style={{ zoom }}>
          {/* One element always: useChatScroll watches the first child's size to follow the reply. */}
          <div className="flex min-h-full flex-col">
            {messages.length === 0 ? (
              <div className="flex flex-1 items-center justify-center px-6 text-center">
                <p className="text-[13px] text-text-400">{t.chatEmpty}</p>
              </div>
            ) : (
              messages.map((m, i) => (
                <Fragment key={m.id}>
                  <MessageErrorBoundary text={m.content}>
                    <LiveMessage
                      message={m}
                      chatId={chatId ?? undefined}
                      canFork={false}
                      leadNotices={m.role === "assistant" && messages[i - 1]?.notice?.kind === "background" ? messages[i - 1]?.notice?.items : undefined}
                      absorbed={m.notice?.kind === "background" && messages[i + 1]?.role === "assistant"}
                      awaitingPermission={!!m.streaming && pending.length > 0}
                      awaitingAnswer={!!m.streaming && !!question}
                      compacting={m.streaming ? compacting : undefined}
                      retrying={m.streaming ? side?.retrying : undefined}
                      canContinue={!working && !!m.cutOff && m === last}
                      onContinue={retryFromCut}
                      onOpenView={openView}
                    />
                  </MessageErrorBoundary>
                  {chat?.compactions?.filter((mark) => mark.afterId === m.id).map((mark, j) => <CompactionDivider key={j} mark={mark} />)}
                </Fragment>
              ))
            )}
            {side?.remoteSetup && <RemoteClaudeSetup host={side.remoteSetup} onCancel={stop} />}
            {compacting && <CompactingDivider since={compactingSince} />}
            {chatId && (
              <MessageQueue
                items={queue.items}
                delivering={queue.delivering}
                paused={queue.paused}
                onEdit={queue.edit}
                onRemove={queue.remove}
                onMove={queue.move}
                onSendNow={queue.sendNow}
                onResume={queue.resume}
              />
            )}
          </div>
        </div>
        <ScrollToBottom containerRef={scrollRef} onJump={followOutput} label={tApp.scrollToBottom} working={working} />
      </div>
      <TurnPrompts
        widthClass="max-w-none"
        planReady={planWaits && videoChatMode(chat) === "plan"}
        onApplyPlan={applyPlan}
        pending={pending}
        onRespondPermission={engine.respondPermission}
        question={question}
        onAnswerQuestion={engine.respondQuestion}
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
          // Written while it works: the agent reads it between two steps, or once the turn ends.
          onQueue={(payload) => void send(payload).catch(noop)}
          onSteer={steer}
          isStreaming={working}
          onStop={stop}
          placeholder={t.chatPlaceholder}
          suggestion={suggestion}
          lockWorkspace
          workspace={workspace}
          draftKey={`video:${workspace}:${project.slug}`}
          fillRef={videoChatFillRef}
          history={sentHistory}
          videoChat
          extra={hasDrawing && <PendingDrawing />}
        />
      </div>
      {planOpen && <PlanDialog plan={chat?.plan ?? ""} onApply={planWaits ? applyPlan : undefined} onClose={() => setPlanOpen(false)} />}
    </section>
    </CommandRunContext>
    </ReplyChat>
    </ReplyFooter>
  );
}
