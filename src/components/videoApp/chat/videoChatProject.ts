import type { Chat, VideoProjectRef } from "@/lib/chatStore";
import type { PermissionMode } from "@/lib/configSchema";
import { getVideoSettings } from "@/lib/video/videoSettings";

/** A video project as its chat names it to the agent. */
export interface VideoChatProject extends VideoProjectRef {
  name: string;
  /** The project's own folder. */
  path: string;
}

/** What the start screen asked for, said to the agent with the first message. */
export interface VideoStart {
  format?: string;
  duration?: number;
}

export const sameProject = (a: VideoProjectRef | undefined, b: VideoProjectRef): boolean => !!a && a.slug === b.slug && a.workspace === b.workspace;

/** The mode a chat's turns run in: the one of Settings, "skip" unless the user chose another. A
 *  chat's own only takes it out of plan mode, once its plan is approved. */
export function videoChatMode(chat: Pick<Chat, "permissionMode"> | undefined): PermissionMode {
  const chosen = getVideoSettings().permissionMode;
  return chosen === "plan" ? (chat?.permissionMode ?? chosen) : chosen;
}

/** The model's text with a note on the video the chat is about, so the agent knows what it edits. */
export function withProjectNote(modelText: string, project: VideoChatProject, start?: VideoStart): string {
  const asked = [
    start?.format ? `format ${start.format}` : "",
    start?.duration ? `about ${start.duration} seconds long` : "",
  ].filter(Boolean);
  const note = [
    `The video open in the editor is "${project.name}" (slug ${project.slug}, folder ${project.path}): this chat is about it, and the video tools work on it.`,
    asked.length ? `The user asked for a video ${asked.join(", ")}.` : "",
  ].filter(Boolean).join(" ");
  return `${modelText}\n\n<system-reminder>\n${note}\n</system-reminder>`;
}
