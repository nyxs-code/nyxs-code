import { TextSelect } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { clearInspectorFocus, clipTabs, setInspectorTab, useInspectorTab, type ClipTab } from "@/lib/video/inspectorFocus";
import { locateClip } from "@/lib/video/timelineOps";
import { useTimelineStore } from "@/lib/video/timelineStore";
import { Inspector } from "./Inspector";
import { TranscriptPanel } from "./TranscriptPanel";

/** The editor's right column: the selected clip's parts in tabs, or the video's own settings with
 *  nothing selected; and the transcript, to edit the video as text. */
export function InspectorColumn({ workspace, slug }: { workspace: string; slug: string }) {
  const t = useTranslations().videoPanel;
  const tab = useInspectorTab();
  const comp = useTimelineStore((s) => s.timeline?.compositions.find((c) => c.id === s.compositionId) ?? null);
  const clipIds = useTimelineStore((s) => s.selection.clipIds);
  const clip = comp && clipIds.length === 1 ? locateClip(comp, clipIds[0])?.clip ?? null : null;
  const ids: ClipTab[] = clip ? clipTabs(clip.type) : ["look"];
  const transcript = tab === "transcript";
  const shown: ClipTab = !transcript && ids.includes(tab) ? tab : ids[0];
  const label = (id: ClipTab) => {
    if (!clip) return t.tabProject;
    if (id === "audio") return t.audio;
    if (id === "timing") return clip.type === "video" ? t.tabSpeed : t.timing;
    if (id === "animate") return t.tabAnimate;
    return t.clipTypes[clip.type];
  };
  const tabClass = (on: boolean) =>
    cn("flex h-7 items-center justify-center rounded-[6px] text-[12px] font-medium transition-colors", on ? "bg-bg-200 text-text-100" : "text-text-300 hover:text-text-100");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="tablist" aria-label={t.inspector} className="flex h-11 shrink-0 items-center gap-0.5 border-b border-bg-300/50 px-2">
        {ids.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={!transcript && shown === id}
            onClick={() => {
              clearInspectorFocus();
              setInspectorTab(id);
            }}
            className={cn(tabClass(!transcript && shown === id), "min-w-0 flex-auto px-[5px]")}
          >
            <span className="truncate">{label(id)}</span>
          </button>
        ))}
        <button
          type="button"
          role="tab"
          aria-selected={transcript}
          aria-label={t.inspectorTabTranscript}
          data-tooltip={t.inspectorTabTranscript}
          onClick={() => setInspectorTab("transcript")}
          className={cn(tabClass(transcript), "w-7 shrink-0")}
        >
          <TextSelect className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1">
        {!transcript ? <Inspector workspace={workspace} slug={slug} /> : comp && <TranscriptPanel workspace={workspace} slug={slug} comp={comp} />}
      </div>
    </div>
  );
}
