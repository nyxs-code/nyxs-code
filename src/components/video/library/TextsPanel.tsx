import { useState } from "react";
import { useTranslations } from "@/lib/i18n";
import { Elements } from "./Elements";
import { PanelHeader, PanelSearch } from "./PanelChrome";
import { cn } from "@/lib/utils";
import { OLD_TEXT_TEMPLATES, TEXT_CATEGORIES, TEXT_TEMPLATE_LIST, type TextCategory, type TextTemplate } from "@/lib/video/textPresets";
import { setClipDragData } from "../timeline/dnd";
import { CategoryChips } from "./CategoryChips";
import { addTextTemplate, templateClip } from "./textActions";
import { TextPicture } from "./TextPicture";

/** The Text tab: animated title templates, each one ordinary text clip to type over. */
export function TextsPanel() {
  const t = useTranslations().videoLibrary;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<TextCategory | null>(null);
  const q = query.trim().toLowerCase();
  const found = TEXT_TEMPLATE_LIST.filter(
    (k) => !q || t.textTemplates[k.id].toLowerCase().includes(q) || k.id.replace(/-/g, " ").includes(q) || t.textCategories[k.category].toLowerCase().includes(q),
  );
  const counts = Object.fromEntries(TEXT_CATEGORIES.map((c) => [c, found.filter((k) => k.category === c).length])) as Record<TextCategory, number>;
  const shown = found.filter((k) => !category || k.category === category);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t.texts} />
      <div className="shrink-0 space-y-1.5 px-3 pb-2.5">
        <Elements />
        <PanelSearch value={query} onChange={setQuery} placeholder={t.searchTexts} />
        <CategoryChips categories={TEXT_CATEGORIES} counts={counts} total={found.length} allLabel={t.allCategories} labels={t.textCategories} value={category} onChange={setCategory} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-2.5 custom-scrollbar">
        {shown.length === 0 ? (
          <p className="px-0.5 py-2 text-[11.5px] text-text-400">{t.noText}</p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {shown.map((k) => (
              <TextCard key={k.id} template={k.id} label={t.textTemplates[k.id]} sample={t.textSamples[k.id]} badge={OLD_TEXT_TEMPLATES.includes(k.id) ? null : t.newBadge} />
            ))}
          </div>
        )}
        <p className="mx-0.5 mt-2 text-[11px] leading-[1.35] text-text-400">{t.textHint}</p>
      </div>
    </div>
  );
}

function TextCard({ template, label, sample, badge }: { template: TextTemplate; label: string; sample: string; badge: string | null }) {
  const [hovered, setHovered] = useState(false);

  return (
    <div
      draggable
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onDragStart={(e) => {
        const placed = templateClip(template, sample, 0);
        if (placed) setClipDragData(e.dataTransfer, placed);
      }}
      onDoubleClick={() => addTextTemplate(template, sample)}
      className={cn("cursor-grab overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-0))] active:cursor-grabbing", hovered && "ring-1 ring-text-400")}
    >
      <TextPicture template={template} sample={sample} playing={hovered} />
      <div className="flex items-center gap-1 px-1.5 py-1 text-[11.5px] text-text-200">
        <span className="min-w-0 truncate">{label}</span>
        {badge && <span className="shrink-0 text-[10.5px] text-accent">{badge}</span>}
      </div>
    </div>
  );
}
