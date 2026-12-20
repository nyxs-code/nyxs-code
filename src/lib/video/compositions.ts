import type { Clip, Composition, Timeline } from "./timelineSchema";
import { subscribeTimeline, getTimelineState, setComposition } from "./timelineStore";

/** The project's compositions as a whole: renaming one and taking one out. */

/** A composition with another name. What was named after it (its clips, a title that says it) follows,
 *  unless the user had already called it something else. What it's exported as comes from this name. */
export function renameComposition(tl: Timeline, id: string, name: string): Timeline {
  const next = name.trim();
  const comp = tl.compositions.find((c) => c.id === id);
  if (!comp || !next || next === comp.name) return tl;
  const was = comp.name;
  const follow = (clip: Clip): Clip => {
    const named = clip.name === was ? { ...clip, name: next } : clip;
    return named.type === "text" && named.text === was ? { ...named, text: next } : named;
  };
  const renamed: Composition = { ...comp, name: next, tracks: comp.tracks.map((t) => ({ ...t, clips: t.clips.map(follow) })) };
  return { ...tl, compositions: tl.compositions.map((c) => (c.id === id ? renamed : c)) };
}

/** The other composition that plays this one inside it (a scene given its id), if any. */
export function compositionUser(tl: Timeline, id: string): Composition | null {
  const names = (v: unknown): boolean => v === id || (typeof v === "object" && v !== null && Object.values(v).some(names));
  return tl.compositions.find((c) => c.id !== id && c.tracks.some((t) => t.clips.some((clip) => clip.type === "scene" && names(clip.props)))) ?? null;
}

/** Why a composition can't go, or null. */
export function removalProblem(tl: Timeline, id: string): "missing" | "only" | "used" | null {
  if (!tl.compositions.some((c) => c.id === id)) return "missing";
  if (tl.compositions.length < 2) return "only";
  return compositionUser(tl, id) ? "used" : null;
}

/** The document without a composition. Its media stays in the project. */
export function removeComposition(tl: Timeline, id: string): Timeline {
  return removalProblem(tl, id) ? tl : { ...tl, compositions: tl.compositions.filter((c) => c.id !== id) };
}

/** The one that was on screen when it was removed, to be shown again if an undo brings it back. */
let removed: { project: string; id: string } | null = null;
let watching = false;

const projectKey = () => {
  const p = getTimelineState().project;
  return p ? `${p.workspace}|${p.slug}` : "";
};

/** After removing the composition on screen: the project's first one shows, and undoing shows it again. */
export function showAfterRemoval(id: string): void {
  removed = { project: projectKey(), id };
  if (watching) return;
  watching = true;
  let gone = false;
  const stop = subscribeTimeline(() => {
    const now = getTimelineState();
    const is = removed && projectKey() === removed.project && now.timeline?.compositions.some((c) => c.id === removed!.id);
    if (!removed || projectKey() !== removed.project) {
      removed = null;
      watching = false;
      stop();
    } else if (!is) gone = true;
    else if (gone) {
      const back = removed.id;
      removed = null;
      watching = false;
      stop();
      setComposition(back);
    }
  });
}
