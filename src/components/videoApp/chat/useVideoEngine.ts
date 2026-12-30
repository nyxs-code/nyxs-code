import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatMessage } from "@/components/Message";
import type { SendPayload } from "@/components/ui/claude-style-chat-input";
import { preloadAgent } from "@/lib/agentLoader";
import { runAssistantTurn, type AssistantTurn, type TurnEnv } from "@/lib/assistantTurn";
import { releasePreviews } from "@/lib/attachmentPreviews";
import { useAttentionBadge } from "@/lib/attentionBadge";
import { watchBackgroundShells } from "@/lib/app/backgroundShells";
import { useClaudeCodeWakes } from "@/lib/app/useClaudeCodeWakes";
import { useQueuedMessages } from "@/lib/app/useQueuedMessages";
import type { BackgroundWaker, FinishedShell } from "@/lib/backgroundWake";
import { chatHistory } from "@/lib/chatHistory";
import { textPayload } from "@/lib/chatMessages";
import type { Chat } from "@/lib/chatStore";
import { continueCutTurn, markCutBySleep, resumeInterruptedTurns, wakeChatForShells, wakeClaudeCodeChat, type WakeEnv } from "@/lib/chatWake";
import type { CommandDef } from "@/lib/commands";
import { stopDetachedAgents } from "@/lib/detachedAgents";
import { loadEffort, type EffortLevel } from "@/lib/effort";
import { getActiveModels, getModel } from "@/lib/models";
import { setNotifyContext } from "@/lib/notify";
import { outgoingMessage, type OutgoingMessage } from "@/lib/outgoingMessage";
import { applyPlanPrompt } from "@/lib/prompts/appActions";
import { aloneBridge, setSessionBridge } from "@/lib/sessionBridge";
import { useSessionHost, type SessionHost } from "@/lib/sessionHost";
import { listSessions, newSessionId, savedSessionFolder } from "@/lib/sessionStorage";
import { loadRecentWorkspaces } from "@/lib/workspace";
import { hasKey, loadSelectedModel } from "@/lib/settings";
import { useStableHandlers, useStableSet } from "@/lib/stableProps";
import { setShownChats } from "@/lib/streamBuffer";
import { clampTitle, generateChatTitle } from "@/lib/titles";
import { useChatStore } from "@/lib/useChatStore";
import { useKeepAwakeWhileWorking } from "@/lib/useKeepAwakeWhileWorking";
import { usePermissionPrompts } from "@/lib/usePermissionPrompts";
import { useSessionAutosave } from "@/lib/useSessionAutosave";
import { useStreamingChats } from "@/lib/useStreamingChats";
import { setVideoAgentStopper, setVideoChatContext, setVideoModelSource, stopVideoChat } from "@/lib/video/videoChats";
import { useWindowSettings } from "@/lib/windowSettings";
import { openVideoProviders } from "./modelDialogs";
import { sameProject, videoChatMode, withProjectNote, type VideoChatProject, type VideoStart } from "./videoChatProject";

/** A message the chat couldn't send, and why. */
export class VideoChatSendError extends Error {
  readonly reason: "model";
  constructor(reason: "model") {
    super(reason);
    this.reason = reason;
  }
}

export interface VideoSendRequest {
  /** Null: the project's first message, which makes its chat. */
  chatId: string | null;
  project: VideoChatProject;
  payload: SendPayload;
  effort: EffortLevel;
  start?: VideoStart;
}

const nothing = () => {};
/** Nyxs Video has no `/` commands. */
const NO_COMMANDS: { current: CommandDef[] } = { current: [] };

/**
 * Nyxs Video's chats: their turns, permissions, queue, background work and saving, made of the same
 * pieces as Nyxs Code's (App.tsx), with none of what belongs to a coding session. Mounted once for
 * the window (VideoChats), not with a project's column: an agent goes on when its project is closed.
 */
