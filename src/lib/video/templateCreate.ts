/** Saving a video as a template and making a video from one: the same steps for the Video view and
 *  for the agent. */
import { applySounds, improveSounds, isSoundClip } from "./clipSound";
import { soundDownloadAccepted } from "./soundSources";
import { fillTemplate, holdEnd, templateContent } from "./templates";
import { validateTimeline, type Asset, type Timeline } from "./timelineSchema";
import { serializeTimeline } from "./timelineStore";
import { assetFrame, createFromTemplate, importMedia, readTimeline, saveTemplate, templateTimeline, writeTimeline, type TemplateInfo, type VideoProjectInfo } from "./videoApi";

function parse(text: string): Timeline {
  const r = validateTimeline(JSON.parse(text));
  if (!r.ok) throw new Error(r.errors.slice(0, 3).join("\n"));
  return r.timeline;
}

export interface TemplateMarks {
  name: string;
  /** Ids of the files and keys of the texts that change in each video. */
  slots: Iterable<string>;
  texts: Iterable<string>;
  /** The template it takes the place of. */
  replaces?: string;
}

/** Keeps the project, as it is on disk, as a template. */
export async function saveAsTemplate(workspace: string, slug: string, marks: TemplateMarks): Promise<TemplateInfo> {
  const content = templateContent(parse(await readTimeline(workspace, slug)), marks.slots, marks.texts);
  return saveTemplate(workspace, slug, { ...content, name: marks.name, replaces: marks.replaces ?? null });
}

export interface TemplateFill {
  name: string;
  /** The path of the file for each slot; one left out shows its example. */
  files: Readonly<Record<string, string>>;
  texts?: Readonly<Record<string, string>>;
}

/** What to tell about a video just made from a template. */
export interface MadeFromTemplate {
  project: VideoProjectInfo;
  /** Names of the template's own files that were lost. */
  missing: string[];
  /** Files that couldn't be brought in, with why. Their places show the example. */
  failed: { slot: string; path: string; error: string }[];
  /** Places left with the example picture, or (a sound) empty. */
  unfilled: string[];
  /** Areas covered on the template's footage, to check on the new one. */
  covers: number;
}

/**
 * Makes the video. It exists from the first step and each one after leaves it whole, so stopping
 * halfway leaves a video with examples in it, never a broken one.
 */
export async function makeFromTemplate(workspace: string, template: TemplateInfo, fill: TemplateFill, onStep?: (done: number, total: number) => void): Promise<MadeFromTemplate> {
  const doc = named(parse(await templateTimeline(template.id)), fill.name);
  const empty: Record<string, Asset | null> = Object.fromEntries(template.slots.map((s) => [s.id, null]));
  const lost = template.missing.map((f) => f.src);
  const { project, missing } = await createFromTemplate(workspace, template.id, fill.name, fillTemplate(doc, empty, fill.texts, lost).timeline);
  const { slug } = project;
  const save = async (tl: Timeline) => {
    const checked = validateTimeline(tl);
    if (!checked.ok) throw new Error(checked.errors.slice(0, 3).join("\n"));
    await writeTimeline(workspace, slug, serializeTimeline(tl));
  };

  // One by one: what is wrong with a file is only its own place's problem.
  const fills = { ...empty };
  const failed: MadeFromTemplate["failed"] = [];
  const unfilled: string[] = [];
  let done = 0;
  for (const { id } of template.slots) {
    const path = fill.files[id];
    if (path) {
      try {
        [fills[id]] = await importMedia(workspace, slug, [path]);
      } catch (e) {
        failed.push({ slot: id, path, error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (!fills[id]) {
      unfilled.push(id);
      const example = template.examples[id];
      fills[id] = example ? await importMedia(workspace, slug, [example]).then(([a]) => a ?? null, () => null) : null;
    }
    onStep?.(++done, template.slots.length);
  }
  const filled = fillTemplate(doc, fills, fill.texts, missing.map((f) => f.src));
  let tl = filled.timeline;
  await save(tl);

  for (const held of filled.holds) {
    try {
      const [still] = await importMedia(workspace, slug, [await assetFrame(workspace, slug, held.assetId, held.secs)]);
      if (still) tl = holdEnd(tl, held, still);
    } catch {
      // Without that picture the place is empty for a moment, as when a clip is replaced by a shorter one.
    }
  }
  if (filled.holds.length) await save(tl);
  for (const comp of tl.compositions) {
    const ids = new Set(filled.leveled.filter((l) => l.compositionId === comp.id).map((l) => l.clipId));
    const clips = comp.tracks.flatMap((t) => t.clips).filter(isSoundClip).filter((c) => ids.has(c.id));
    if (!clips.length) continue;
    try {
      tl = applySounds(tl, comp.id, await improveSounds(workspace, slug, clips, comp.fps, { level: true }, { download: soundDownloadAccepted() }));
      await save(tl);
    } catch {
      // They play at their own volume: the sound section says so and levels them when asked.
    }
  }
  return { project, missing: missing.map((f) => f.name), failed, unfilled, covers: filled.covers };
}

/** The template's first composition takes the video's name, as a new video's does. */
const named = (tl: Timeline, name: string): Timeline => ({ ...tl, compositions: tl.compositions.map((c, i) => (i === 0 ? { ...c, name: name.trim() || c.name } : c)) });
