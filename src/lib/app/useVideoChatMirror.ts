import { useEffect, useRef } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ChatMessage } from "@/components/Message";
import type { Chat, VideoProjectRef } from "@/lib/chatStore";
import { stopDetachedAgents } from "@/lib/detachedAgents";
import { openDiff } from "@/lib/diffComments";
import { getModel } from "@/lib/models";
import { promptAnswers } from "@/lib/promptAnswers";
import { hasKey } from "@/lib/settings";
import { listSessions, newSessionId, renameSession, saveSession } from "@/lib/sessionStorage";
import { clampTitle, generateChatTitle } from "@/lib/titles";
import { pinChatInMemory } from "@/lib/useChatStore";
import { stopVideoChat } from "@/lib/video/videoChats";
import {
  diffChat,
  VIDEO_CHAT_EVENT,
  VIDEO_WINDOW,
  videoChatNote,
  withVideoChatNote,
  type MirrorSent,
  type OpenInNyxs,
  type PermissionReply,
  type QuestionReply,
  type SendReply,
  type SendRequest,
  type SubscribeRequest,
  type VideoChatHead,
} from "@/lib/videoChatMirror";
import type { ViewId } from "@/components/ViewsPanel";
import type { AppScope } from "./appScope";

type Scope = Pick<
  AppScope,
  | "liveChatsRef" | "hydratedRef" | "openSession" | "pending" | "pendingQuestion" | "busyIds"
  | "abortTurn" | "abortControllers" | "turnDoneRef" | "wakeEnv" | "sessions" | "refreshSessions" | "resumeSession" | "openView" | "navigate" | "navSnapshot"
>;

/** How often a reply being written reaches Video's window: its live ticks don't render App. */
const LIVE_EVERY_MS = 100;
/** How soon a change of App's state reaches it: a burst of renders sends once. */
const CHANGE_DELAY_MS = 40;

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const sameProject = (a: VideoProjectRef | undefined, b: VideoProjectRef) => !!a && a.slug === b.slug && a.workspace === b.workspace;

/**
 * Nyxs Video's chat, from Nyxs' side: the chat of the video project Video's window shows runs here
 * (its turns, saving, permissions), and this hook sends it there as it changes (by message, only
 * what changed, the reply being written a few times a second) and does what comes from there:
 * messages, Stop, the answers to its cards, and opening a view of Nyxs.
 */
