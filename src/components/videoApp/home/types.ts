import type { AttachedFile, PastedSnippet } from "@/components/ui/chat-input/types";
import type { FormatId } from "@/components/video/formats";
import type { ThumbUpdates } from "@/components/video/ProjectPicker";
import type { EffortLevel } from "@/lib/effort";
import type { VideoProjectInfo } from "@/lib/video/videoApi";

/** The six ideas the start offers to begin with. */
export type IdeaId = "social" | "tutorial" | "podcast" | "product" | "memories" | "class";

/** A video started without asking the agent: an empty one in the chosen format, or one made from
 *  a video file the user already has. */
export type NewVideoSpec = { from: "blank"; format: FormatId; duration: number } | { from: "existing" };

/** What goes with a request typed in the start's composer. */
export interface AskOptions {
  format: FormatId;
  /** The length asked for, in seconds. */
  duration: number;
  model: string;
  effort: EffortLevel;
  files: AttachedFile[];
  pastedContent: PastedSnippet[];
}

/** The folder's projects as someone else already lists them (the Video view), so the start doesn't
 *  list them a second time. */
export interface HomeLibrary {
  projects: VideoProjectInfo[] | null;
  loading: boolean;
  error: string | null;
  thumbs: ThumbUpdates;
  refresh: () => Promise<void>;
}
