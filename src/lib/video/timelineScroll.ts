// Where the timeline on screen is scrolled to, for the agent: it can put a moment in sight, as the user's
// wheel does, and know which frames they see. The timeline registers itself.

export interface TimelineScroll {
  /** Brings a frame near the left of what shows. */
  to(frame: number): void;
  /** The first and last frame in sight. */
  shown(): [number, number];
}

let scroll: TimelineScroll | null = null;

export function registerTimelineScroll(next: TimelineScroll): () => void {
  scroll = next;
  return () => {
    if (scroll === next) scroll = null;
  };
}

export const timelineScroll = (): TimelineScroll | null => scroll;
