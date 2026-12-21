import type { EditorOpening } from "@/components/video/editorOpening";
import type { ThumbUpdates } from "@/components/video/ProjectPicker";
import type { VideoProjectInfo } from "@/lib/video/videoApi";
import type { IdeaId } from "./home/types";

/** The window's pages, in the sidebar's order. */
export const VIDEO_PAGES = ["home", "videos", "templates", "library", "channel"] as const;
export type VideoPage = (typeof VIDEO_PAGES)[number];

export interface NewProject {
  /** Shown while it's made; an unnamed one gets the usual name. */
  name?: string;
  /** Makes it; without it, an empty one in the start's format and length. */
  make?: (workspace: string) => Promise<VideoProjectInfo>;
  opening?: EditorOpening;
}

/** What a page of the window can do and see: the only prop each one gets. */
export interface PageHost {
  workspace: string | null;
  /** The folder's projects, the last edited first; null until they're listed. */
  projects: VideoProjectInfo[] | null;
  thumbs: ThumbUpdates;
  openProject: (slug: string, opening?: EditorOpening) => void;
  /** Makes a project and opens it. Without a folder it asks for one first. */
  newProject: (o?: NewProject) => void;
  /** Goes to the start with the idea's request written in the composer. */
  startIdea: (id: IdeaId) => void;
  goTo: (page: VideoPage) => void;
}
