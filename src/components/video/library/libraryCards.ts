import { getLanguage, getTranslations } from "@/lib/i18n";
import { addClip } from "@/lib/video/agentEdits";
import type { CaptionStyleId } from "@/lib/video/captionStyles";
import { takesColor, type ColorStyle } from "@/lib/video/colorPresets";
import { modelScene, writeModelScene } from "@/lib/video/modelScene";
import { takesMotion, type MotionPreset } from "@/lib/video/motionPresets";
import { canMove } from "@/lib/video/motionEdits";
import type { SfxKind } from "@/lib/video/sfxTool";
import type { TextAnimationId } from "@/lib/video/textMotions";
import type { TextTemplate } from "@/lib/video/textPresets";
import { clipEnd, type Clip, type Composition } from "@/lib/video/timelineSchema";
import { getPlayhead, getTimelineState, timelineActions } from "@/lib/video/timelineStore";
import { listProjects, type MusicMood } from "@/lib/video/videoApi";
import { applyCaptionStyle } from "./captionActions";
import { applyColor } from "./colorActions";
import { applyMotion } from "./motionActions";
import { applyMove, applyTextAnimation } from "./moveActions";
import type { MoveCard, MoveSide } from "./moveCards";
import { openLibrary } from "./openLibrary";
import { dropSound } from "./soundActions";
import { addTextTemplate } from "./textActions";
import { applyTransition, takesTransition } from "./transitionActions";

/** A card of the library, wherever it's shown: the editor's tabs or Nyxs Video's Library page. */
export type LibraryCard =
  | { type: "music"; id: MusicMood }
  | { type: "effect"; id: SfxKind }
  | { type: "text"; id: TextTemplate }
  | { type: "captions"; id: CaptionStyleId }
  | { type: "transition"; id: string }
  | { type: "motion"; id: MotionPreset }
  /** A way in, a loop or a way out. */
  | { type: "move"; id: `${MoveSide}:${MoveCard}` }
  | { type: "text-motion"; id: TextAnimationId }
  | { type: "color"; id: ColorStyle }
  | { type: "model"; id: string; name: string; use: string };

/** These go on a clip: an empty video has nothing for them. */
export const needsFootage = (card: LibraryCard) => card.type === "captions" || card.type === "transition" || card.type === "motion" || card.type === "move" || card.type === "color";

/**
 * The clip a card goes on when nobody pointed at one: the selected one, else the topmost under the
 * playhead, else the first of the video. Locked tracks are left out.
 */
export function cardClip(comp: Composition, takes: (clip: Clip) => boolean, playhead: number, selected: readonly string[]): Clip | undefined {
  const clips = comp.tracks.filter((t) => !t.locked).flatMap((t) => t.clips.filter(takes));
  return (
    clips.find((c) => selected.includes(c.id)) ??
    clips.filter((c) => c.from <= playhead && playhead < clipEnd(c)).at(-1) ??
    clips.reduce<Clip | undefined>((first, c) => (!first || c.from < first.from ? c : first), undefined)
  );
}

/** The clip coming in at the cut nearest to the playhead; without any cut, the first clip. */
export function transitionClip(comp: Composition, playhead: number, selected: readonly string[]): Clip | undefined {
  const tracks = comp.tracks.filter((t) => !t.locked).map((t) => t.clips.filter(takesTransition));
  const picked = tracks.flat().find((c) => selected.includes(c.id));
  if (picked) return picked;
  const cuts = tracks.flatMap((clips) => clips.filter((c) => clips.some((before) => clipEnd(before) === c.from)));
  const near = cuts.reduce<Clip | undefined>((best, c) => (!best || Math.abs(c.from - playhead) < Math.abs(best.from - playhead) ? c : best), undefined);
  return near ?? cardClip(comp, takesTransition, playhead, selected);
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function addModel(card: Extract<LibraryCard, { type: "model" }>): Promise<void> {
  const { project } = getTimelineState();
  if (!project) return;
  const found = (await listProjects(project.workspace)).find((p) => p.slug === project.slug);
  const scene = modelScene(card);
  await writeModelScene(found?.path ?? `${project.workspace}/videos/${project.slug}`, scene);
  // Writing takes a moment: another project may be the open one now.
  const now = getTimelineState().project;
  if (now?.workspace !== project.workspace || now.slug !== project.slug) return;
  let placed: string[] = [];
  timelineActions.apply((tl, compId) => {
    const r = addClip(tl, compId, { clip: { type: "scene", file: scene.file, exportName: scene.exportName, props: {}, name: scene.name } }, getPlayhead());
    placed = r.select ?? [];
    return r.timeline;
  });
  timelineActions.select(placed);
}

/**
 * Puts a card in the open project, as the editor's own card does with a double click, and leaves its
 * tab open: it's where what went wrong is said, and where the user tries another one.
 */
export async function applyLibraryCard(card: LibraryCard): Promise<void> {
  const s = getTimelineState();
  const comp = s.timeline?.compositions.find((c) => c.id === s.compositionId);
  if (!comp) return;
  const { clipIds } = s.selection;
  const on = (clip: Clip | undefined): string[] => {
    if (clip) timelineActions.select([clip.id]);
    return clip ? [clip.id] : [];
  };
  switch (card.type) {
    case "music":
      openLibrary("sounds");
      return dropSound({ type: "music", mood: card.id }, 0, errText);
    case "effect":
      openLibrary("sounds");
      return dropSound({ type: "sfx", kind: card.id }, getPlayhead(), errText);
    case "text":
      openLibrary("text", { text: "templates" });
      addTextTemplate(card.id, getTranslations(getLanguage()).videoLibrary.textSamples[card.id]);
      return;
    case "captions": {
      openLibrary("captions");
      // Captions that are there change their style: only a video without them is transcribed.
      const there = cardClip(comp, (c) => c.type === "captions", getPlayhead(), clipIds);
      await applyCaptionStyle(card.id, there?.id);
      return;
    }
    case "transition":
      openLibrary("transitions");
      applyTransition(card.id, on(transitionClip(comp, getPlayhead(), clipIds)));
      return;
    case "move": {
      const [side, move] = card.id.split(":") as [MoveSide, MoveCard];
      openLibrary("motion", { motion: "moves", side });
      applyMove(side, move, on(cardClip(comp, canMove, getPlayhead(), clipIds)));
      return;
    }
    case "text-motion": {
      openLibrary("text", { text: "motions" });
      // It goes on a text: a video without any gets a title to see it on.
      const isText = (c: Clip) => c.type === "text";
      if (!comp.tracks.some((t) => !t.locked && t.clips.some(isText))) addTextTemplate("big-title", getTranslations(getLanguage()).videoLibrary.textSamples["big-title"]);
      const now = getTimelineState();
      const there = now.timeline?.compositions.find((c) => c.id === now.compositionId);
      if (there) applyTextAnimation(card.id, on(cardClip(there, isText, getPlayhead(), now.selection.clipIds)));
      return;
    }
    case "motion":
      openLibrary("motion", { motion: "camera" });
      applyMotion(card.id, on(cardClip(comp, (c) => takesMotion(c) && c.type !== "text", getPlayhead(), clipIds) ?? cardClip(comp, takesMotion, getPlayhead(), clipIds)));
      return;
    case "color":
      openLibrary("color");
      applyColor(card.id, on(cardClip(comp, takesColor, getPlayhead(), clipIds)));
      return;
    case "model":
      return addModel(card);
  }
}
