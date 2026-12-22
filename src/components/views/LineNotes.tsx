import { useState } from "react";
import { MessageSquare } from "lucide-react";
import { CommentButton, CommentCard } from "@/components/diff/DiffComments";
import { useTranslations } from "@/lib/i18n";
import type { DiffComment } from "@/lib/diffComments";

/** A line's comments in the Files panel: the "+" beside its number while it's hovered, or a mark that
 *  opens the ones it has. They show over the lines below, not between them: the text box lies on
 *  the code, and a gap in it would leave the two out of step. */
export function LineNotes({ workspace, notes, hovered, onAdd }: { workspace: string; notes: DiffComment[] | undefined; hovered: boolean; onAdd: () => void }) {
  const t = useTranslations().diffComments;
  const [open, setOpen] = useState(false);
  const count = notes?.length ?? 0;
  const writing = notes?.some((c) => c.editing) ?? false;
  return (
    <>
      <span className="absolute right-full top-0 h-full w-12">
        {count ? (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open || writing}
            aria-label={count === 1 ? t.countOne : t.count.replace("{n}", String(count))}
            className="absolute left-0.5 top-0.5 z-[1] flex h-4 w-4 items-center justify-center rounded-[4px] text-accent hover:bg-bg-200"
          >
            <MessageSquare className="h-3 w-3" />
          </button>
        ) : (
          <CommentButton onClick={onAdd} shown={hovered} />
        )}
      </span>
      {count > 0 && (open || writing) && (
        <div className="absolute left-0 right-0 top-full z-10 whitespace-normal rounded-[8px] bg-bg-0 font-sans shadow-lg">
          {notes!.map((c) => <CommentCard key={c.id} comment={c} workspace={workspace} />)}
        </div>
      )}
    </>
  );
}
