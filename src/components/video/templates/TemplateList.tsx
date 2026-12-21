import { convertFileSrc } from "@tauri-apps/api/core";
import { AlertTriangle, Ellipsis, LayoutTemplate } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { TemplateInfo } from "@/lib/video/videoApi";
import { formatDuration } from "../timecode";
import { useTemplateMenu } from "./useTemplateMenu";

/** The user's templates, to choose one; each card's menu renames it, deletes it and says what it weighs. */
export function TemplateList({ templates, chosen, onChoose, onOpen, onChanged }: { templates: TemplateInfo[]; chosen: string | null; onChoose: (id: string) => void; onOpen: (id: string) => void; onChanged: () => Promise<void> }) {
  const t = useTranslations().videoPanel;
  const menu = useTemplateMenu(templates, onChanged);

  if (templates.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-[8px] border border-dashed border-bg-300 px-6 py-9 text-center">
        <LayoutTemplate className="h-6 w-6 text-text-400" />
        <p className="text-[13px] font-medium text-text-200">{t.tplNone}</p>
        <p className="max-w-xs text-[12px] leading-relaxed text-text-400">{t.tplNoneHint}</p>
      </div>
    );
  }
  return (
    <>
      {menu.error && <p role="alert" className="mb-2 break-words rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12px] text-red-600 dark:text-red-400">{menu.error}</p>}
      <div role="radiogroup" aria-label={t.tplTitle} className="grid max-h-[min(380px,calc(100vh-280px))] grid-cols-2 gap-x-2.5 gap-y-3 overflow-y-auto p-[2px] custom-scrollbar min-[480px]:grid-cols-3">
        {templates.map((x) => {
          const on = chosen === x.id;
          const cover = x.cover ? `${convertFileSrc(x.cover)}?v=${x.createdAt}` : null;
          const files = (x.slots.length === 1 ? t.tplFilesOne : t.tplFiles).replace("{n}", String(x.slots.length));
          const texts = (x.texts.length === 1 ? t.tplTextsOne : t.tplTextsMany).replace("{n}", String(x.texts.length));
          return (
            <div
              key={x.id}
              className="group relative min-w-0"
              onContextMenu={(e) => {
                e.preventDefault();
                menu.openAt(x.id, e.clientX, e.clientY);
              }}
            >
              <button type="button" role="radio" aria-checked={on} aria-label={x.name} disabled={x.broken} onClick={() => onChoose(x.id)} onDoubleClick={() => onOpen(x.id)} className="block w-full min-w-0 text-left outline-none">
                <span className={cn("flex h-[116px] items-center justify-center overflow-hidden rounded-[6px] bg-bg-0", on ? "ring-2 ring-accent" : "group-hover:ring-1 group-hover:ring-text-400")}>
                  {x.broken ? <AlertTriangle className="h-5 w-5 text-warning" /> : cover ? <img src={cover} alt="" draggable={false} className="max-h-full max-w-full object-contain" /> : <LayoutTemplate className="h-5 w-5 text-text-400" />}
                </span>
                {menu.renaming !== x.id && <span className={cn("mt-[5px] block truncate text-[11.5px]", on ? "text-text-100" : "text-text-200")}>{x.name}</span>}
              </button>
              {menu.renaming === x.id && menu.renameField(x)}
              <span className="block truncate text-[11px] tabular-nums text-text-400">{x.broken ? t.tplBroken : `${files}, ${texts} · ${formatDuration(x.seconds, 1)}`}</span>
              <button
                type="button"
                aria-label={t.tplOptions.replace("{name}", x.name)}
                aria-haspopup="menu"
                aria-expanded={menu.menuFor === x.id}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  menu.openAt(x.id, r.right - 200, r.bottom + 4);
                }}
                className={cn("absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-[6px] bg-black/60 text-white hover:bg-black/80 focus-visible:opacity-100", menu.menuFor === x.id ? "opacity-100" : "opacity-0 group-hover:opacity-100")}
              >
                <Ellipsis className="h-4 w-4" />
              </button>
            </div>
          );
        })}
      </div>
      {menu.overlays}
    </>
  );
}