export function useVideoEngine() {
  "use no memo"; // As App: async code reads the state of the moment through handlers made on each render.
  const [settings] = useWindowSettings();
  const {
    chats, setChats, activeId, setActiveId, liveChatsRef, patchMessage, chatsReady, hydratedRef, ensureHydrated, openSession, restorableMsgIds, fhUpdater, withFileHistory,
  } = useChatStore();
  const { streamingIds, streamingIdsRef, startStreaming, stopStreaming, turnSide, patchTurnSide, compactingIds, compactingSince, busyIds, setCompacting, abortCompact } = useStreamingChats();
  useKeepAwakeWhileWorking(busyIds.size > 0);

  /** The chat in the column, null at the start screen and before a project's first message. */
  const [shownId, setShownId] = useState<string | null>(null);
  // Also at once, not at the next render: the agent's tools ask which chat is on screen.
  const shownRef = useRef<string | null>(null);
  // The store opens the chat that was open last; here it is the one of the project on screen.
  useEffect(() => {
    if (chatsReady) setActiveId(shownId);
  }, [chatsReady, shownId, setActiveId]);
  useEffect(() => setShownChats(shownId ? [shownId] : []), [shownId]);
  /** Resolves once the saved chats are in memory: a project may open before. */
  const [loaded] = useState(() => {
    let resolve = nothing;
    const promise = new Promise<void>((r) => { resolve = r; });
    return { promise, resolve };
  });
  useEffect(() => {
    if (chatsReady) loaded.resolve();
  }, [chatsReady, loaded]);
  /** The project each chat was last shown with, which its messages name to the agent. */
  const projects = useRef(new Map<string, VideoChatProject>());

  const liveChat = useCallback((id: string) => liveChatsRef.current.find((c) => c.id === id), [liveChatsRef]);
  const modeOf = useCallback((id: string | undefined) => videoChatMode(id ? liveChat(id) : undefined), [liveChat]);
  const { pending, pendingQuestion, gate, isAllowed, askUser, respondPermission, respondQuestion, cancelPrompts, clearPreapproval } = usePermissionPrompts(shownId, modeOf, liveChatsRef);

  const abortControllers = useRef<Map<string, AbortController>>(new Map());
  const turnDoneRef = useRef<Map<string, Promise<void>>>(new Map());
  const backgroundWakerRef = useRef<BackgroundWaker | null>(null);
  const wakeChatRef = useRef<((chatId: string, shells: FinishedShell[]) => Promise<void>) | null>(null);
  const handleSendRef = useRef<((payload: SendPayload, displayText?: string, chatId?: string | null) => Promise<void>) | null>(null);

  /** A change of one chat, also for the async code that reads the chats before React's next commit. */
  const patchChat = (chatId: string, patch: (c: Chat) => Chat) => {
    const apply = (list: Chat[]) => list.map((c) => (c.id === chatId ? patch(c) : c));
    setChats(apply);
    liveChatsRef.current = apply(liveChatsRef.current);
  };

  const abortTurn = (chatId: string) => {
    abortControllers.current.get(chatId)?.abort();
    abortCompact(chatId);
    stopStreaming(chatId);
    setCompacting(chatId, false);
    cancelPrompts(chatId);
  };
  const { queue, queuedAsMessages } = useQueuedMessages({ activeId: shownId, busyIds, turnDoneRef, handleSendRef, abortTurn, commandsRef: NO_COMMANDS, modKey: "" });

  useEffect(() => watchBackgroundShells({ abortControllers, wakeChatRef, backgroundWakerRef }), []);

  const turnEnv = (chatId: string): TurnEnv => ({
    settings,
    permissionMode: () => modeOf(chatId),
    effort: loadEffort,
    setChats,
    patchMessage,
    liveChat,
    abortControllers: abortControllers.current,
    turnsDone: turnDoneRef.current,
    startStreaming,
    stopStreaming,
    patchTurnSide,
    setCompacting,
    gate,
    askUser,
    clearPreapproval,
    cancelPrompts,
    fileHistory: fhUpdater,
    queue,
    queuedAsMessages,
    backgroundShell: (id, event) => backgroundWakerRef.current?.onEvent(id, event),
    turnEnded: (id) => backgroundWakerRef.current?.turnEnded(id),
    openProviderSettings: openVideoProviders,
    // No list of sessions, side panel, view of changes or index of the code.
    bumpRecent: nothing,
    showPreview: nothing,
    filesChanged: nothing,
    reindexRag: nothing,
  });
  const streamTurn = (turn: AssistantTurn) => runAssistantTurn(turn, turnEnv(turn.chatId));

  const buildChatHistory = async (chatId: string) => {
    const messages = await ensureHydrated(chatId);
    const chat = liveChat(chatId);
    const built = chatHistory(messages, chat?.summary, chat?.compactedUpTo);
    if (built.summaryDropped) patchChat(chatId, (c) => ({ ...c, summary: "", compactedUpTo: 0 }));
    return built;
  };

  /** The model picked for the next message, or the first one switched on. */
  const pickedModel = () => getModel(loadSelectedModel(), settings) ?? getActiveModels(settings)[0];
  const wakeEnv = (): WakeEnv => ({
    settings,
    effectiveModel: pickedModel()?.id ?? "",
    workspace: null,
    liveChats: () => liveChatsRef.current,
    turnRunning: (chatId) => abortControllers.current.has(chatId),
    streaming: (chatId) => streamingIdsRef.current.has(chatId),
    ensureHydrated,
    openSaved: async (id) => {
      const folder = await savedSessionFolder(id, loadRecentWorkspaces());
      return !!folder && openSession(folder, id, false);
    },
    setChats,
    buildChatHistory,
    streamTurn,
  });

  // A project's chat.

  /** The project's chat: in memory, or the newest saved one that names it. */
  const findChat = async (project: VideoChatProject): Promise<string | null> => {
    const here = liveChatsRef.current.find((c) => sameProject(c.videoProject, project));
    if (here) return here.id;
    const saved = (await listSessions(project.workspace))
      .filter((s) => !s.archived && sameProject(s.videoProject, project))
      .sort((a, b) => b.modifiedAt - a.modifiedAt)[0];
    if (!saved) return null;
    return (await openSession(project.workspace, saved.id, false)) ? saved.id : null;
  };

  /** A given chat (the one whose agent opened the project), in memory or brought from disk. */
  const namedChat = async (id: string, project: VideoChatProject): Promise<string | null> => {
    if (!liveChat(id) && !(await openSession(project.workspace, id, false))) return null;
    // From now on it's this project's chat, unless it already was another's.
    if (!liveChat(id)?.videoProject) patchChat(id, (c) => ({ ...c, videoProject: { workspace: project.workspace, slug: project.slug } }));
    return id;
  };

  /** The chat to show with a project, with its messages in memory; null before its first message. */
  const openFor = async (project: VideoChatProject, named?: string): Promise<string | null> => {
    await loaded.promise;
    const id = (named ? await namedChat(named, project).catch(() => null) : null) ?? (await findChat(project).catch(() => null));
    if (id) await ensureHydrated(id);
    return id;
  };

  /** What the column shows from now on. */
  const show = (chatId: string | null, project?: VideoChatProject): void => {
    shownRef.current = chatId;
    if (chatId && project) projects.current.set(chatId, project);
    setShownId(chatId);
  };

  // Sending.

  /** Per chat, the end of the last message lined up. Two turns of a chat never run at once: one sent
   *  while another starts, or while the agent woke by itself, waits for it. */
  const lines = useRef(new Map<string, Promise<void>>());
  const inLine = (chatId: string, run: () => Promise<void>): Promise<void> => {
    const turn = (lines.current.get(chatId) ?? Promise.resolve())
      .then(async () => {
        while (abortControllers.current.has(chatId)) await (turnDoneRef.current.get(chatId) ?? new Promise((r) => setTimeout(r, 100)));
        await run();
      })
      .catch((e: unknown) => console.error("[video chat] the turn couldn't start", e));
    lines.current.set(chatId, turn);
    void turn.then(() => {
      if (lines.current.get(chatId) === turn) lines.current.delete(chatId);
    });
    return turn;
  };

  const create = async (project: VideoChatProject, out: OutgoingMessage, model: string, effort: EffortLevel): Promise<string> => {
    const { workspace, slug } = project;
    const saved = await listSessions(workspace).catch(() => []);
    const id = newSessionId([...liveChatsRef.current, ...saved].map((c) => c.id));
    const chat: Chat = { id, title: clampTitle(out.titleText, 35) || project.name, workspace, messages: [], model, effort, videoProject: { workspace, slug } };
    hydratedRef.current.add(id);
    setChats((prev) => [chat, ...prev]);
    liveChatsRef.current = [chat, ...liveChatsRef.current];
    void generateChatTitle(out.titleText, undefined, getModel(model, settings)?.provider).then((title) => {
      if (title) patchChat(id, (c) => ({ ...c, title }));
    });
    return id;
  };

  const runTurn = async (chatId: string, out: OutgoingMessage, model: string, effort: EffortLevel | undefined, start?: VideoStart): Promise<void> => {
    // Built before the message goes in, which then goes with its note and its images.
    const { history, compaction } = await buildChatHistory(chatId);
    const message: ChatMessage = out.userMessage;
    patchChat(chatId, (c) => ({ ...c, model, ...(effort && { effort }), messages: [...c.messages, message] }));
    const project = projects.current.get(chatId);
    history.push({ role: "user", content: project ? withProjectNote(out.modelText, project, start) : out.modelText, images: out.modelImages });
    const folder = liveChat(chatId)?.workspace ?? project?.workspace ?? null;
    await streamTurn({ chatId, modelId: model, history, thinking: false, workspace: folder, sessionWorkspace: folder, snapshotId: message.id, compaction, effort });
  };

  /** Sends to a chat that exists; `shown` replaces the text in the chat (a button's label). Resolves
   *  when its turn has ended. */
  const deliver = async (chatId: string, payload: SendPayload, shown?: string, effort?: EffortLevel): Promise<void> => {
    const out = await outgoingMessage(payload, shown);
    if (!out) return;
    releasePreviews(payload.files);
    await inLine(chatId, () => runTurn(chatId, out, payload.model, effort));
  };

  const send = async ({ chatId: asked, project, payload, effort, start }: VideoSendRequest): Promise<string | null> => {
    const info = getModel(payload.model, settings);
    if (!info || !hasKey(settings, info.provider)) throw new VideoChatSendError("model");
    const chatId = asked && liveChat(asked) ? asked : null;
    if (chatId) {
      projects.current.set(chatId, project);
      if (busyIds.has(chatId) || lines.current.has(chatId)) {
        // The running turn takes it in between two steps, or it goes when the turn ends.
        patchChat(chatId, (c) => (c.effort === effort ? c : { ...c, effort }));
        queue.enqueue({ ...payload, model: info.id }, undefined, chatId);
      } else void deliver(chatId, { ...payload, model: info.id }, undefined, effort);
      return chatId;
    }
    const out = await outgoingMessage(payload);
    if (!out) return null;
    const id = await create(project, out, info.id, effort);
    projects.current.set(id, project);
    releasePreviews(payload.files);
    void inLine(id, () => runTurn(id, out, info.id, effort, start));
    return id;
  };

  /** A message of the app's own, or of the user's from a notification: on the chat's model. */
  const sendText = (chatId: string, text: string, shown?: string) => {
    const model = liveChat(chatId)?.model ?? pickedModel()?.id ?? "";
    const payload = textPayload(text, model);
    if (busyIds.has(chatId)) queue.enqueue(payload, shown, chatId);
    else void deliver(chatId, payload, shown);
  };

  /** The user's Stop, here or in the editor: the turn ends, what the agent left running with it too,
   *  and what waits in the queue stays there. */
  const stopTurn = (chatId: string) => {
    abortTurn(chatId);
    stopDetachedAgents(chatId);
    queue.pause(chatId);
  };

  const actions = useStableHandlers({
    openFor,
    show,
    send,
    /** Its edits of the video are refused as well until the user writes again (videoControl.ts). */
    stop: (chatId: string) => stopVideoChat(chatId),
    /** Ends the turn to send `payload` in its place. */
    steer: (chatId: string, payload: SendPayload) => {
      if (busyIds.has(chatId)) queue.steer(payload);
      else void deliver(chatId, payload);
    },
    /** The plan is approved: out of plan mode when the chat is in it, and the agent carries it out. */
    applyPlan: (chatId: string) => {
      const chat = liveChat(chatId);
      if (!chat) return;
      if (videoChatMode(chat) === "plan") patchChat(chatId, (c) => ({ ...c, permissionMode: "skip" }));
      sendText(chatId, ...applyPlanPrompt(chat.plan));
    },
    continueCut: (chatId: string) => void continueCutTurn(chatId, wakeEnv()),
    /** The project a chat edits, to open it from its notification. */
    projectOf: (chatId: string) => liveChat(chatId)?.videoProject,
    // Below, for what listens outside React.
    stopTurn,
    wakeForShells: (chatId: string, shells: FinishedShell[]) => wakeChatForShells(chatId, shells, wakeEnv()),
    wakeClaudeCode: (sessionId: string, opts: { chatKey?: string; resumed: boolean }) => wakeClaudeCodeChat(sessionId, opts, wakeEnv()),
    resumeInterrupted: () => resumeInterruptedTurns(wakeEnv()),
    sendQueued: async (payload: SendPayload, shown?: string, chatId?: string | null) => {
      if (chatId) await deliver(chatId, payload, shown);
    },
    modelFor: (chatId: string | undefined) => {
      const model = getModel((chatId && liveChat(chatId)?.model) || "", settings) ?? pickedModel();
      return model ? { modelId: model.id, settings } : null;
    },
    markCutBySleep: (chatId: string, turn: { modelId: string; thinking: boolean }) => markCutBySleep(chatId, turn, wakeEnv()),
    sendText,
  });

  useLayoutEffect(() => {
    handleSendRef.current = actions.sendQueued;
    wakeChatRef.current = actions.wakeForShells;
    // The video tools run here, beside the editor: what they ask about the chats.
    setVideoChatContext({ active: () => shownRef.current ?? undefined, workspaceOf: (chat) => liveChatsRef.current.find((c) => c.id === chat)?.workspace });
    setVideoAgentStopper(actions.stopTurn);
    setVideoModelSource(actions.modelFor);
    setSessionBridge(aloneBridge("Nyxs Video has no other sessions.", (id) => liveChatsRef.current.find((c) => c.id === id)?.workspace ?? null));
    return () => setSessionBridge(null);
  }, [actions, liveChatsRef]);

  useClaudeCodeWakes({ latestWake: actions, chatsReady, liveChatsRef, isAllowed });
  useSessionAutosave({ ready: chatsReady, chats, activeId, restorableMsgIds, withFileHistory, hydratedRef, ensureHydrated, onSaved: nothing });
  useEffect(() => preloadAgent(), []);

  // What a notification's button does, on the chat it came from.
  const hostRef = useRef<SessionHost | null>(null);
  useEffect(() => {
    hostRef.current = { sendAsUser: actions.sendText, markCutBySleep: actions.markCutBySleep, continueCut: actions.continueCut, startSession: nothing };
  }, [actions]);
  useSessionHost(hostRef);

  // Notifications skip the chat on screen and are titled with the chat's name.
  useEffect(() => {
    setNotifyContext(shownId, (id) => chats.find((c) => c.id === id)?.title);
  });
  useAttentionBadge(streamingIds, useStableSet(pending.map((p) => p.chatId)), useStableSet(pendingQuestion ? [pendingQuestion.chatId] : []));

  return { chats, busyIds, turnSide, compactingIds, compactingSince, pending, pendingQuestion, respondPermission, respondQuestion, queue, actions };
}

export type VideoEngine = ReturnType<typeof useVideoEngine>;
