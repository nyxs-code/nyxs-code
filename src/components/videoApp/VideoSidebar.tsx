import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronsUpDown, Clapperboard, Download, Folder, FolderOpen, House, LayoutTemplate, LibraryBig, Plus, Sparkles, TvMinimalPlay, type LucideIcon } from "lucide-react";
import { SidebarResizeHandle } from "@/components/SidebarResizeHandle";
import { UpdateAlert } from "@/components/UpdateAlert";
import { useUpdater } from "@/lib/updater";
import type { VideoProjectInfo } from "@/lib/video/videoApi";
import { setVideoSidebarWidth, useVideoSidebarWidth, VIDEO_SIDEBAR_DEFAULT } from "@/lib/video/videoSidebarWidth";
import { useTranslations, type Translations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { loadRecentWorkspaces, workspaceName } from "@/lib/workspace";
import type { VideoPage } from "./pageHost";

const PAGES: { id: VideoPage; icon: LucideIcon; label: keyof Translations["videoApp"] }[] = [
  { id: "home", icon: House, label: "navHome" },
  { id: "videos", icon: Clapperboard, label: "yourVideos" },
  { id: "templates", icon: LayoutTemplate, label: "navTemplates" },
  { id: "library", icon: LibraryBig, label: "navLibrary" },
  { id: "channel", icon: TvMinimalPlay, label: "navChannel" },
];

/** Projects under "Recent". */
const RECENTS = 8;
const RECENT_FOLDERS = 5;

/** The same width as videoApp.css's: under it the sidebar is only its icons. */
const NARROW = "(max-width: 759px)";
const subscribeNarrow = (l: () => void) => {
  const q = window.matchMedia?.(NARROW);
  q?.addEventListener("change", l);
  return () => q?.removeEventListener("change", l);
};
const isNarrow = () => window.matchMedia?.(NARROW).matches ?? false;

const ROW = "flex min-h-7 w-full items-center gap-2.5 rounded-[5px] px-2 py-1 text-left text-sm leading-5 transition-colors";

/** The window's own sidebar, in Nyxs' frame: a new video, the pages, the last projects, and the
 *  folder they're in with what's new at the bottom. Not there while a project is open. */
export function VideoSidebar({ page, onPage, onNew, projects, onOpen, workspace, onFolder, onPickFolder, version, onWhatsNew }: {
  page: VideoPage;
  onPage: (page: VideoPage) => void;
  onNew: () => void;
  projects: VideoProjectInfo[] | null;
  onOpen: (slug: string) => void;
  workspace: string | null;
  onFolder: (path: string) => void;
  onPickFolder: () => void;
  version: string | null;
  onWhatsNew: () => void;
}) {
  const t = useTranslations().videoApp;
  const tp = useTranslations().videoPanel;
  const ts = useTranslations().sidebar;
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow, () => false);
  const width = useVideoSidebarWidth();
  // The theme's scene and the page's veil start where the sidebar ends, so its width is a variable
  // (videoApp.css has the narrow window's).
  useLayoutEffect(() => {
    document.body.style.setProperty("--sidebar-width", `${width}px`);
    return () => void document.body.style.removeProperty("--sidebar-width");
  }, [width]);
  const row = (Icon: LucideIcon, label: string, onClick: () => void, o: { on?: boolean; bright?: boolean; end?: ReactNode } = {}) => (
    <button
      type="button"
      onClick={onClick}
      aria-current={o.on ? "page" : undefined}
      aria-label={narrow ? label : undefined}
      data-tooltip={narrow ? label : undefined}
      className={cn(ROW, "hover:bg-bg-200", o.on && "bg-bg-200", o.on || o.bright ? "text-text-100" : "text-text-300 hover:text-text-100")}
    >
      <Icon className="h-4 w-4 shrink-0" />
      {!narrow && <span className="min-w-0 flex-1 truncate">{label}</span>}
      {!narrow && o.end}
    </button>
  );

  return (
    <aside className="video-sidebar sidebar-frame relative flex w-[var(--sidebar-width)] shrink-0 flex-col gap-px bg-bg-frame px-2 pb-2.5 pt-2">
      {!narrow && <SidebarResizeHandle width={width} onResize={setVideoSidebarWidth} reset={VIDEO_SIDEBAR_DEFAULT} dragHint={ts.dragToResize} label={ts.resizeSidebar} />}
      {row(Plus, tp.newVideo, onNew, { bright: true })}
      <nav aria-label={t.navLabel} className="mt-1.5 flex flex-col gap-px">
        {PAGES.map((p) => (
          <div key={p.id}>{row(p.icon, t[p.label], () => onPage(p.id), { on: page === p.id })}</div>
        ))}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">
        {!narrow && !!projects?.length && (
          <section aria-labelledby="video-sidebar-recents">
            <h2 id="video-sidebar-recents" className="px-2 pb-1.5 pt-[18px] text-[12px] font-medium leading-4 text-text-400">{t.recents}</h2>
            <ul className="flex flex-col gap-px">
              {projects.slice(0, RECENTS).map((p) => (
                <li key={p.slug}>
                  <button type="button" onClick={() => onOpen(p.slug)} className="block w-full truncate rounded-[5px] px-2 py-1 text-left text-[13.5px] leading-5 text-text-300 transition-colors hover:bg-bg-200 hover:text-text-100">
                    {p.name}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <UpdateNotice narrow={narrow} row={row} />
      <FolderCard narrow={narrow} workspace={workspace} onFolder={onFolder} onPickFolder={onPickFolder} />
      {row(Sparkles, t.whatsNew, onWhatsNew, {
        end: version && <span className="shrink-0 rounded-[4px] bg-accent/15 px-1.5 text-[10.5px] font-semibold leading-[18px] tabular-nums text-accent">{version}</span>,
      })}
    </aside>
  );
}

/** A new version, as Nyxs Code offers it: its card over the folder. With only the icons in sight there
 *  is no room for it, so it's one more icon that asks and installs. */
function UpdateNotice({ narrow, row }: { narrow: boolean; row: (icon: LucideIcon, label: string, onClick: () => void, o: { bright: boolean }) => ReactNode }) {
  const t = useTranslations().update;
  const u = useUpdater();
  if (!narrow) {
    // The card stands out of the sidebar by the margins it was drawn for, which this one has already.
    return <div className="-ml-2"><UpdateAlert /></div>;
  }
  if (!u.visible) return null;
  const pct = String(Math.round(u.progress * 100));
  if (u.status === "error") return row(Download, `${t.updateFailed}. ${t.retry}`, () => void u.recheck(), { bright: true });
  if (u.status === "downloading") return row(Download, t.downloading.replace("{pct}", pct), () => {}, { bright: true });
  if (u.status === "ready") return row(Download, t.restarting, () => {}, { bright: true });
  return row(Download, `${t.updateAvailable}${u.version ? ` (${u.version})` : ""}`, () => void u.install(), { bright: true });
}

/** The folder the videos are in; it opens the last ones used and the picker. */
function FolderCard({ narrow, workspace, onFolder, onPickFolder }: { narrow: boolean; workspace: string | null; onFolder: (path: string) => void; onPickFolder: () => void }) {
  const t = useTranslations().videoApp;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const name = workspace ? workspaceName(workspace) : t.pickFolder;
  const others = open ? loadRecentWorkspaces().filter((p) => p !== workspace).slice(0, RECENT_FOLDERS) : [];
  const item = "flex w-full items-center gap-2 whitespace-nowrap rounded-[5px] px-2 py-1 text-left text-[13px] leading-5 text-text-100 hover:bg-bg-200";
  return (
    <div ref={ref} className="relative mb-1.5">
      <button
        type="button"
        // With no folder there is nothing to choose among yet.
        onClick={() => (workspace ? setOpen((o) => !o) : onPickFolder())}
        aria-haspopup={workspace ? "menu" : undefined}
        aria-expanded={workspace ? open : undefined}
        aria-label={narrow ? name : undefined}
        data-tooltip={narrow && !open ? name : undefined}
        className={cn("flex w-full items-center gap-2.5 rounded-[8px] border border-bg-300 bg-bg-100 text-left transition-colors hover:border-text-400", narrow ? "justify-center py-2" : "py-2 pl-2.5 pr-2")}
      >
        <Folder className="h-4 w-4 shrink-0 text-text-300" />
        {!narrow && (
          <>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[13px] font-medium leading-[18px] text-text-100">{name}</span>
              <span className="truncate text-[11.5px] leading-4 text-text-400">{t.folderHint}</span>
            </span>
            <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-text-400" />
          </>
        )}
      </button>
      {open && (
        <div data-mod-menu role="menu" aria-label={t.folderHint} className="absolute bottom-full left-0 z-50 mb-1.5 w-max min-w-full max-w-[320px] rounded-[8px] border border-bg-300 bg-bg-100 p-1 shadow-2xl">
          {others.map((p) => (
            <button key={p} type="button" role="menuitem" className={item} onClick={() => { setOpen(false); onFolder(p); }}>
              <Folder className="h-4 w-4 shrink-0 text-text-400" />
              <span className="min-w-0 truncate">{workspaceName(p)}</span>
            </button>
          ))}
          {others.length > 0 && <div className="mx-1 my-1 h-px bg-bg-300" />}
          <button type="button" role="menuitem" className={item} onClick={() => { setOpen(false); onPickFolder(); }}>
            <FolderOpen className="h-4 w-4 shrink-0 text-text-400" />
            {t.otherFolder}
          </button>
        </div>
      )}
    </div>
  );
}
