import { Clapperboard, FolderOpen, Loader2, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { thumbnailUrl } from "@/components/video/media";
import type { ThumbUpdates } from "@/components/video/ProjectPicker";
import { formatDuration, relativeTime } from "@/components/video/timecode";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { VideoProjectInfo } from "@/lib/video/videoApi";
import type { HomeLibrary } from "./types";
import { useHomeProjects } from "./useHomeProjects";

/** "Your videos": the folder's projects, as the Video view lists them, each with
 *  its poster, size, frame rate, length and when it was last edited. */
export function HomeProjects({ workspace, library, onOpen, onPickFolder }: {
  workspace: string | null;
  library?: HomeLibrary;
  onOpen: (path: string) => void;
  /** Without a folder: picks one (Nyxs Video is its own app, so it can't send the user to Nyxs). */
  onPickFolder?: () => void;
}) {
  const t = useTranslations().videoApp;
  const tp = useTranslations().videoPanel;
  const own = useHomeProjects(library ? null : workspace);
  const { projects, loading, error, thumbs, refresh } = library ?? own;

  return (
    <section aria-labelledby="video-home-projects" className="pb-12">
      <div className="mb-2 mt-10 flex items-center justify-between">
        <h2 id="video-home-projects" className="text-[12px] font-medium text-text-300">{t.yourVideos}</h2>
        {workspace && (
          <Button variant="ghost" icon onClick={() => void refresh()} aria-label={tp.refresh}>
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </Button>
        )}
      </div>
      {error && <p role="alert" className="mb-2 rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12px] text-red-600 dark:text-red-400">{error}</p>}
      {!workspace ? (
        <Empty title={tp.noProjects} hint={t.noFolder}>
          {onPickFolder && (
            <Button className="mt-1" onClick={onPickFolder}>
              <FolderOpen className="h-3.5 w-3.5" />
              {t.pickFolder}
            </Button>
          )}
        </Empty>
      ) : projects === null ? (
        <Loader2 aria-hidden className="mx-auto my-10 h-5 w-5 animate-spin text-text-400" />
      ) : projects.length === 0 ? (
        <Empty title={tp.noProjects} hint={tp.noProjectsHint} />
      ) : (
        // Four to a row in the 760px column, fewer in a narrow window.
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-2.5">
          {projects.map((p) => (
            <li key={p.slug} className="min-w-0">
              <ProjectCard project={p} thumb={thumbs[p.slug]} onOpen={() => onOpen(p.path)} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Empty({ title, hint, children }: { title: string; hint: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-[8px] border border-dashed border-bg-300 bg-bg-0/60 px-6 py-10 text-center">
      <Clapperboard aria-hidden className="h-6 w-6 text-text-400" />
      <p className="text-[13px] font-medium text-text-200">{title}</p>
      <p className="max-w-xs text-[12px] leading-relaxed text-text-400">{hint}</p>
      {children}
    </div>
  );
}

function ProjectCard({ project, thumb, onOpen }: { project: VideoProjectInfo; thumb?: ThumbUpdates[string]; onOpen: () => void }) {
  const tp = useTranslations().videoPanel;
  const main = project.compositions[0];
  const src = thumbnailUrl(thumb?.path ?? project.thumbnail, thumb?.version);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="block w-full overflow-hidden rounded-[8px] border border-bg-300 bg-bg-0 text-left transition-colors hover:border-text-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <div className="flex h-28 items-center justify-center bg-bg-200/60 p-2">
        <div className="relative h-full max-w-full overflow-hidden rounded bg-bg-300/60" style={{ aspectRatio: main ? `${main.width} / ${main.height}` : "16 / 9" }}>
          {src ? (
            <img src={src} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
          ) : (
            <Clapperboard aria-hidden className="absolute left-1/2 top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 text-text-400" />
          )}
        </div>
      </div>
      <div className="px-2.5 py-2">
        <div className="h-5 truncate text-[12.5px] font-medium leading-5 text-text-100">{project.name}</div>
        <div className="mt-0.5 truncate text-[11px] tabular-nums text-text-400">
          {main ? `${main.width}×${main.height} · ${main.fps} fps · ${formatDuration(main.durationInFrames, main.fps)}` : "\u00a0"}
        </div>
        <div className="mt-0.5 truncate text-[11px] text-text-400">{tp.updated.replace("{when}", relativeTime(project.updatedAt))}</div>
      </div>
    </button>
  );
}
