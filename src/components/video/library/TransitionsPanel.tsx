import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { PanelHeader, PanelSearch } from "./PanelChrome";
import { cn } from "@/lib/utils";
import { OLD_TRANSITION_PRESETS, TRANSITION_CATEGORIES, TRANSITION_PRESETS, type TransitionCategory, type TransitionPreset } from "@/lib/video/transitionPresets";
import { setTransitionDragData } from "../timeline/dnd";
import { CategoryChips } from "./CategoryChips";
import { TransitionPicture } from "./TransitionPicture";
import { applyTransition, clearTransitionNotice, selectedTransitionClips, useTransitionNotice } from "./transitionActions";

/** The Transitions tab: every card, played while hovered, dropped on the clip coming in. */
export function TransitionsPanel() {
  const t = useTranslations().videoLibrary;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<TransitionCategory | null>(null);
  const notice = useTransitionNotice();
  useEffect(() => () => clearTransitionNotice(), []);
  const q = query.trim().toLowerCase();
  const found = TRANSITION_PRESETS.filter(
    (p) => !q || t.transitionCards[p.id].toLowerCase().includes(q) || p.id.replace(/-/g, " ").includes(q) || t.transitionCategories[p.category].toLowerCase().includes(q),
  );
  const counts = Object.fromEntries(TRANSITION_CATEGORIES.map((c) => [c, found.filter((p) => p.category === c).length])) as Record<TransitionCategory, number>;
  const shown = found.filter((p) => !category || p.category === category);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t.transitions} />
      <div className="shrink-0 space-y-1.5 px-3 pb-2.5">
        <PanelSearch value={query} onChange={setQuery} placeholder={t.searchTransitions} />
        <CategoryChips categories={TRANSITION_CATEGORIES} counts={counts} total={found.length} allLabel={t.allCategories} labels={t.transitionCategories} value={category} onChange={setCategory} />
      </div>
      {notice && (
        <div role="alert" className="mx-2 mb-2 flex items-start gap-1 rounded-[6px] bg-red-500/10 px-2 py-1.5 text-[11.5px] leading-snug text-red-600 dark:text-red-400">
          <span className="min-w-0 flex-1 break-words">{notice.kind === "no-clip" ? t.transitionNoClip : t.transitionFailed.replace("{error}", notice.message)}</span>
          <button type="button" onClick={clearTransitionNotice} aria-label={t.dismiss} className="shrink-0 rounded-[4px] p-0.5 hover:bg-red-500/10">
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-2.5 custom-scrollbar">
        {shown.length === 0 ? (
          <p className="px-0.5 py-2 text-[11.5px] text-text-400">{t.noTransition}</p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {shown.map((p) => (
              <TransitionCard key={p.id} preset={p} label={t.transitionCards[p.id]} badge={OLD_TRANSITION_PRESETS.includes(p.id) ? null : t.newBadge} />
            ))}
          </div>
        )}
        <p className="mx-0.5 mt-2 text-[11px] leading-[1.35] text-text-400">{t.transitionHint}</p>
      </div>
    </div>
  );
}

function TransitionCard({ preset, label, badge }: { preset: TransitionPreset; label: string; badge: string | null }) {
  const [hovered, setHovered] = useState(false);
  return (
    <div
      draggable
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onDragStart={(e) => setTransitionDragData(e.dataTransfer, preset.id)}
      onDoubleClick={() => applyTransition(preset.id, selectedTransitionClips())}
      className={cn("cursor-grab overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-0))] active:cursor-grabbing", hovered && "ring-1 ring-text-400")}
    >
      <TransitionPicture preset={preset} playing={hovered} />
      <div className="flex items-center gap-1 px-1.5 py-1 text-[11.5px] text-text-200">
        <span className="min-w-0 truncate">{label}</span>
        {badge && <span className="shrink-0 text-[10.5px] text-accent">{badge}</span>}
      </div>
    </div>
  );
}
