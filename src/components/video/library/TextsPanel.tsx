import { useState } from "react";
import { useTranslations } from "@/lib/i18n";
import { TEXT_ANIMATION_GROUPS, TEXT_ANIMATION_LIST, type TextAnimationGroup } from "@/lib/video/textMotions";
import { OLD_TEXT_TEMPLATES, TEXT_CATEGORIES, TEXT_TEMPLATE_LIST, type TextCategory } from "@/lib/video/textPresets";
import { Segmented } from "../inspector/fields";
import { setClipDragData, setTextMotionDragData } from "../timeline/dnd";
import { CategoryChips } from "./CategoryChips";
import { countBy } from "./countBy";
import { Elements } from "./Elements";
import { setLibraryViews, useLibraryViews } from "./libraryTab";
import { MotionNoticeStrip } from "./MotionPanel";
import { applyTextAnimation, selectedClips } from "./moveActions";
import { textAnimationName } from "./moveCards";
import { PanelCard, PanelCards, PanelHeader, PanelSearch } from "./PanelChrome";
import { addTextTemplate, templateClip } from "./textActions";
import { TextMotionPicture } from "./TextMotionPicture";
import { TextPicture } from "./TextPicture";

/** The Text tab: animated title templates, each one ordinary text clip to type over, and the ways a text that is
 *  already there comes in and leaves. */
export function TextsPanel() {
  const t = useTranslations().videoLibrary;
  const { text } = useLibraryViews();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t.texts} />
      <div className="shrink-0 px-3 pb-1.5">
        <Segmented value={text} options={[{ value: "templates", label: t.viewTemplates }, { value: "motions", label: t.viewMoves }]} onChange={(view) => setLibraryViews({ text: view })} />
      </div>
      {text === "templates" ? <Templates /> : <TextAnimations />}
    </div>
  );
}

function Templates() {
  const t = useTranslations().videoLibrary;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<TextCategory | null>(null);
  const q = query.trim().toLowerCase();
  const found = TEXT_TEMPLATE_LIST.filter(
    (k) => !q || t.textTemplates[k.id].toLowerCase().includes(q) || k.id.replace(/-/g, " ").includes(q) || t.textCategories[k.category].toLowerCase().includes(q),
  );
  const shown = found.filter((k) => !category || k.category === category);
  return (
    <>
      <div className="shrink-0 space-y-1.5 px-3 pb-2.5">
        <Elements />
        <PanelSearch value={query} onChange={setQuery} placeholder={t.searchTexts} />
        <CategoryChips categories={TEXT_CATEGORIES} counts={countBy(TEXT_CATEGORIES, (c) => found.filter((k) => k.category === c).length)} total={found.length} allLabel={t.allCategories} labels={t.textCategories} value={category} onChange={setCategory} />
      </div>
      <PanelCards empty={shown.length ? null : t.noText} hint={t.textHint}>
        {shown.map(({ id }) => {
          const sample = t.textSamples[id];
          return (
            <PanelCard
              key={id}
              label={t.textTemplates[id]}
              note={OLD_TEXT_TEMPLATES.includes(id) ? null : { text: t.newBadge, accent: true }}
              onDragStart={(dt) => {
                const placed = templateClip(id, sample, 0);
                if (placed) setClipDragData(dt, placed);
              }}
              onUse={() => addTextTemplate(id, sample)}
              picture={(playing) => <TextPicture template={id} sample={sample} playing={playing} />}
            />
          );
        })}
      </PanelCards>
    </>
  );
}

function TextAnimations() {
  const all = useTranslations();
  const t = all.videoLibrary;
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<TextAnimationGroup | null>(null);
  const q = query.trim().toLowerCase();
  const found = TEXT_ANIMATION_LIST.filter((a) => !q || [textAnimationName(a.id, all), a.id.replace(/-/g, " "), t.textMotionGroups[a.group]].some((n) => n.toLowerCase().includes(q)));
  const shown = found.filter((a) => !group || a.group === group);
  return (
    <>
      <div className="shrink-0 space-y-1.5 px-3 pb-2.5">
        <PanelSearch value={query} onChange={setQuery} placeholder={t.searchTextMotions} />
        <CategoryChips categories={TEXT_ANIMATION_GROUPS} counts={countBy(TEXT_ANIMATION_GROUPS, (g) => found.filter((a) => a.group === g).length)} total={found.length} allLabel={t.allCategories} labels={t.textMotionGroups} value={group} onChange={setGroup} />
      </div>
      <MotionNoticeStrip />
      <PanelCards empty={shown.length ? null : t.noText} hint={t.textMotionHint}>
        {shown.map(({ id }) => (
          <PanelCard
            key={id}
            label={textAnimationName(id, all)}
            onDragStart={(dt) => setTextMotionDragData(dt, id)}
            onUse={() => applyTextAnimation(id, selectedClips())}
            picture={(playing) => <TextMotionPicture id={id} playing={playing} />}
          />
        ))}
      </PanelCards>
    </>
  );
}
