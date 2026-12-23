import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { useAppearance } from "@/lib/appearance";
import { CLEARED_NOTICE_MS, useClearHistory } from "@/lib/clearedChats";
import { useTranslations } from "@/lib/i18n";
import { useLasted } from "@/lib/useLasted";
import { cn } from "@/lib/utils";

/** In a chat with no messages because of `/clear`: brings them back. It leaves by itself after a
 *  while, unless Settings keeps popups on screen; the session's menu still has the undo. */
export function ClearedNotice({ chatId, workspace, onUndo }: { chatId: string; workspace?: string | null; onUndo: () => void }) {
  const t = useTranslations().chatUi;
  const { undo } = useClearHistory(chatId, workspace);
  const keep = useAppearance().keepPopups;
  // It doesn't leave from under the pointer on its way to "Undo".
  const [over, setOver] = useState(false);
  const gone = useLasted(undo && !keep && !over ? chatId : null, CLEARED_NOTICE_MS);
  if (!undo) return null;
  return (
    <div
      role="status"
      inert={gone}
      onPointerEnter={() => setOver(true)}
      onPointerLeave={() => setOver(false)}
      className={cn(
        "mt-2 flex items-center gap-2 rounded-[8px] bg-bg-100 px-3 py-1.5 text-[13px] text-text-400 transition-[opacity,visibility] duration-500",
        gone && "invisible opacity-0",
      )}
    >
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
