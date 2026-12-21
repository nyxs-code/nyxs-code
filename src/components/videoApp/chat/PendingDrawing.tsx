import { useMemo } from "react";
import { useMarkPlace } from "@/components/video/marks/useMarkPlace";
import { VideoSelectionChip } from "@/components/video/VideoSelectionChip";
import type { VideoSelection } from "@/lib/video/editorSelection";
import { sentMarks } from "@/lib/video/marksSend";
import { clearMarks, useBackdrops, useMarks } from "@/lib/video/marksStore";
import { useComposition, useTimelineStore } from "@/lib/video/timelineStore";

/** What is drawn over the video, in the message box until it's sent. Taking it off cleans the video too. */
export function PendingDrawing() {
  const marks = useMarks(useMarkPlace());
  const backdrops = useBackdrops();
  const comp = useComposition();
  const slug = useTimelineStore((s) => s.project?.slug ?? "");
  const selection = useMemo((): VideoSelection | null => {
    if (!comp || !marks.length) return null;
    const frames = [...new Set(marks.map((m) => m.frame))];
    return {
      slug,
      compositionId: comp.id,
      fps: comp.fps,
      clips: [],
      playhead: marks[0].frame,
      inPoint: null,
      outPoint: null,
      drawing: {
        width: comp.width,
        height: comp.height,
        marks: sentMarks(marks, comp),
        pictures: frames.flatMap((frame) => {
          const b = backdrops.get(frame);
          return b ? [{ frame, width: b.width, height: b.height, dataUrl: b.src, view: b.view, marks: marks.flatMap((m, i) => (m.frame === frame ? [i + 1] : [])) }] : [];
        }),
      },
    };
  }, [marks, backdrops, comp, slug]);
  return selection && <VideoSelectionChip selection={selection} onRemove={clearMarks} />;
}
