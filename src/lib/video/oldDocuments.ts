import { repairOldReframes } from "./reframe";
import { isTextTemplate } from "./textPresets";
import type { Timeline } from "./timelineSchema";

/** Titles from a template were named after it ("big-title"), in English for everybody: without that name
 *  the timeline shows what they say. */
function dropTemplateNames(tl: Timeline): Timeline {
  if (!tl.compositions.some((c) => c.tracks.some((t) => t.clips.some((k) => k.type === "text" && isTextTemplate(k.name))))) return tl;
  const compositions = tl.compositions.map((comp) => ({
    ...comp,
    tracks: comp.tracks.map((track) => ({
      ...track,
      clips: track.clips.map((clip) => {
        if (clip.type !== "text" || !isTextTemplate(clip.name)) return clip;
        const { name: _template, ...rest } = clip;
        return rest;
      }),
    })),
  }));
  return { ...tl, compositions };
}

/** A document as today's editor would have written it; the very same one when there is nothing old in it. */
export const upToDate = (tl: Timeline): Timeline => dropTemplateNames(repairOldReframes(tl));
