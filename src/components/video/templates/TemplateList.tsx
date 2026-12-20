import { useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { AlertTriangle, Ellipsis, LayoutTemplate, Pencil, Trash2 } from "lucide-react";
import { getLanguage, getTranslations, useTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { deleteTemplate, renameTemplate, type TemplateInfo } from "@/lib/video/videoApi";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { RenameInput } from "../ProjectPicker";
import { ContextMenu } from "../timeline/TimelineMenus";
import { formatDuration } from "../timecode";
import { sizeText } from "./words";

/** The user's templates, to choose one; each card's menu renames it, deletes it and says what it weighs. */
export function TemplateList({ templates, chosen, onChoose, onOpen, onChanged }: { templates: TemplateInfo[]; chosen: string | null; onChoose: (id: string) => void; onOpen: (id: string) => void; onChanged: () => Promise<void> }) {
  const t = useTranslations().videoPanel;
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<TemplateInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (run: () => Promise<unknown>) => {
    setError(null);
    await run()
      .then(onChanged)
      .catch((e: unknown) => setError(describeError(e, getTranslations(getLanguage()))));
  };
  const open = menu && templates.find((x) => x.id === menu.id);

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
      {error && <p role="alert" className="mb-2 break-words rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12px] text-red-600 dark:text-red-400">{error}</p>}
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
                setMenu({ id: x.id, x: e.clientX, y: e.clientY });
              }}
            >
              <button type="button" role="radio" aria-checked={on} aria-label={x.name} disabled={x.broken} onClick={() => onChoose(x.id)} onDoubleClick={() => onOpen(x.id)} className="block w-full min-w-0 text-left outline-none">
                <span className={cn("flex h-[116px] items-center justify-center overflow-hidden rounded-[6px] bg-bg-0", on ? "ring-2 ring-accent" : "group-hover:ring-1 group-hover:ring-text-400")}>
                  {x.broken ? <AlertTriangle className="h-5 w-5 text-warning" /> : cover ? <img src={cover} alt="" draggable={false} className="max-h-full max-w-full object-contain" /> : <LayoutTemplate className="h-5 w-5 text-text-400" />}
                </span>
                {renaming !== x.id && <span className={cn("mt-[5px] block truncate text-[11.5px]", on ? "text-text-100" : "text-text-200")}>{x.name}</span>}
              </button>
              {renaming === x.id && (
                <RenameInput
                  initial={x.name}
                  label={t.renameProject}
                  className="mt-[3px] w-full"
                  onCancel={() => setRenaming(null)}
                  onCommit={(name) => {
                    setRenaming(null);
                    if (name.trim() && name.trim() !== x.name) void act(() => renameTemplate(x.id, name.trim()));
                  }}
                />
              )}
              <span className="block truncate text-[11px] tabular-nums text-text-400">{x.broken ? t.tplBroken : `${files}, ${texts} · ${formatDuration(x.seconds, 1)}`}</span>
              <button
                type="button"
                aria-label={t.tplOptions.replace("{name}", x.name)}
                aria-haspopup="menu"
                aria-expanded={menu?.id === x.id}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenu({ id: x.id, x: r.right - 200, y: r.bottom + 4 });
                }}
                className={cn("absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-[6px] bg-black/60 text-white hover:bg-black/80 focus-visible:opacity-100", menu?.id === x.id ? "opacity-100" : "opacity-0 group-hover:opacity-100")}
              >
                <Ellipsis className="h-4 w-4" />
              </button>
            </div>
          );
        })}
      </div>
      {menu && open && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: t.tplWeighs.replace("{size}", sizeText(open.bytes)), disabled: true, onSelect: () => {} },
            null,
            ...(open.broken ? [] : [{ label: t.renameProject, icon: Pencil, onSelect: () => setRenaming(open.id) }]),
            { label: t.deleteProject, icon: Trash2, danger: true, onSelect: () => setDeleting(open) },
          ]}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={t.tplDeleteTitle.replace("{name}", deleting.name)}
          message={t.tplDeleteMessage.replace("{size}", sizeText(deleting.bytes))}
          confirmLabel={t.deleteProject}
          cancelLabel={t.cancel}
          danger
          focusCancel
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const { id } = deleting;
            setDeleting(null);
            void act(() => deleteTemplate(id));
          }}
        />
      )}
    </>
  );
}
