import { checkExternalChange, getTimelineState, openTimeline } from "@/lib/video/timelineStore";
import { readTimeline, writeTimeline } from "@/lib/video/videoApi";
import { repairTimelineJson } from "./timelineRepair";

/** The document couldn't be put right without guessing: what is wrong with it. */
export class RepairFailed extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(errors.slice(0, 4).join("\n"));
    this.errors = errors;
  }
}

/** Puts right a project's timeline.json on disk (the editor's "Repair" button and the agent's
 *  `project.repair`), then the editor takes it: opened again, or as the outside change it was. */
export async function repairProject(workspace: string, slug: string): Promise<void> {
  const r = repairTimelineJson(await readTimeline(workspace, slug));
  if (!r.ok) throw new RepairFailed(r.errors);
  await writeTimeline(workspace, slug, r.json);
  const { project, status } = getTimelineState();
  if (project?.workspace !== workspace || project.slug !== slug) return;
  if (status === "error") await openTimeline(workspace, slug);
  else await checkExternalChange();
}
