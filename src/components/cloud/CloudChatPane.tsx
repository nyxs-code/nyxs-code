import { useCallback, useMemo, useState, type ComponentProps } from "react";
import { CloudOff, Loader2, TriangleAlert, WifiOff } from "lucide-react";
import { ChatPane } from "@/components/ChatPane";
import { SessionGitBars } from "@/components/SessionGitBars";
import type { SendPayload } from "@/components/ui/claude-style-chat-input";
import type { AskAnswer } from "@/lib/agentTools";
import { textPayload } from "@/lib/chatMessages";
import { useCrossing } from "@/lib/cloud/away";
import { cloudSessions } from "@/lib/cloud/cloudAccount";
import { cloudChatOf } from "@/lib/cloud/cloudChat";
import { useCloudContext } from "@/lib/cloud/cloudContext";
import { cloudSupport } from "@/lib/cloud/cloudCredentials";
import { pickForCloud, useCloudPicks, useOpenCloudSession } from "@/lib/cloud/cloudPane";
import { useCloudPanel } from "@/lib/cloud/cloudPanel";
import { repoName } from "@/lib/cloud/cloudTexts";
import { isCloudCommand } from "@/lib/cloud/cloudSend";
import type { EffortLevel } from "@/lib/effort";
import type { PermissionMode } from "@/lib/configSchema";
import { useTranslations } from "@/lib/i18n";
import { PROVIDERS, type ProviderId } from "@/lib/models";
import { applyPlanPrompt } from "@/lib/prompts/appActions";
import { workspaceName } from "@/lib/workspace";
import { ReplyFilesReader } from "@/lib/replyFiles";
import type { Settings } from "@/lib/settings";
import { CloudNotice } from "./CloudNotice";
import { CloudAway, CrossingLine } from "./CrossingNotice";
import { CloudTail } from "./CloudTail";

type PaneProps = ComponentProps<typeof ChatPane>;
interface Props extends Pick<PaneProps, "transcript" | "prompts" | "input" | "findOpen" | "onCloseFind"> {
  id: string;
  send: (payload: SendPayload, shown?: string) => Promise<void>;
  settings: Settings;
  openReview: () => void;
  createPr: (folder?: string) => void;
  /** Opens the session it was brought to this PC as, when it was. */
  openHere?: () => void;
}

const nothing = () => {};
const NO_IDS = new Set<string>();
const NO_PENDING: never[] = [];
const NO_REPOS: never[] = [];

/** A session in the cloud on screen: the chat of always over what arrives from there, with the
 *  message box, the questions and the stop going to it. */
