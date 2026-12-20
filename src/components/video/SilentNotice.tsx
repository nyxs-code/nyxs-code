import { VolumeX, X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { tellNoMore, unreadableText, useUnreadableWatch, useUntold } from "@/lib/video/soundFormat";

/** Over the editor, when a file comes in with a sound that can't be read: it stays, without it. */
export function SilentNotice({ workspace, slug }: { workspace: string; slug: string }) {
  const t = useTranslations().videoPanel;
  useUnreadableWatch(workspace, slug);
  const files = useUntold(workspace, slug);
  if (!files.length) return null;
  return (
    <div role="status" className="flex shrink-0 items-start gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5">
      <VolumeX className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
      <p className="min-w-0 flex-1 break-words text-[11.5px] leading-snug text-text-200">
        {unreadableText(files, t)} {t.soundUnreadableHint}
      </p>
      <button type="button" onClick={() => tellNoMore(workspace, slug, files)} aria-label={t.dismiss} className="rounded-[6px] p-0.5 text-text-400 hover:bg-bg-200 hover:text-text-100">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