export function useVideoChatMirror(scope: Scope): void {
  "use no memo"; // App isn't compiled either: what it memoizes, it memoizes by hand.
  const ref = useRef(scope);
  useEffect(() => { ref.current = scope; });
  const flushRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!isTauri) return;
    const s = () => ref.current;
    let sub: { project: VideoProjectRef; chatId: string | null } | null = null;
    let sent: MirrorSent | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let live: ReturnType<typeof setInterval> | null = null;
    let closed = false;
    const emit = (event: string, payload: unknown) => void emitTo(VIDEO_WINDOW, event, payload).catch(() => undefined);
    const chatOf = (id: string) => s().liveChatsRef.current?.find((c) => c.id === id);

    const headOf = (chat: Chat): VideoChatHead => {
      const { pending, pendingQuestion, busyIds } = s();
      return {
        title: chat.title,
        working: busyIds.has(chat.id),
        model: chat.model,
        effort: chat.effort,
        pending: pending.filter((p) => p.chatId === chat.id).map(({ id, toolName, input, label }) => ({ id, toolName, input, label })),
        question: pendingQuestion?.chatId === chat.id ? { id: pendingQuestion.id, questions: pendingQuestion.questions } : null,
      };
    };

    const flush = () => {
      timer = null;
      if (!sub || closed) return;
      let messages: ChatMessage[] = [];
      let head: VideoChatHead | null = null;
      if (sub.chatId) {
        const chat = chatOf(sub.chatId);
        if (!chat) return;
        // Unloaded meanwhile: Video keeps what it shows until the messages are back.
        if (!s().hydratedRef.current?.has(chat.id)) {
          void s().wakeEnv().ensureHydrated(chat.id);
          return;
        }
        messages = chat.messages;
        head = headOf(chat);
      }
      const out = diffChat(sent, sub.chatId, messages, head);
      // While it works, its reply's ticks only reach the live store: they are read a few times a second.
      const working = !!head?.working;
      if (working && !live) live = setInterval(flush, LIVE_EVERY_MS);
      if (!working && live) {
        clearInterval(live);
        live = null;
      }
      if (!out) return;
      sent = out.next;
      emit(VIDEO_CHAT_EVENT.update, out.update);
    };
    const schedule = () => {
      if (!timer) timer = setTimeout(flush, CHANGE_DELAY_MS);
    };
    flushRef.current = schedule;

    const show = (project: VideoProjectRef, chatId: string | null) => {
      if (sub?.chatId && sub.chatId !== chatId) pinChatInMemory(sub.chatId, false);
      if (chatId) pinChatInMemory(chatId, true);
      sub = { project, chatId };
      sent = null;
      flush();
    };

    /** The project's chat: in memory, or the newest saved one that names it. */
    const findChat = async (project: VideoProjectRef): Promise<string | null> => {
      const here = (s().liveChatsRef.current ?? []).find((c) => sameProject(c.videoProject, project));
      if (here) return here.id;
      const saved = (await listSessions(project.workspace))
        .filter((r) => !r.archived && sameProject(r.videoProject, project))
        .sort((a, b) => b.modifiedAt - a.modifiedAt)[0];
      if (!saved) return null;
      return (await s().openSession(project.workspace, saved.id, false)) ? saved.id : null;
    };

    /** The chat Video names (the one whose agent opened the project), in memory or brought from disk. */
    const namedChat = async (id: string, project: VideoProjectRef): Promise<string | null> => {
      if (!chatOf(id) && !(await s().openSession(project.workspace, id, false))) return null;
      const chat = chatOf(id);
      if (!chat) return null;
      // From now on it's this project's chat: reopening the project finds it. Saved with its next save.
      if (!chat.videoProject) {
        const tag = (c: Chat) => (c.id === id ? { ...c, videoProject: { workspace: project.workspace, slug: project.slug } } : c);
        s().wakeEnv().setChats((prev) => prev.map(tag));
        s().liveChatsRef.current = (s().liveChatsRef.current ?? []).map(tag);
      }
      return id;
    };

    const subscribe = async ({ project, chatId }: SubscribeRequest) => {
      const named = chatId ? await namedChat(chatId, project).catch(() => null) : null;
      const id = named ?? (await findChat(project).catch(() => null));
      if (id) await s().wakeEnv().ensureHydrated(id);
      if (!closed) show(project, id);
    };

    /** Per chat, the end of the last message lined up: one sent while a turn runs waits for it. */
    const lines = new Map<string, Promise<void>>();
    const whenIdle = async (id: string) => {
      for (let i = 0; i < 1000 && s().abortControllers.current?.has(id); i++) {
        await (s().turnDoneRef.current?.get(id) ?? new Promise((r) => setTimeout(r, 300)));
      }
    };
    const enqueue = (id: string, run: () => Promise<void>) => {
      const next = (lines.get(id) ?? Promise.resolve()).then(() => whenIdle(id)).then(run).catch(() => undefined);
      lines.set(id, next);
      void next.then(() => { if (lines.get(id) === next) lines.delete(id); });
    };

    /** The model the message goes with, if Nyxs can run a turn on it: one its picker offers, with a
     *  key. Agents that run their own CLI too: a user's message drives them as in Nyxs' chat. */
    const usable = (model: string) => {
      const settings = s().wakeEnv().settings;
      const info = getModel(model, settings);
      return info && hasKey(settings, info.provider) ? info.id : null;
    };

    /** The project's session, made as Nyxs makes one for a first message, in the projects' folder and
     *  named after it once its title comes. Not through the session bridge: it doesn't run agents
     *  that have their own CLI, which a user's message does. */
    const create = async (req: SendRequest, model: string): Promise<string> => {
      const { project, outgoing } = req;
      const env = s().wakeEnv();
      const taken = [...(s().liveChatsRef.current ?? []).map((c) => c.id), ...s().sessions.map((x) => x.id)];
      const id = newSessionId(taken);
      const chat: Chat = {
        id,
        title: clampTitle(outgoing.titleText, 35) || project.name,
        workspace: project.workspace,
        messages: [],
        model,
        effort: req.effort,
        videoProject: { workspace: project.workspace, slug: project.slug },
      };
      s().hydratedRef.current?.add(id);
      env.setChats((prev) => [chat, ...prev]);
      s().liveChatsRef.current = [chat, ...(s().liveChatsRef.current ?? [])];
      await saveSession(project.workspace, chat, Date.now()).catch(() => undefined);
      s().refreshSessions();
      const provider = getModel(model, env.settings)?.provider;
      void generateChatTitle(outgoing.titleText, undefined, provider).then((title) => {
        if (!title) return;
        env.setChats((prev) => prev.map((c) => (c.id === id ? { ...c, title } : c)));
        void renameSession(project.workspace, id, title).then(() => s().refreshSessions(), () => undefined);
      });
      return id;
    };

    const runTurn = async (id: string, req: SendRequest, model: string, first: boolean) => {
      const env = s().wakeEnv();
      // Built before the message goes in, which then goes with its note and images (sendMessage.ts).
      const { history, compaction } = await env.buildChatHistory(id);
      const message = req.outgoing.userMessage;
      const add = (c: Chat) => (c.id === id ? { ...c, model, effort: req.effort, messages: [...c.messages, message] } : c);
      env.setChats((prev) => prev.map(add));
      s().liveChatsRef.current = (s().liveChatsRef.current ?? []).map(add);
      const note = videoChatNote(req.project, first ? req.start : undefined);
      history.push({ role: "user", content: withVideoChatNote(req.outgoing.modelText, note), images: req.outgoing.modelImages });
      const chat = chatOf(id);
      const folder = chat?.workspace ?? req.project.workspace;
      await env.streamTurn({
        chatId: id,
        modelId: model,
        history,
        thinking: false,
        workspace: chat?.worktree?.path ?? folder,
        sessionWorkspace: folder,
        snapshotId: message.id,
        compaction,
        effort: req.effort,
      });
      // Its folder may not be the one open in Nyxs, whose saves don't cover it.
      const done = chatOf(id);
      if (done && s().hydratedRef.current?.has(id)) {
        await saveSession(folder, done, Date.now()).catch(() => undefined);
        s().refreshSessions();
      }
    };

    const send = async (req: SendRequest) => {
      const reply = (r: Omit<SendReply, "requestId">) => emit(VIDEO_CHAT_EVENT.sent, { requestId: req.requestId, ...r });
      const model = usable(req.model);
      if (!model) return reply({ error: "model" });
      try {
        let id = req.chatId && chatOf(req.chatId) ? req.chatId : null;
        const first = !id;
        if (!id) {
          id = await create(req, model);
          show({ workspace: req.project.workspace, slug: req.project.slug }, id);
        }
        reply({ chatId: id });
        const chatId = id;
        enqueue(chatId, () => runTurn(chatId, req, model, first));
      } catch {
        reply({ error: "failed" });
      }
    };

    const openInNyxs = async ({ chatId, view, path }: OpenInNyxs) => {
      const win = getCurrentWindow();
      await win.show().catch(() => undefined);
      await win.setFocus().catch(() => undefined);
      const { navigate, navSnapshot, resumeSession, openView } = s();
      navigate(navSnapshot({ section: "code", settingsOpen: false, settingsSection: undefined }));
      await resumeSession(chatId, chatOf(chatId)?.workspace ?? sub?.project.workspace);
      if (view === "diff") openDiff(path);
      else if (view) openView(view as ViewId);
    };

    const offs = [
      listen<SubscribeRequest>(VIDEO_CHAT_EVENT.subscribe, (e) => void subscribe(e.payload)),
      listen<SendRequest>(VIDEO_CHAT_EVENT.send, (e) => void send(e.payload)),
      listen<{ chatId: string }>(VIDEO_CHAT_EVENT.stop, ({ payload: { chatId } }) => {
        // As the editor's Stop: the turn ends and its video edits are refused until the user writes again.
        stopVideoChat(chatId);
        s().abortTurn(chatId);
        stopDetachedAgents(chatId);
      }),
      listen<PermissionReply>(VIDEO_CHAT_EVENT.permission, ({ payload }) => void promptAnswers()?.decide(payload.id, payload.decision)),
      listen<QuestionReply>(VIDEO_CHAT_EVENT.question, ({ payload }) => void promptAnswers()?.reply(payload.id, payload.answers)),
      listen<OpenInNyxs>(VIDEO_CHAT_EVENT.openInNyxs, (e) => void openInNyxs(e.payload)),
    ];
    // Video's window may have subscribed before this page (re)loaded: it does again.
    void Promise.all(offs).then(() => emit(VIDEO_CHAT_EVENT.mainReady, null));
    return () => {
      closed = true;
      flushRef.current = null;
      if (timer) clearTimeout(timer);
      if (live) clearInterval(live);
      if (sub?.chatId) pinChatInMemory(sub.chatId, false);
      for (const off of offs) void off.then((fn) => fn());
    };
  }, []);

  // Every render of App may have changed the chat Video shows: compared by identity, so cheap.
  useEffect(() => { flushRef.current?.(); });
}
