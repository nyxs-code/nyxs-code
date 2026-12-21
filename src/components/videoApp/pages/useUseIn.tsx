import { useState } from "react";
import { createPortal } from "react-dom";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Clapperboard, Plus } from "lucide-react";
import { applyLibraryCard, needsFootage, type LibraryCard } from "@/components/video/library/libraryCards";
import { stopPreview } from "@/components/video/library/soundActions";
import { PICTURE_EXTENSIONS } from "@/components/video/media";
import { ContextMenu } from "@/components/video/timeline/TimelineMenus";
import { useTranslations } from "@/lib/i18n";
import { createFromMedia } from "@/lib/video/videoApi";
import type { PageHost } from "../pageHost";

/** The projects the menu offers: the ones just edited. */
const RECENT = 6;

/** "Use in…": where a card of the library goes, one of the last projects or a new one. */
export function useUseIn(host: PageHost) {
  const { videoApp: t, videoPanel: tp } = useTranslations();
  const [menu, setMenu] = useState<{ card: LibraryCard; x: number; y: number } | null>(null);

  const inNew = async (card: LibraryCard) => {
    const opening = () => applyLibraryCard(card);
    if (!needsFootage(card)) return host.newProject({ opening });
    // It goes on a clip: an empty video would have nothing for it.
    const picked = await openDialog({ multiple: true, title: t.pickPicture, filters: [{ name: tp.media, extensions: PICTURE_EXTENSIONS }] }).catch(() => null);
    const paths = !picked ? [] : Array.isArray(picked) ? picked : [picked];
    if (!paths.length) return;
    const name = (paths[0].split(/[\\/]/).pop() ?? "").replace(/\.[^.]+$/, "");
    host.newProject({ name, make: (workspace) => createFromMedia(workspace, paths), opening });
  };

  return {
    /** The card whose menu is open, as `LibraryEntry.key`. */
    openFor: menu && `${menu.card.type}:${menu.card.id}`,
    open: (card: LibraryCard, x: number, y: number) => {
      stopPreview();
      setMenu({ card, x, y });
    },
    // On the body: a card is a container of its own, which would keep a fixed menu inside.
    overlay:
      menu &&
      createPortal(
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: t.libUseIn, disabled: true, onSelect: () => {} },
            ...(host.projects ?? []).slice(0, RECENT).map((p) => ({ label: p.name, icon: Clapperboard, onSelect: () => host.openProject(p.slug, () => applyLibraryCard(menu.card)) })),
            null,
            { label: tp.newVideo, icon: Plus, onSelect: () => void inNew(menu.card) },
          ]}
        />,
        document.body,
      ),
  };
}
