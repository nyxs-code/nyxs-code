import type { AttachedFile, PastedSnippet } from "@/components/ui/chat-input/types";
import type { FormatId } from "@/components/video/formats";
import type { EffortLevel } from "@/lib/effort";

/** The six ideas the start offers to begin with. */
export type IdeaId = "social" | "tutorial" | "podcast" | "product" | "memories" | "class";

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
