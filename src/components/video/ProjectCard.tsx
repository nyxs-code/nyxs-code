import { useState } from "react";
import { AlertTriangle, Clapperboard, Loader2, MoreHorizontal } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { VideoProjectInfo } from "@/lib/video/videoApi";
import { Button } from "@/components/ui/button";
import { thumbnailUrl } from "./media";
import { ProjectActionsMenu } from "./ProjectActionsMenu";
import type { ThumbUpdates } from "./ProjectPicker";
import { RenameInput } from "./RenameInput";
import type { ProjectActions } from "./useProjectActions";
import { formatDuration, relativeTime } from "./timecode";

/** A project of the folder: its poster, size, length and last edit, and its menu.
 *  `showSlug`: another project has the same name, so the folder tells them apart. */
export function ProjectCard({ project, showSlug, onOpen, onInstall, installing, actions, thumbUpdate }: { project: VideoProjectInfo; showSlug: boolean; onOpen: () => void; onInstall: () => void; installing: boolean; actions: ProjectActions; thumbUpdate?: ThumbUpdates[string] }) {
  const t = useTranslations().videoPanel;
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const main = project.compositions[0];
  const n = project.compositions.length;
  const thumb = thumbnailUrl(thumbUpdate?.path ?? project.thumbnail, thumbUpdate?.version);
  const ratio = main ? `${main.width} / ${main.height}` : "16 / 9";
  const renaming = actions.renaming === project.slug;
  const busy = actions.busy === project.slug;
  // Light projects run on the shared engine; adopted Remotion and old-format projects use their
  // own node_modules, which may need installing.
  const notInstalled = project.kind !== "nyxs" && project.installed === false;
  const openMenuAtButton = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setMenuAt({ x: r.right - 240, y: r.bottom + 4 });
  };
  return (
    <div
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuAt({ x: e.clientX, y: e.clientY });
      }}
      className={cn("group relative overflow-hidden rounded-[8px] border bg-bg-0 transition-colors", menuAt ? "border-text-400" : "border-bg-300 hover:border-text-400", busy && "opacity-60")}
    >
      <button type="button" onClick={onOpen} disabled={busy || renaming} className="block w-full text-left">
        <div className="flex h-28 items-center justify-center bg-bg-200/60 p-2">
          <div className="relative h-full max-w-full overflow-hidden rounded bg-bg-300/60" style={{ aspectRatio: ratio }}>
            {thumb ? (
              <img src={thumb} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
            ) : (
              <Clapperboard className="absolute left-1/2 top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 text-text-400" />
            )}
          </div>
        </div>
        <div className="px-2.5 py-2">
          <div className="flex h-5 items-center gap-1.5 pr-6">
            {!renaming && (
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-text-100">
                {project.name}
                {showSlug && <span className="ml-1 font-mono text-[11px] font-normal text-text-400">{project.slug}</span>}
              </span>
            )}
            {!renaming && project.kind === "remotion" && <span className="shrink-0 rounded-[4px] bg-bg-200 px-1 text-[10.5px] text-text-300">{t.remotionBadge}</span>}
            {!renaming && project.kind === "legacy" && <span className="shrink-0 rounded-[4px] bg-amber-500/15 px-1 text-[10.5px] text-amber-700 dark:text-amber-300">{t.legacyBadge}</span>}
          </div>
          <div className="mt-0.5 truncate text-[11px] tabular-nums text-text-400">
            {main ? `${main.width}×${main.height} · ${main.fps} fps · ${formatDuration(main.durationInFrames, main.fps)}` : ""}
            {n > 1 ? ` · ${t.compositionsCount.replace("{n}", String(n))}` : ""}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-text-400">{t.updated.replace("{when}", relativeTime(project.updatedAt))}</div>
        </div>
      </button>
      {renaming && (
        <RenameInput
          initial={project.name}
          label={t.renameProject}
          onCommit={(name) => actions.rename(project, name)}
          onCancel={actions.cancelRename}
          className="absolute left-2 right-2 top-[120px]"
        />
      )}
      <button
        type="button"
        aria-label={t.projectMenu}
        aria-haspopup="menu"
        aria-expanded={!!menuAt}
        data-tooltip={menuAt ? undefined : t.projectMenu}
        onClick={(e) => (menuAt ? setMenuAt(null) : openMenuAtButton(e.currentTarget))}
        className={cn(
          "absolute right-1.5 top-[118px] flex h-6 w-6 items-center justify-center rounded-[6px] text-text-300 transition-opacity hover:bg-bg-200 hover:text-text-100 focus-visible:opacity-100",
          menuAt ? "bg-bg-200 opacity-100" : "opacity-0 group-hover:opacity-100",
          renaming && "hidden",
        )}
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MoreHorizontal className="h-4 w-4" />}
      </button>
      {menuAt && <ProjectActionsMenu project={project} actions={actions} at={menuAt} onClose={() => setMenuAt(null)} />}
      {notInstalled && (
        <div className="flex items-center gap-1.5 border-t border-bg-300/70 px-2.5 py-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
          <span className="min-w-0 flex-1 truncate text-[11px] text-text-300">{t.notInstalled}</span>
          <Button variant="secondary" className="h-6 px-2 text-[11.5px]" onClick={onInstall} disabled={installing}>
            {installing && <Loader2 className="h-3 w-3 animate-spin" />}
            {t.installNow}
          </Button>
        </div>
      )}
    </div>
  );
}
