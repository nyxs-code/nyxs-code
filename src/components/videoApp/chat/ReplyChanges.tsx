import { useContext, useState } from "react";
import { Redo2, Undo2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import type { ChatMessage } from "@/components/Message";
import { replyIdOf } from "@/lib/chatMessages";
import { useTranslations } from "@/lib/i18n";
import { getTimelineState, useReplySteps } from "@/lib/video/timelineStore";
import { replyKey } from "@/lib/video/videoChats";
import { inProjectTurn } from "@/lib/video/videoControl";
import { ReplyChat } from "./replyChat";

/** Under a reply that changed the open video: takes back everything it did at once, or has it again. */
export function ReplyChanges({ message }: { message: ChatMessage }) {
  const { chatId, earlier } = useContext(ReplyChat);
  const key = chatId && !message.notice && !earlier.includes(message.id) ? replyKey(chatId, replyIdOf(message)) : null;
  const steps = useReplySteps(key);
  const words = useTranslations();
  const t = words.videoApp;
  const [asking, setAsking] = useState(false);
  if (!key || !steps || (!steps.undo && !steps.redo)) return null;
  const { undo, others } = steps;

  // In the project's turn: a tool of the agent's that is changing the video ends first.
  const go = (which: "undo" | "redo") => {
    const { project } = getTimelineState();
    if (project) void inProjectTurn(project.workspace, project.slug, (video) => video[which](key)).catch(() => undefined);
  };
  const Icon = undo ? Undo2 : Redo2;
  return (
    <>
      <button
        type="button"
        onClick={() => (!undo ? go("redo") : others ? setAsking(true) : go("undo"))}
        className="-ml-2 mt-2 inline-flex h-7 items-center gap-1.5 self-start rounded-[6px] px-2 text-[12.5px] font-medium text-text-300 transition-colors hover:bg-bg-200 hover:text-text-100"
      >
        <Icon className="h-3.5 w-3.5" aria-hidden />
        {undo ? t.undoChanges : t.redoChanges}
      </button>
      {asking && undo > 0 && (
        <ConfirmDialog
          title={t.undoChangesTitle}
          message={others === 1 ? t.undoChangesLaterOne : t.undoChangesLater.replace("{n}", String(others))}
          confirmLabel={words.videoPanel.undo}
          cancelLabel={words.videoPanel.cancel}
          onConfirm={() => {
            setAsking(false);
            go("undo");
          }}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  );
}
