import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { useLightCopy, videoAt } from "@/lib/video/lightCopies";
import type { Composition } from "@/lib/video/timelineSchema";
import { usePlayhead, useTimelineStore } from "@/lib/video/timelineStore";

/** Shorter than this, a wait isn't seen: every jump has one. */
const SEEN_MS = 400;

/** Says, while a video plays, that its picture isn't there yet, and that the light copy that will play well is on its
 *  way: a heavy original stops for seconds, and nothing said why. */
export function LoadingNotice({ comp, loading }: { comp: Composition | null; loading: boolean }) {
  const t = useTranslations().videoPanel;
  const project = useTimelineStore((s) => s.project);
  const assetId = videoAt(comp, usePlayhead());
  const copy = useLightCopy(project?.workspace ?? "", project?.slug ?? "", assetId ?? "");
  const [seen, setSeen] = useState(false);
  if (!loading && seen) setSeen(false);
  useEffect(() => {
    if (!loading) return;
    const id = setTimeout(() => setSeen(true), SEEN_MS);
    return () => clearTimeout(id);
  }, [loading]);
  const waits = loading && seen;
  const making = copy?.state === "making" ? t.playerCopyMaking.replace("{percent}", String(Math.round(copy.progress * 100))) : null;
  const then = making ?? (waits && copy?.state === "waiting" ? t.playerCopyQueued : null);
  if (!waits && !then) return null;
  return (
    <div role="status" className="pointer-events-none absolute bottom-2 left-2 flex max-w-[calc(100%-16px)] items-center gap-1.5 rounded-[6px] bg-black/55 px-2 py-1 text-[11px] text-white/85">
      {waits && <Loader2 className="h-3 w-3 shrink-0 animate-spin" />}
      <span className="min-w-0 truncate tabular-nums">{[waits ? t.playerLoading : null, then].filter(Boolean).join(" ")}</span>
    </div>
  );
}
