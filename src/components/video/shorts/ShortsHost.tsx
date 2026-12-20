import { AlertTriangle, Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n";
import { ShortsDialog } from "./ShortsDialog";
import { dismissShortsNotice, followShortsNotice, useShorts } from "./shortsActions";

/** Where the editor draws "Make shorts…" and what it has to say once it's closed: the shorts made, or
 *  moments found while the user was at something else. */
export function ShortsHost({ workspace, slug, visible }: { workspace: string; slug: string; visible: boolean }) {
  const t = useTranslations().videoPanel;
  const { notice, open, sessions } = useShorts();
  if (!visible) return null;
  const here = open ? sessions[open] : null;
  const mine = notice && notice.workspace === workspace && notice.slug === slug ? notice : null;
  return (
    <>
      {here?.workspace === workspace && here.slug === slug && <ShortsDialog />}
      {mine && !open && (
        <div role={mine.kind === "failed" ? "alert" : "status"} data-webview-hole className="absolute left-1/2 top-14 z-40 flex w-[min(440px,calc(100%-16px))] -translate-x-1/2 items-center gap-2 rounded-[8px] border border-bg-300 bg-bg-100 py-2 pl-3 pr-2 text-[12.5px] text-text-200 shadow-xl">
          {mine.kind === "failed" ? <AlertTriangle className="h-4 w-4 shrink-0 text-danger" /> : <Check className="h-4 w-4 shrink-0 text-success" />}
          <span className="min-w-0 flex-1 leading-snug">{mine.kind === "made" ? (mine.count === 1 ? t.shortsMadeOne : t.shortsMade.replace("{n}", String(mine.count))) : mine.text}</span>
          <Button variant="ghost" className="bg-bg-200 px-2.5 text-[12.5px] text-text-100" onClick={followShortsNotice}>
            {mine.kind === "made" ? (mine.count === 1 ? t.shortsOpenIt : t.shortsOpenFirst) : t.shortsSee}
          </Button>
          <button type="button" onClick={dismissShortsNotice} aria-label={t.dismiss} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-text-300 hover:bg-bg-200 hover:text-text-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </>
  );
}
