import { AlertTriangle, Loader2, X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { dismissImportError, useReplaceUi } from "./replaceActions";

/** In the timeline's bar: files dropped on it that are still being copied, or why one wasn't. */
export function DropStatus() {
  const t = useTranslations().videoPanel;
  const { importing, error } = useReplaceUi();
  if (importing > 0) {
    return (
      <span role="status" className="ml-2 flex min-w-0 items-center gap-1.5 text-[11.5px] text-text-300">
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
        <span className="truncate">{t.importing.replace("{n}", String(importing))}</span>
      </span>
    );
  }
  if (!error) return null;
  return (
    <span role="alert" className="ml-2 flex min-w-0 items-center gap-1.5 text-[11.5px] text-danger">
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate" data-tooltip={error}>{error}</span>
      <button type="button" onClick={dismissImportError} aria-label={t.dismiss} className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] hover:bg-bg-200">
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}
