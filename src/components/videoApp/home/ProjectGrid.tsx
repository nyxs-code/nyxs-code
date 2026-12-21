import type { ReactNode } from "react";
import { Clapperboard, Film, FolderOpen, Loader2, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ProjectCard } from "@/components/video/ProjectCard";
import type { VideoHomeHost } from "@/components/video/VideoView";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** "Edit a video I already have" and the reload, beside the videos' heading. */
export function ProjectButtons({ host, onEditExisting }: { host: VideoHomeHost; onEditExisting: () => void }) {
  const t = useTranslations().videoApp;
  const tp = useTranslations().videoPanel;
  return (
    <>
      <Button onClick={onEditExisting}>
        <Film className="h-3.5 w-3.5" />
        {t.editExisting}
      </Button>
      {host.workspace && (
        <Button variant="ghost" icon onClick={() => void host.refresh()} aria-label={tp.refresh}>
          <RefreshCw className={cn("h-3.5 w-3.5", host.loading && "animate-spin")} />
        </Button>
      )}
    </>
  );
}

/** The folder's videos as cards, after the one that starts an empty one (`blank`, with what it will
 *  be). `query` leaves the ones with those words in their name; `max` cuts the list. */
export function ProjectGrid({ host, blank, query = "", max, onPickFolder }: {
  host: VideoHomeHost;
  blank?: { about: string; onClick: () => void };
  query?: string;
  max?: number;
  onPickFolder: () => void;
}) {
  const t = useTranslations().videoApp;
  const tp = useTranslations().videoPanel;
  const { workspace, projects, error, actions } = host;
  const words = query.trim().toLowerCase();
  const all = projects ?? [];
  const found = words ? all.filter((p) => p.name.toLowerCase().includes(words)) : all;
  const shown = max === undefined ? found : found.slice(0, max);
  const problem = error ?? actions.error;

  return (
    <>
      {problem && <p role="alert" className="mb-2 whitespace-pre-wrap break-words rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12px] text-red-600 dark:text-red-400">{problem}</p>}
      {!workspace ? (
        <Empty title={tp.noProjects} hint={t.noFolder}>
          <Button className="mt-1" onClick={onPickFolder}>
            <FolderOpen className="h-3.5 w-3.5" />
            {t.pickFolder}
          </Button>
        </Empty>
      ) : projects === null ? (
        <Loader2 aria-hidden className="mx-auto my-10 h-5 w-5 animate-spin text-text-400" />
      ) : words && !found.length ? (
        <p role="status" className="py-10 text-center text-[13px] text-text-400">{t.noMatches.replace("{query}", query.trim())}</p>
      ) : (
        // Five to a row in the 920px column, fewer in a narrow window.
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2.5">
          {blank && !words && (
            <li className="min-w-0">
              <button
                type="button"
                onClick={blank.onClick}
                className="flex h-full min-h-[186px] w-full flex-col items-center justify-center gap-1 rounded-[8px] border border-dashed border-text-500 bg-bg-0/60 transition-colors hover:border-text-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="mb-1.5 flex h-9 w-9 items-center justify-center rounded-full bg-bg-200 text-text-100">
                  <Plus className="h-[18px] w-[18px]" />
                </span>
                <span className="text-[12.5px] font-medium text-text-100">{t.startBlank}</span>
                <span className="text-[11px] tabular-nums text-text-400">{blank.about}</span>
              </button>
            </li>
          )}
          {shown.map((p) => (
            <li key={p.slug} className="min-w-0">
              <ProjectCard
                project={p}
                showSlug={all.some((o) => o !== p && o.name === p.name)}
                onOpen={() => host.open(p.slug)}
                onInstall={() => host.install(p)}
                installing={host.installing === p.slug}
                actions={actions}
                thumbUpdate={host.thumbs[p.slug]}
              />
            </li>
          ))}
        </ul>
      )}
    </>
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