export function CloudChatPane({ id, send, transcript, prompts, input, findOpen, onCloseFind, openReview, createPr, openHere, settings }: Props) {
  const tr = useTranslations();
  const t = tr.cloudSessions;
  const session = useOpenCloudSession(id);
  const picks = useCloudPicks(id);
  const crossing = useCrossing(id);
  const reader = useCallback((fid: string) => cloudSessions().readFile(id, fid), [id]);
  // What went wrong with a stop or an answer, until the next try.
  const [failed, setFailed] = useState<string | null>(null);
  const chat = useMemo(() => session && cloudChatOf(session), [session]);
  const tail = useMemo(() => session && <CloudTail session={session} />, [session]);
  const own = picks.model ?? chat?.model;
  const model = own && input.models.some((m) => m.id === own) ? own : input.selectedModel;
  const listed = input.models.find((m) => m.id === model);
  const context = useCloudContext(session?.view, listed);
  // Nothing is asked of a computer that isn't there.
  const away = useCloudPanel(chat?.workspace);
  if (!session || !chat || (!session.ready && !session.waiting.length)) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-[13px] text-text-400" role="status">
        {session?.offline ? <WifiOff className="h-4 w-4" /> : <Loader2 className="h-4 w-4 animate-spin" />}
        {session?.offline ? t.offline : t.loading}
      </div>
    );
  }

  const { question, row, view } = session;
  const mode: PermissionMode = picks.mode ?? (view.permissionMode === "plan" ? "plan" : "auto");
  const trying = (ask: Promise<unknown>, what: string) => {
    setFailed(null);
    ask.catch(() => setFailed(what));
  };
  const stop = () => trying(cloudSessions().stop(id), t.stopFailed);
  const say = (payload: SendPayload) => void send(payload);
  const provider = listed?.provider as ProviderId | undefined;
  const lacks = provider && !cloudSupport(provider, settings).ok ? PROVIDERS[provider].name : null;
  const closed = crossing ? (
    <CrossingLine crossing={crossing} />
  ) : row?.readOnly === "moved" || row?.handoff ? (
    <CloudAway row={row} openHere={openHere} />
  ) : row?.readOnly ? (
    <CloudNotice icon={CloudOff} text={t.wiped} />
  ) : undefined;

  return (
    <ReplyFilesReader value={reader}>
    <ChatPane
      chat={chat}
      split={false}
      focused
      streaming={session.working}
      side={view.side}
      compacting={false}
      pending={NO_PENDING}
      question={question && { ...question, chatId: id, resolve: nothing }}
      onFocus={nothing}
      onStop={stop}
      onClose={nothing}
      onHighlightsChange={nothing}
      findOpen={findOpen}
      onCloseFind={onCloseFind}
      transcript={{
        ...transcript,
        restorableMsgIds: NO_IDS,
        commandRunEnv: { ...transcript.commandRunEnv, workspace: chat.workspace ?? null },
        onContinue: () => void send(textPayload(tr.chatUi.continueReply, model)),
        onReplyToSelection: (message, { files, pastedContent, elements }) =>
          void send({ message, files, pastedContent, model, isThinkingEnabled: false, elements: elements.length ? elements : undefined }),
        cloudTail: tail,
      }}
      prompts={{
        ...prompts,
        planReady: mode === "plan" && !session.working,
        onApplyPlan: () => {
          pickForCloud(id, { mode: "auto" });
          const [message, shown] = applyPlanPrompt(view.plan);
          void send(textPayload(message, model), shown);
        },
        onAnswerQuestion: (answers: AskAnswer[] | null) => {
          if (question) trying(cloudSessions().answer(id, question.id, answers), t.answerFailed);
        },
      }}
      input={{
        ...input,
        workspace: chat.workspace,
        selectedModel: model,
        onModelChange: (next: string) => pickForCloud(id, { model: next }),
        effort: picks.effort ?? view.effort ?? input.effort,
        onEffortChange: (next: EffortLevel) => pickForCloud(id, { effort: next }),
        permissionMode: mode,
        onPermissionModeChange: (next: PermissionMode) => pickForCloud(id, { mode: next }),
        isStreaming: session.working,
        onStop: stop,
        // There is no queue here: the computer reads it when it can.
        onQueue: say,
        onSteer: say,
        ...context,
        suggestion: undefined,
        commands: input.commands?.filter((c) => isCloudCommand(c.name)),
      }}
      topBar={
        !away && !closed && chat.messages.length > 0 && (chat.worktree || chat.repos) && (
          <SessionGitBars
            sessionId={id}
            dir={chat.worktree?.path ?? chat.workspace ?? null}
            sessionWorkspace={null}
            name={row?.repo ? repoName(row.repo.url).split("/").at(-1)! : workspaceName(row?.folder ?? chat.workspace ?? "")}
            repos={chat.repos ?? NO_REPOS}
            working={session.working}
            openReview={openReview}
            createPr={createPr}
          />
        )
      }
      notice={(session.offline || failed || (lacks && !closed)) && (
        <>
          {lacks && !closed && <CloudNotice icon={TriangleAlert} iconClass="text-warning" text={t.notInCloud} values={{ provider: lacks }} />}
          {session.offline && <CloudNotice icon={WifiOff} text={t.offline} />}
          {failed && <CloudNotice icon={CloudOff} iconClass="text-warning" text={failed} />}
        </>
      )}
      readOnly={closed}
    />
    </ReplyFilesReader>
  );
}
