// What the sessions of a host need from the rest of Nyxs, for real (session.ts, `HostApp`).
import { listen } from "@tauri-apps/api/event";
import { cloudSettings, type CloudJob } from "@/cloudWorker";
import { runAssistantTurn } from "@/lib/assistantTurn";
import { BackgroundWaker } from "@/lib/backgroundWake";
import { wakeChatForShells } from "@/lib/chatWake";
import { closeClaudeCodeChat, fetchClaudeCodeChatContext, onClaudeCodeUnattendedPermission, onClaudeCodeWake } from "@/lib/claudeCode";
import { claudeCodeCompactWindow } from "@/lib/claudeCodeCompactWindow";
import { runningBackgroundAgents } from "@/lib/claudeCodeTasks";
import { codexRunsInCloud } from "@/lib/codexCli";
import type { CloudAttachment } from "@/lib/cloud/sessionEvents";
import { permitCommand } from "@/lib/commandPermits";
import { loadCommands, matchCommand, resolveCommandContent } from "@/lib/commands";
import { enrichMeasuredContext, estimateProviderContext } from "@/lib/contextEstimate";
import { onDetachedAgent, runningAgents, scheduleSteerDetach, setMessageWaitingProbe, stopDetachedAgents } from "@/lib/detachedAgents";
import { EFFORT_LEVELS, type EffortLevel } from "@/lib/effort";
import { getLanguage, setLanguage } from "@/lib/i18n";
import { isLangCode } from "@/lib/i18nLocales";
import { invoke } from "@/lib/ipc";
import { MissingKeyError } from "@/lib/modelBasics";
import { getModel, PROVIDERS } from "@/lib/models";
import { outgoingMessage } from "@/lib/outgoingMessage";
import { setPlaceNote } from "@/lib/preflight";
import { checkPermission, loadFileRules } from "@/lib/permissions";
import { aloneBridge, setSessionBridge } from "@/lib/sessionBridge";
import { deleteSession, readSession, saveSession } from "@/lib/sessionStorage";
import { setSessionFolders } from "@/lib/sessionFolders";
import { hasKey, loadSettings, saveSettings } from "@/lib/settings";
import { settingsFor, updateSettingsForSource, type NyxsSettings } from "@/lib/settingsRuntime";
import { matchBuiltinPromptCommand, resolvePromptCommand, withLanguageNote } from "@/lib/slashCommand";
import { generateChatTitle } from "@/lib/titles";
import { removeSessionWorktree } from "@/lib/worktree";
import { BROWSER_NOTE, closeBrowser, offerBrowsers } from "./browser";
import type { Host } from "./host";
import type { MessageFile, SessionStart, UserMessage } from "./protocol";
import { morePlaces, placeFor } from "./repo";
import type { HandedOff, HostApp, Prepared } from "./session";

/** What there is no speaker or desktop for; and the semantic index, whose model would take
 *  memory that the computer doesn't have to spare. */
const NOT_HERE: NyxsSettings = {
  allowComputerUse: false,
  allowMusic: false,
  allowWhatsApp: false,
  promptSuggestions: false,
  capabilities: { artifacts: false },
  rag: { enabled: false },
};

/** What the agent has to know of the computer, so it doesn't try, or promise, what isn't there. */
const PLACE_NOTE = `# Where you are: the user's cloud computer
This session runs in the cloud, in a Linux container that is the user's own, not on their PC. They read and write to you from any of their devices, and it goes on with their PC off.
- You can't reach the user's PC: not its files, its programs, its local servers or its screen. What you need from there they have to push or attach.
- These features of Nyxs don't exist here, whatever else in this prompt mentions them: the preview panel, control of the desktop, music, artifacts, WhatsApp, the semantic code index, and the user's other sessions (you can't create, read or message them, nor propose one). Don't try them and don't promise them. If the user asks for one, say in a line that cloud sessions don't have it yet and offer what you can do here.
${BROWSER_NOTE}
- To show the user something you made, write an image into the project and show it with Markdown (\`![what it is](path)\`): it reaches their devices. A server you start listens in this container: its localhost address doesn't open on their device.
- Only what is under /home/nyxs lasts, and there is no root: install tools with \`npm i -g\`, \`pipx\`, \`cargo install\` or as a binary in ~/.local/bin.
- What it has is what \`nproc\`, \`free -h\` and \`df -h ~\` say: share out builds and tests by that. The uptime is the server's, which other computers share.
- The computer goes to sleep when no session is working, and what you leave running in the background ends then.
- You work in a git worktree and a branch of this session's own. Nothing is pushed by itself: push or open a pull request when the user asks.
- A session can work with several repositories. The others are among the folders the user gave it, each a worktree on a branch of the same name: commit, push and open pull requests in each one apart, from its own folder. The user adds one from the message box, and you get it with their next message.`;

