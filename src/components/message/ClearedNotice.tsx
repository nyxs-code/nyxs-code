import { RotateCcw } from "lucide-react";
import { useClearHistory } from "@/lib/clearedChats";
import { useTranslations } from "@/lib/i18n";

/** In a chat with no messages because of `/clear`: brings them back. */
export function ClearedNotice({ chatId, workspace, onUndo }: { chatId: string; workspace?: string | null; onUndo: () => void }) {
  const t = useTranslations().chatUi;
  const { undo } = useClearHistory(chatId, workspace);
  if (!undo) return null;
  return (
    <div role="status" className="mt-2 flex items-center gap-2 rounded-[8px] bg-bg-100 px-3 py-1.5 text-[13px] text-text-400">
      <span className="min-w-0 flex-1">{t.conversationCleared}</span>
      <button
        type="button"
        onClick={onUndo}
        className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border border-bg-300 px-2 py-0.5 text-[12px] font-medium text-text-200 hover:bg-bg-200"
      >
        <RotateCcw className="h-3 w-3" />
        {t.undoClear}
      </button>
    </div>
  );
}
