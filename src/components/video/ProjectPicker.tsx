import { useState } from "react";
import { AlertTriangle, Clapperboard, FileVideo, FolderCode, Loader2, Plus, RefreshCw, X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { VideoProjectInfo } from "@/lib/video/videoApi";
import { Button } from "@/components/ui/button";
import { hasOsFiles } from "./media";
import { ProjectCard } from "./ProjectCard";
import type { ProjectActions } from "./useProjectActions";

/** A project being created or opened from media: npm install takes a while. */
export interface PendingProject {
  name: string;
  line: string | null;
  error: string | null;
}

interface Props {
  projects: VideoProjectInfo[] | null;
  loading: boolean;
  error: string | null;
  pending: PendingProject | null;
  onOpen: (p: VideoProjectInfo) => void;
  onInstall: (p: VideoProjectInfo) => void;
  installing: string | null;
  onNew: () => void;
  onOpenVideoFile: () => void;
  onOpenRemotion: () => void;
  onRefresh: () => void;
  onDropFiles: (files: File[]) => void;
  onDismissPending: () => void;
  actions: ProjectActions;
  /** Thumbnails that arrived after the list did, by slug. */
  thumbs: ThumbUpdates;
}

export { RenameInput } from "./RenameInput";

/** What `onThumbnailReady` delivered. The file keeps its path when it is re-rendered, so
 *  `version` is what makes the WebView load the new image. */
export type ThumbUpdates = Record<string, { path: string; version: number }>;

export function ProjectPicker({ projects, loading, error, pending, onOpen, onInstall, installing, onNew, onOpenVideoFile, onOpenRemotion, onRefresh, onDropFiles, onDismissPending, actions, thumbs }: Props) {
  const t = useTranslations().videoPanel;
  const [dropping, setDropping] = useState(false);
  const list = projects ?? [];

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      onDragOver={(e) => {
        if (!hasOsFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "copy";
        if (!dropping) setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(e) => {
        setDropping(false);
        if (!hasOsFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        onDropFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="flex shrink-0 items-center gap-2 px-4 pb-3 pt-1">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-medium text-text-100">{t.projects}</h3>
          <p className="truncate text-[11.5px] text-text-400">{t.projectsHint}</p>
        </div>
        <Button variant="ghost" icon onClick={onRefresh} aria-label={t.refresh} data-tooltip={t.refresh}>
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
        </Button>
        <Button variant="primary" onClick={onNew}>
          <Plus className="h-3.5 w-3.5" />
          {t.newVideo}
        </Button>
      </div>

      <div className="flex shrink-0 gap-2 px-4 pb-3">
        <Button variant="secondary" className="flex-1" onClick={onOpenVideoFile}>
          <FileVideo className="h-3.5 w-3.5" />
          {t.openVideoFile}
        </Button>
        <Button variant="secondary" className="flex-1" onClick={onOpenRemotion}>
          <FolderCode className="h-3.5 w-3.5" />
          {t.openRemotion}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 custom-scrollbar">
        {pending && (
          <div className={cn("mb-2 rounded-[8px] border px-3 py-2.5", pending.error ? "border-red-500/40" : "border-bg-300")}>
            <div className="flex items-center gap-2">
              {pending.error ? <AlertTriangle className="h-4 w-4 shrink-0 text-red-500" /> : <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" />}
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-text-100">{pending.error ? pending.name : t.creating.replace("{name}", pending.name)}</span>
              {pending.error && (
                <Button variant="ghost" className="h-6 px-1.5 text-[11.5px]" onClick={onDismissPending}>{t.dismiss}</Button>
              )}
            </div>
            {pending.error && <p role="alert" className="mt-1 whitespace-pre-wrap break-words text-[11.5px] leading-snug text-red-600 dark:text-red-400">{pending.error}</p>}
          </div>
        )}
        {error && <p role="alert" className="mb-2 rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12px] text-red-600 dark:text-red-400">{error}</p>}
        {actions.error && (
          <p role="alert" className="mb-2 flex items-start gap-2 rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12px] text-red-600 dark:text-red-400">
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{actions.error}</span>
            <button type="button" onClick={actions.clearError} aria-label={t.dismiss} className="shrink-0 rounded-[4px] p-0.5 hover:bg-red-500/10">
              <X className="h-3.5 w-3.5" />
            </button>
          </p>
        )}
        {projects !== null && list.length === 0 && !pending ? (
          <div className="flex flex-col items-center gap-2 rounded-[8px] border border-dashed border-bg-300 px-6 py-10 text-center">
            <Clapperboard className="h-6 w-6 text-text-400" />
            <p className="text-[13px] font-medium text-text-200">{t.noProjects}</p>
            <p className="max-w-xs text-[12px] leading-relaxed text-text-400">{t.noProjectsHint}</p>
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2.5">
            {list.map((p) => (
              <ProjectCard key={p.slug} project={p} showSlug={list.some((o) => o !== p && o.name === p.name)} onOpen={() => onOpen(p)} onInstall={() => onInstall(p)} installing={installing === p.slug} actions={actions} thumbUpdate={thumbs[p.slug]} />
            ))}
          </div>
        )}
      </div>

      {dropping && (
        <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-[8px] border-2 border-dashed border-accent/60 bg-accent/5">
          <span className="text-[13px] text-text-200">{t.dropToEdit}</span>
        </div>
      )}
    </div>
  );
}