/** The user's message as the app would send it: `/` commands expanded, images and files attached. */
export async function prepareMessage(message: UserMessage, workspace: string | null): Promise<Prepared> {
  const text = message.text.trim();
  const expanded = text.startsWith("/") ? await expand(text, workspace) : null;
  const whole = (message.files ?? []).filter((f): f is MessageFile & { bytes: Uint8Array<ArrayBuffer> } => !!f.bytes);
  if (whole.length < (message.files ?? []).length) throw new Error("a file didn't arrive whole");
  const files = whole.map((f) => ({
    id: f.id,
    file: new File([f.bytes], f.name, { type: f.type }),
    type: f.type,
    preview: null,
    uploadStatus: "complete",
  }));
  const out = await outgoingMessage({ message: expanded ?? text, files, pastedContent: [], model: "", isThinkingEnabled: false }, expanded ? text : undefined);
  if (!out) return { message: { id: message.id, role: "user", content: text }, modelText: text };
  // The app asks the server for the pictures: it has them.
  const left = [...whole];
  const withId = <T extends { name?: string }>(one: T): T & CloudAttachment => {
    const i = left.findIndex((f) => f.name === one.name);
    return i < 0 ? one : { ...one, fid: left.splice(i, 1)[0].id };
  };
  const { images, documents } = out.userMessage;
  return {
    message: { ...out.userMessage, ...(images ? { images: images.map(withId) } : {}), ...(documents ? { documents: documents.map(withId) } : {}) },
    modelText: out.modelText,
    modelImages: out.modelImages,
  };
}

async function expand(text: string, workspace: string | null): Promise<string | null> {
  const builtin = matchBuiltinPromptCommand(text);
  if (builtin) return withLanguageNote(resolvePromptCommand(builtin.cmd, builtin.args));
  const own = matchCommand(text, await loadCommands(workspace).catch(() => []));
  return own ? withLanguageNote(resolveCommandContent(own.cmd, own.args)) : null;
}

let applied = "";
/** The user's settings, for all the sessions: there is one user here. Their keys don't come in them. */
async function applySettings(start: SessionStart): Promise<void> {
  const { language, nyxs } = start.settings ?? {};
  const now = JSON.stringify([language, nyxs]);
  if (now === applied) return;
  if (language && isLangCode(language) && language !== getLanguage()) await setLanguage(language);
  const own = nyxs && typeof nyxs === "object" && !Array.isArray(nyxs) ? (nyxs as NyxsSettings) : {};
  await updateSettingsForSource("user", { ...own, ...NOT_HERE });
  applied = now;
}

/** A model may ask for anything inside the container; what the user's rules deny stays denied, and
 *  Rust still looks into what each command does. */
async function allows(workspace: string | null, mode: Parameters<typeof checkPermission>[2], tool: string, input: unknown): Promise<boolean> {
  const { merged } = await settingsFor(workspace);
  if (checkPermission(tool, input, mode, loadFileRules(merged)) === "deny") return false;
  return (await permitCommand(tool, input, workspace, { by: "user" })) === "granted";
}

/** The context panel's reading, as `useModelContext` takes it for a local chat. */
const readContext: NonNullable<HostApp["context"]> = async (chat, folder) => {
  const model = chat.model ? getModel(chat.model, loadSettings()) : undefined;
  if (!model) return null;
  if (model.provider !== "claude-code") {
    return { details: await estimateProviderContext({ model, workspace: folder, used: chat.contextTokens ?? 0, messages: chat.messages }) };
  }
  const measured = await fetchClaudeCodeChatContext(chat.id);
  if (!measured) return null;
  const { merged } = await settingsFor(folder);
  const details = await enrichMeasuredContext(measured, { model, workspace: folder }).catch(() => measured);
  return { details, compactWindow: claudeCodeCompactWindow(merged) };
};

