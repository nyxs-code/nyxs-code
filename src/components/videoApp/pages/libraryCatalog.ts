import type { LibraryCard } from "@/components/video/library/libraryCards";
import { MOVE_CARDS, moveName, textAnimationName } from "@/components/video/library/moveCards";
import type { Translations } from "@/lib/i18n";
import type { AssetLine } from "@/lib/video/assetLibraryTool";
import { CAPTION_STYLE_LABEL_KEY, CAPTION_STYLES } from "@/lib/video/captionStyles";
import { COLOR_STYLES } from "@/lib/video/colorPresets";
import { MOTION_PRESET_LIST } from "@/lib/video/motionPresets";
import { MUSIC_MOODS, SFX_GROUPS } from "@/lib/video/soundPresets";
import { TEXT_ANIMATION_LIST } from "@/lib/video/textMotions";
import { TEXT_TEMPLATE_LIST } from "@/lib/video/textPresets";
import { TRANSITION_PRESETS } from "@/lib/video/transitionPresets";

/** The library's sections, in the order of their chips. */
export const LIBRARY_SECTIONS = ["music", "effect", "text", "captions", "text-motion", "transition", "move", "motion", "color", "model"] as const satisfies readonly LibraryCard["type"][];
export type LibrarySection = (typeof LIBRARY_SECTIONS)[number];

export interface LibraryEntry {
  key: string;
  card: LibraryCard;
  name: string;
  /** What it is and its group, under the name. */
  line: string;
  /** Where a search looks: the name, the line, the id in English and a model's tags. */
  words: string;
  /** A model's picture. */
  picture?: string | null;
}

/** The start's two rows: something of everything, as the ids of `LibraryEntry.key`. */
export const FEATURED = ["music:calm", "music:uplifting", "effect:hit", "text:neon", "text:call-to-action", "captions:karaoke", "transition:light-leak", "transition:cube", "motion:ken-burns", "color:cinematic"];

export function sectionNames({ videoLibrary: l, videoApp: a, videoPanel: p }: Translations): Record<LibrarySection, string> {
  return { music: l.music, effect: l.effects, text: l.texts, captions: l.captions, transition: l.transitions, "text-motion": l.textMotionsName, move: l.viewMoves, motion: p.moreMotion, color: l.color, model: a.libModels };
}

const LICENSES: Record<string, string> = { "CC0-1.0": "CC0", "CC-BY-4.0": "CC BY 4.0" };

/** Every card there is: what the editor's tabs have and the 3D models that can be used. */
export function libraryEntries(t: Translations, models: readonly AssetLine[]): LibraryEntry[] {
  const { videoLibrary: l, videoApp: a, videoPanel: p } = t;
  const sides = { in: p.animationIn, loop: p.motionLoop, out: p.animationOut };
  const captionNames = l.captionStyles as Record<string, string>;
  const entry = (card: LibraryCard, name: string, line: string, extra: Partial<LibraryEntry> = {}, tags = ""): LibraryEntry => ({
    key: `${card.type}:${card.id}`,
    card,
    name,
    line,
    words: `${name} ${line} ${card.id.replace(/[-_.:]/g, " ")} ${tags}`.toLowerCase(),
    ...extra,
  });
  return [
    ...MUSIC_MOODS.map((id) => entry({ type: "music", id }, l.moods[id], a.libMusicLine)),
    ...SFX_GROUPS.flatMap((g) => g.kinds.map((id) => entry({ type: "effect", id }, l.kinds[id], a.libEffectLine.replace("{group}", l.groups[g.id])))),
    ...TEXT_TEMPLATE_LIST.map(({ id, category }) => entry({ type: "text", id }, l.textTemplates[id], a.libTextLine.replace("{group}", l.textCategories[category]))),
    ...CAPTION_STYLES.map(({ id }) => entry({ type: "captions", id }, captionNames[CAPTION_STYLE_LABEL_KEY[id]], a.libCaptionsLine)),
    ...TRANSITION_PRESETS.map(({ id, category }) => entry({ type: "transition", id }, l.transitionCards[id], a.libTransitionLine.replace("{group}", l.transitionCategories[category]))),
    ...TEXT_ANIMATION_LIST.map(({ id, group }) => entry({ type: "text-motion", id }, textAnimationName(id, t), a.libTextMotionLine.replace("{group}", l.textMotionGroups[group]))),
    ...MOVE_CARDS.map(({ side, card }) => entry({ type: "move", id: `${side}:${card}` }, moveName(side, card, l), a.libMoveLine.replace("{group}", sides[side]))),
    ...MOTION_PRESET_LIST.map(({ id, category }) => entry({ type: "motion", id }, l.motionPresets[id], a.libMotionLine.replace("{group}", l.motionCategories[category]))),
    // "Original" takes a look away: there is nothing to take from here.
    ...COLOR_STYLES.filter((id) => id !== "original").map((id) => entry({ type: "color", id }, l.colorStyles[id], a.libColorLine)),
    ...models
      .filter((m) => m.kind === "model" && m.status === "ready")
      .map((m) => entry({ type: "model", id: m.id, name: m.name, use: m.use }, m.name, a.libModelLine.replace("{license}", LICENSES[m.license] ?? m.license), { picture: m.thumbnail }, m.tags.join(" "))),
  ];
}

/** Every word of the search, in any order. */
export function findEntries(entries: LibraryEntry[], query: string): LibraryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length ? entries.filter((e) => words.every((w) => e.words.includes(w))) : entries;
}
