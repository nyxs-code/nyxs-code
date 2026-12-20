import { Replace } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { isMediaClip } from "@/lib/video/replaceClip";
import type { Asset, Clip } from "@/lib/video/timelineSchema";
import { useTimelineStore } from "@/lib/video/timelineStore";
import { Button } from "@/components/ui/button";
import { ClipIcon } from "../ClipIcon";
import { formatDuration } from "../timecode";
import { useAssetThumbnail } from "../useAssetThumbnail";
import { openReplace } from "./replaceActions";

/** The file the selected clip plays, at the top of the inspector, with the button to change it. */
export function ReplaceRow({ clip, asset, workspace, slug }: { clip: Clip; asset: Asset | undefined; workspace: string; slug: string }) {
  const t = useTranslations().videoPanel;
  const thumb = useAssetThumbnail(workspace, slug, clip.type === "audio" ? undefined : asset);
  const locked = useTimelineStore((s) => !!s.timeline?.compositions.find((c) => c.id === s.compositionId)?.tracks.find((tr) => tr.clips.some((c) => c.id === clip.id))?.locked);
  if (!isMediaClip(clip)) return null;
  return (
    <div className="flex items-center gap-[9px] border-b border-bg-300/50 px-3 py-[11px]">
      <span className="relative flex aspect-[16/10] w-12 shrink-0 items-center justify-center overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-200))]">
        {thumb ? <img src={thumb} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" /> : <ClipIcon type={clip.type} className="h-3.5 w-3.5 text-text-400" />}
      </span>
      <span className="min-w-0 flex-1 leading-[1.35]">
        <span className="block truncate text-[12px] font-medium text-text-100">{asset?.name ?? t.clipTypes[clip.type]}</span>
        {asset?.durationInFrames && asset.kind !== "image" ? <span className="block text-[11px] tabular-nums text-text-400">{formatDuration(asset.durationInFrames, asset.fps ?? 30)}</span> : null}
      </span>
      {!locked && (
        <Button
          variant="ghost"
          className="bg-bg-200 px-2.5 text-[12px] text-text-100"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            openReplace(clip.id, r.right - 336, r.bottom + 4);
          }}
        >
          <Replace className="h-3.5 w-3.5 text-text-300" />
          {t.replace}
        </Button>
      )}
    </div>
  );
}
