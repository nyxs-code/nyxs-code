import { AlertTriangle, X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { dismissMade, useMadeNotice } from "./madeStore";

/** Over a video just made from a template: what it was made without. */
export function MadeNotice({ workspace, slug }: { workspace: string; slug: string }) {
  const t = useTranslations().videoPanel;
  const made = useMadeNotice(workspace, slug);
  if (!made) return null;
  return (
    <div role="status" className="flex shrink-0 items-start gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
      <div className="min-w-0 flex-1 space-y-0.5 text-[11.5px] leading-snug text-text-200">
        {made.missing.length > 0 && <p className="break-words">{t.tplMadeWithout.replace("{names}", made.missing.join(", "))}</p>}
        {made.failed.length > 0 && <p className="break-words">{t.tplMadeFailed.replace("{names}", made.failed.map((f) => f.path.replace(/^.*[\\/]/, "")).join(", "))}</p>}
        {made.covers > 0 && <p className="break-words">{t.replaceCovers} {t.replaceCoversHint}</p>}
      </div>
      <button type="button" onClick={dismissMade} aria-label={t.dismiss} className="rounded-[6px] p-0.5 text-text-400 hover:bg-bg-200 hover:text-text-100">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
