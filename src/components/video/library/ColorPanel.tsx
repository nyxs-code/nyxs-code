import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { PanelHeader, PanelSearch } from "./PanelChrome";
import { cn } from "@/lib/utils";
import { COLOR_STYLES, OLD_COLOR_STYLES, type ColorStyle } from "@/lib/video/colorPresets";
import { setColorDragData } from "../timeline/dnd";
import { LookPicture } from "./LookPicture";
import { applyColor, clearColorNotice, selectedColorClips, useColorNotice } from "./colorActions";

/** The Color tab: ready colour looks made of the clips' own effects, dropped on a video or image clip. */
export function ColorPanel() {
  const t = useTranslations().videoLibrary;
  const [query, setQuery] = useState("");
  const notice = useColorNotice();
  useEffect(() => () => clearColorNotice(), []);
  const q = query.trim().toLowerCase();
  const shown = COLOR_STYLES.filter((s) => !q || t.colorStyles[s].toLowerCase().includes(q) || s.replace(/-/g, " ").includes(q));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t.color} />
      <div className="shrink-0 px-3 pb-2.5">
        <PanelSearch value={query} onChange={setQuery} placeholder={t.searchColor} />
      </div>
      {notice && (
        <div role="alert" className="mx-2 mb-2 flex items-start gap-1 rounded-[6px] bg-red-500/10 px-2 py-1.5 text-[11.5px] leading-snug text-red-600 dark:text-red-400">
          <span className="min-w-0 flex-1 break-words">{notice.kind === "no-clip" ? t.colorNoClip : t.colorFailed.replace("{error}", notice.message)}</span>
          <button type="button" onClick={clearColorNotice} aria-label={t.dismiss} className="shrink-0 rounded-[4px] p-0.5 hover:bg-red-500/10">
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-2.5 custom-scrollbar">
        {shown.length === 0 ? (
          <p className="px-0.5 py-2 text-[11.5px] text-text-400">{t.noColor}</p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {shown.map((s) => (
              <ColorCard key={s} style={s} label={t.colorStyles[s]} badge={OLD_COLOR_STYLES.includes(s) ? null : t.newBadge} />
            ))}
          </div>
        )}
        <p className="mx-0.5 mt-2 text-[11px] leading-[1.35] text-text-400">{t.colorHint}</p>
      </div>
    </div>
  );
}

function ColorCard({ style, label, badge }: { style: ColorStyle; label: string; badge: string | null }) {
  const [hovered, setHovered] = useState(false);
  return (
    <div
      draggable
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onDragStart={(e) => setColorDragData(e.dataTransfer, style)}
      onDoubleClick={() => applyColor(style, selectedColorClips())}
      className={cn("cursor-grab overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-0))] active:cursor-grabbing", hovered && "ring-1 ring-text-400")}
    >
      <div className="relative aspect-video overflow-hidden">
        <LookPicture style={style} />
      </div>
      <div className="flex items-center gap-1 px-1.5 py-1 text-[11.5px] text-text-200">
        <span className="min-w-0 truncate">{label}</span>
        {badge && <span className="shrink-0 text-[10.5px] text-accent">{badge}</span>}
      </div>
    </div>
  );
}
