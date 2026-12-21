import { useMemo } from "react";
import { useTranslations } from "@/lib/i18n";
import { TEXT_ANIMATION_LIST, textAnimation, type TextAnimationId } from "@/lib/video/textMotions";
import type { TextTemplate } from "@/lib/video/textPresets";
import { TextPicture } from "./TextPicture";

const FPS = 30;
/** The ones that write the text or draw on it are shown on the template that is made of them. */
const OWN_TEMPLATE: Partial<Record<TextAnimationId, TextTemplate>> = {
  typewriter: "typewriter",
  words: "word-by-word",
  underline: "underline-title",
  highlight: "highlight",
  count: "count-up",
  countdown: "countdown",
  spoiler: "spoiler",
};

/** How a text comes in, on a word or a phrase: halfway at rest, which tells one from another, and played while
 *  `playing`. `short` has room for three letters. */
export function TextMotionPicture({ id, playing, short, scale = 1, className }: { id: TextAnimationId; playing: boolean; short?: boolean; scale?: number; className?: string }) {
  const t = useTranslations().videoLibrary;
  const template = OWN_TEMPLATE[id];
  const group = TEXT_ANIMATION_LIST.find((a) => a.id === id)?.group;
  const phrase = short ? "A b c" : t.samplePhrase;
  const sample = template ? t.textSamples[template] : group === "letter" ? (short ? "Abc" : t.sampleWord) : group === "line" ? phrase.replace(" ", "\n") : phrase;
  const animation = useMemo(() => (template ? undefined : textAnimation(id, { text: sample, durationInFrames: 90 }, FPS, "in").in), [id, sample, template]);
  const size = template || group === "letter" ? 1 : 0.82;
  return <TextPicture template={template ?? "big-title"} sample={sample} animation={animation} playing={playing} halfway scale={scale * size * (short ? 0.92 : 1)} className={className} />;
}
