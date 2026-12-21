import { useSyncExternalStore } from "react";
import { makeFromTemplate, type MadeFromTemplate, type TemplateFill } from "@/lib/video/templateCreate";
import type { TemplateInfo, VideoProjectInfo } from "@/lib/video/videoApi";

/** The last video made from a template, while there is something to say about it. */
let made: (MadeFromTemplate & { workspace: string }) | null = null;
const listeners = new Set<() => void>();
const set = (next: typeof made) => {
  made = next;
  for (const l of [...listeners]) l();
};

/** A place left empty on purpose isn't news; a lost file, one that failed or a
 *  covered area to check is. */
export function tellMade(workspace: string, result: MadeFromTemplate): void {
  set(result.missing.length || result.failed.length || result.covers ? { ...result, workspace } : null);
}
/** Makes the video, and leaves what there is to say about it for the editor to show. */
export async function makeAndTell(workspace: string, template: TemplateInfo, fill: TemplateFill): Promise<VideoProjectInfo> {
  const result = await makeFromTemplate(workspace, template, fill);
  tellMade(workspace, result);
  return result.project;
}

export const dismissMade = () => set(null);

export function useMadeNotice(workspace: string, slug: string): MadeFromTemplate | null {
  const now = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => made,
    () => null,
  );
  return now && now.workspace === workspace && now.project.slug === slug ? now : null;
}
