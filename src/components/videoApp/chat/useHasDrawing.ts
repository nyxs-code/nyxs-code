import { useMarkPlace } from "@/components/video/marks/useMarkPlace";
import { useMarks } from "@/lib/video/marksStore";

/** Whether there is something drawn on the open video that goes with the next message. */
export const useHasDrawing = (): boolean => useMarks(useMarkPlace()).length > 0;