export function createHostApp(log: (line: string) => void): { app: HostApp; attach: (host: Host) => void } {
  let host: Host | null = null;
  const sessionOf = (id: string) => host?.sessions.get(id);

  const waker = new BackgroundWaker({
    isTurnRunning: (id) => sessionOf(id)?.running ?? false,
    readTail: async (shellId) => (await invoke<{ output: string }>("agent_bg_output", { id: shellId, after: 0, waitMs: 0 })).output,
    wake: (id, shells) => void sessionOf(id)?.wake((env) => wakeChatForShells(id, shells, env)),
  });

  const app: HostApp = {
    place: (session, start, signal) => placeFor(session, start, signal),
    placeMore: (session, wanted, start, signal) => morePlaces(session, wanted, start, signal),
    folders: setSessionFolders,
    load: (workspace, session) => readSession(workspace, session),
    save: (workspace, chat) => saveSession(workspace, chat, Date.now()),
    async remove(place, chat, session) {
      closeClaudeCodeChat(session, (chat?.messages ?? []).map((m) => m.responseMessages));
      closeBrowser(session);
      if (!place) return;
      await deleteSession(place.workspace, session);
      // Its branch stays, and so does a worktree with work that isn't committed.
      const trees = [...(place.worktree ? [{ workspace: place.workspace, path: place.worktree.path }] : []), ...(place.repos ?? []).filter((r) => r.branch)];
      const removed = await Promise.allSettled(trees.map(({ workspace, path }) => removeSessionWorktree(workspace, path)));
      setSessionFolders(session, []);
      const failed = removed.find((r) => r.status === "rejected");
      if (failed) throw failed.reason;
    },
    async quiet(chat, session) {
      stopDetachedAgents(session);
      closeBrowser(session);
      closeClaudeCodeChat(session, chat.messages.map((m) => m.responseMessages));
      await Promise.all(waker.running(session).map(({ id }) => invoke("agent_bg_kill", { id }).catch(() => undefined)));
    },
    async handOff({ workspace, worktree }, branch, message, allowSecrets) {
      try {
        return await invoke<HandedOff>("nyxs_host_handoff", { folder: worktree?.path ?? workspace, source: workspace, branch, message, allowSecrets });
      } catch (err) {
        const { code, detail, files = [], total = 0 } = err as { code?: Extract<HandedOff, { error: string }>["error"]; detail?: string; files?: string[]; total?: number };
        if (code === "secrets_committed") return { error: code, files, total };
        return { error: code ?? "failed", detail: detail ?? String(err) };
      }
    },
    prepare: prepareMessage,
    async settings(start, wanted) {
      await applySettings(start);
      const asked = wanted || (typeof start.settings?.model === "string" ? start.settings.model : "");
      const job = { settings: start.settings ?? {}, model: asked ? { id: asked } : null } as unknown as CloudJob;
      const settings = await cloudSettings(job, loadSettings());
      saveSettings(settings);
      const model = asked ? getModel(asked, settings) : undefined;
      if (!model) throw new Error(asked ? `The model ${asked} isn't available in the cloud.` : "No model was chosen.");
      if (!hasKey(settings, model.provider)) throw new MissingKeyError(PROVIDERS[model.provider].name, { providerId: model.provider });
      return { settings, modelId: model.id };
    },
    effort: (value) => (value === "xhigh" ? "extra" : EFFORT_LEVELS.includes(value as EffortLevel) ? (value as EffortLevel) : undefined),
    gate: allows,
    runTurn: runAssistantTurn,
    title: (text, modelId) => generateChatTitle(text, undefined, getModel(modelId, loadSettings())?.provider),
    context: readContext,
    backgroundShell: (session, event) => waker.onEvent(session, event),
    // Not its commands: a server left running would keep the computer awake for ever.
    backgroundWork: (session) => runningBackgroundAgents(session),
    turnEnded: (session) => waker.turnEnded(session),
    messageWaits: (session) => {
      if (runningAgents(session) > 0) scheduleSteerDetach(session);
    },
  };

  const attach = (to: Host) => {
    host = to;
    codexRunsInCloud(true, PLACE_NOTE);
    setPlaceNote(PLACE_NOTE);
    offerBrowsers((id) => {
      const place = sessionOf(id)?.place;
      return place?.worktree?.path ?? place?.workspace ?? null;
    });
    setMessageWaitingProbe((id) => sessionOf(id)?.hasWaiting ?? false);
    void listen<{ id: string; status: string; code: number | null }>("bg-shell-exit", ({ payload: p }) => void waker.exited(p.id, p.status, p.code));
    void listen<{ id: string; line: string }>("bg-shell-output", ({ payload: p }) => waker.output(p.id, p.line));
    onDetachedAgent((e) => {
      if (e.kind === "started") waker.agentStarted(e.chatId, e.id, e.title);
      else waker.agentFinished(e.id, e.status, e.report);
    });
    onClaudeCodeWake((claudeSession, { chatKey }) => {
      const session = chatKey ? sessionOf(chatKey) : undefined;
      return session?.join(claudeSession) ?? false;
    });
    onClaudeCodeUnattendedPermission(async (claudeSession, tool, input) => {
      const session = [...(host?.sessions.values() ?? [])].find((s) => s.claudeSession === claudeSession);
      return session ? allows(session.place?.workspace ?? null, "auto", tool, input) : false;
    });
    // The session's own tools (its recap, its chapters) work here; the ones about other sessions
    // aren't offered, and say so if they are called anyway.
    setSessionBridge(aloneBridge("A session in the cloud can't start other sessions yet.", (id) => sessionOf(id)?.place?.workspace ?? null));
    log("attached");
  };
  return { app, attach };
}
