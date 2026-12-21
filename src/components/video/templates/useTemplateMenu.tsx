import { useState, type ReactNode } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { getLanguage, getTranslations, useTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import { deleteTemplate, renameTemplate, type TemplateInfo } from "@/lib/video/videoApi";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { RenameInput } from "../RenameInput";
import { ContextMenu } from "../timeline/TimelineMenus";
import { sizeText } from "./words";

/** What each template's card offers wherever templates are listed: rename it, delete it (asking
 *  first) and say what it weighs. `overlays` is drawn once, beside the list. */
export function useTemplateMenu(templates: TemplateInfo[], onChanged: () => Promise<void>) {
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

  const overlays: ReactNode = (
    <>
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

  return {
    error,
    overlays,
    menuFor: menu?.id ?? null,
    openAt: (id: string, x: number, y: number) => setMenu({ id, x, y }),
    renaming,
    /** The field in the place of the name, while it's being changed. */
    renameField: (template: TemplateInfo) => (
      <RenameInput
        initial={template.name}
        label={t.renameProject}
        className="mt-[3px] w-full"
        onCancel={() => setRenaming(null)}
        onCommit={(name) => {
          setRenaming(null);
          if (name.trim() && name.trim() !== template.name) void act(() => renameTemplate(template.id, name.trim()));
        }}
      />
    ),
  };
}
