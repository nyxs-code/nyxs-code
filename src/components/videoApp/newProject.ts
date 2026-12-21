import { FORMATS, type FormatId } from "@/components/video/formats";
import type { VideoPreset } from "@/lib/video/videoApi";

/** The frame rate a project started from the start page gets, as the new-video dialog's default. */
export const START_FPS = 30;

const NAME_MAX = 40;

/** A project's name from what the user asked for: its first line, cut at a word within 40
 *  characters, without the punctuation it ended on. Empty when there are no words. */
export function projectNameFrom(text: string): string {
  const line = (text.split(/\r?\n/).find((l) => l.trim()) ?? "").replace(/\s+/g, " ").trim();
  if (line.length <= NAME_MAX) return line.replace(/[\s.,;:!?¿¡…]+$/u, "");
  const cut = line.slice(0, NAME_MAX + 1);
  const space = cut.lastIndexOf(" ");
  return (space > NAME_MAX / 2 ? cut.slice(0, space) : line.slice(0, NAME_MAX)).replace(/[\s.,;:!?¿¡…]+$/u, "");
}

/** The size, frame rate and length of a new project in `format`, `seconds` long. */
export function presetFor(format: FormatId, seconds: number): VideoPreset {
  const f = FORMATS.find((x) => x.id === format) ?? FORMATS[0];
  return { width: f.width, height: f.height, fps: START_FPS, durationInFrames: Math.max(1, Math.round(seconds * START_FPS)) };
}

/** A file's name without its folder and extension. */
export function nameOfFile(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  return name.replace(/\.[^.]+$/, "") || name;
}

const MEDIA_RE = /\.(mp4|mov|webm|mkv|avi|m4v|mp3|wav|m4a|aac|ogg|flac|png|jpe?g|gif|webp)$/i;

/** A file a video can be made from (a clip, a song, a photo), not a document to read. */
export function isMediaFile(file: File): boolean {
  return /^(video|audio|image)\//.test(file.type) || MEDIA_RE.test(file.name);
}
