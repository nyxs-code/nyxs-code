import { getLanguage, getTranslations } from "@/lib/i18n";
import { textTemplateClip, type TextTemplate } from "@/lib/video/textPresets";
import { getPlayhead, getTimelineState, timelineActions } from "@/lib/video/timelineStore";

/** Selects the text field of the inspector once the placed clip shows there, to type over the sample. */
export function focusClipText(): void {
  const label = getTranslations(getLanguage()).videoPanel.text;
  let tries = 0;
  const find = () => {
    const field = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${CSS.escape(label)}"]`);
    if (field) {
      field.focus();
      field.select();
    } else if (++tries < 20) requestAnimationFrame(find);
  };
  requestAnimationFrame(find);
}

/** The clip a card makes on the open composition, with its sample in the user's language. */
export function templateClip(template: TextTemplate, sample: string, from: number) {
  const s = getTimelineState();
  const comp = s.timeline?.compositions.find((c) => c.id === s.compositionId);
  return comp ? textTemplateClip(template, comp, { text: sample, from }) : null;
}

/** Puts a title at the playhead, with its text ready to type over. */
export function addTextTemplate(template: TextTemplate, sample: string): boolean {
  const clip = templateClip(template, sample, getPlayhead());
  if (!clip || !timelineActions.placeClip(clip, null)) return false;
  focusClipText();
  return true;
}
