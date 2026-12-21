import { markPlace } from "@/lib/video/marksStore";
import { useTimelineStore } from "@/lib/video/timelineStore";

/** Where a mark drawn now belongs: the open composition. Empty with none, or while an old version is looked at,
 *  whose clips aren't the project's. */
export const useMarkPlace = (): string => useTimelineStore((s) => (s.project && s.compositionId && !s.viewing ? markPlace(s.project.workspace, s.project.slug, s.compositionId) : ""));
