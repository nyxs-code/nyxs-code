import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { WindowControls } from "@/components/titlebar/WindowControls";
import { TooltipLayer } from "@/components/TooltipLayer";
import { pathsOfDroppedFiles } from "@/components/video/media";
import { openEditorWith, type EditorOpening } from "@/components/video/editorOpening";
import { PublishHost } from "@/components/video/publish/PublishHost";
import { VideoView, type VideoHomeHost } from "@/components/video/VideoView";
import { busyChats, subscribeBusyChats } from "@/lib/busyChats";
import { useTranslations } from "@/lib/i18n";
import { lazyDialog } from "@/lib/lazyRetry";
import { useReportContext } from "@/lib/reportContext";
import { useInstalledVersion } from "@/lib/useInstalledVersion";
import { cn } from "@/lib/utils";
import { createFromMedia, createProject, type VideoProjectInfo } from "@/lib/video/videoApi";
import { AccountButton } from "./AccountButton";
import { ChatColumn } from "./ChatColumn";
import { VideoModelDialogs } from "./chat/VideoModelDialogs";
import { VideoChatPane, type VideoFirstMessage } from "./chat/VideoChatPane";
import { VideoChats } from "./chat/VideoChats";
import type { ComposerHandle } from "./home/HomeComposer";
import { HomeVeil } from "./home/HomeVeil";
import { IDEAS } from "./home/ideas";
import { PendingNotice } from "./home/PendingNotice";
import { pickFilesFor, type QuickAction } from "./home/quickTools";
import { useLookText, type StartLook } from "./home/startLook";
import type { AskOptions } from "./home/types";
import { isMediaFile, nameOfFile, presetFor, projectNameFrom } from "./newProject";
import type { NewProject, PageHost, VideoPage } from "./pageHost";
import { ThemeScene } from "./ThemeScene";
import { useAgentOpen } from "./useAgentOpen";
import { useFolder } from "./useFolder";
import { useNotificationOpen } from "./useNotificationOpen";
import { useVideoAppOpen } from "./useVideoAppOpen";
import { VideoHome } from "./VideoHome";
import { VideosPage } from "./VideosPage";
import { VideoSidebar } from "./VideoSidebar";
import type { VideoSettingsPage } from "./settings/videoSettingsNav";
import { registerWindowShell } from "@/lib/video/windowShell";
import "./videoApp.css";

/** Loaded on the first open: it brings Nyxs' own Settings pages along. */
const VideoSettingsDialog = lazyDialog(() => import("./settings/VideoSettingsDialog"));
const ChangelogModal = lazyDialog(() => import("@/components/ChangelogModal").then((m) => ({ default: m.ChangelogModal })));
const TemplatesPage = lazyDialog(() => import("./pages/TemplatesPage").then((m) => ({ default: m.TemplatesPage })));
const LibraryPage = lazyDialog(() => import("./pages/LibraryPage").then((m) => ({ default: m.LibraryPage })));
const ChannelPage = lazyDialog(() => import("./pages/ChannelPage").then((m) => ({ default: m.ChannelPage })));

/** Nyxs Video's chats open no views beside the editor, which the error reports would name. */
const NO_VIEWS: string[] = [];
const busyCount = () => busyChats().size;

/** macOS draws its own window buttons over the bar's left end. */
const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent);

/** What a page was asked to do, kept while there is no folder to do it in yet. */
type StartAction = { kind: "ask"; text: string; options: AskOptions } | { kind: "new"; o: NewProject } | { kind: "quick"; action: QuickAction } | { kind: "existing" };

/** The session the chat column shows, and the project it was for. */
interface ShownSession {
  slug: string;
  id: string;
  title: string;
}

/** Nyxs Video's window (video.html): its title bar, as Nyxs' own (36 px, the frame's colour, the
 *  window's buttons at the right), and under it the sidebar and its pages, or an open project with its
 *  chat on the left and the editor on the right. */
export function VideoApp() {
  // Around the window, so an agent goes on while no project, or another one, is open.
  return (
    <VideoChats>
      <VideoWindow />
    </VideoChats>
  );
}

function VideoWindow() {
  const t = useTranslations().videoApp;
  const version = useInstalledVersion();
  const folder = useFolder();
  const { workspace, switchTo } = folder;
  /** Asked for with no folder: it goes on once the user has picked one. */
  const [afterFolder, setAfterFolder] = useState<StartAction | null>(null);
  const [project, setProject] = useState<VideoProjectInfo | null>(null);
  const [session, setSession] = useState<ShownSession | null>(null);
  /** What the start's composer asked for, waiting for the project it makes to open. */
  const [firstMessage, setFirstMessage] = useState<VideoFirstMessage | null>(null);
  /** The Settings page shown, while Settings is open. */
  const [settingsAt, setSettingsAt] = useState<VideoSettingsPage | null>(null);
  /** The page behind the open project too: closing it goes back there. */
  const [page, setPage] = useState<VideoPage>("home");
  const [look, setLook] = useState<StartLook>({ format: "vertical", duration: 30 });
  const lookText = useLookText(look);
  const [whatsNew, setWhatsNew] = useState(false);
  const composer = useRef<ComposerHandle | null>(null);
  const open = workspace && project ? project : null;
  const chatId = open && session?.slug === open.slug ? session.id : undefined;

  useVideoAppOpen(workspace, switchTo);
  useNotificationOpen(workspace, switchTo);
  // The chat whose agent opened this project shows in the column, not the project's own session.
  const agentOpen = useAgentOpen(chatId, workspace, switchTo);
  const paneChat = open && agentOpen?.slug === open.slug ? agentOpen.chat : undefined;
  const working = useSyncExternalStore(subscribeBusyChats, busyCount);
  useReportContext(settingsAt ? "video:settings" : open ? "video:editor" : `video:${page}`, NO_VIEWS, working);

  // What the agent reads of the window, and moves: a ref, as it changes on every render.
  const windowNow = useRef({ page, folder, settingsAt });
  useEffect(() => {
    windowNow.current = { page, folder, settingsAt };
  });
  useEffect(
    () =>
      registerWindowShell({
        page: () => windowNow.current.page,
        goTo: setPage,
        folder: () => windowNow.current.folder.workspace,
        switchFolder: (path) => windowNow.current.folder.switchTo(path),
        settings: () => windowNow.current.settingsAt,
        openSettings: (at) => setSettingsAt(at as VideoSettingsPage | null),
      }),
    [],
  );

  /** Makes a project and leaves in its editor what it was made for. */
  const make = (host: VideoHomeHost, ws: string, name: string, create: () => Promise<VideoProjectInfo>, opening?: EditorOpening) =>
    host.make(name, async () => {
      const made = await create();
      if (opening) openEditorWith({ workspace: ws, slug: made.slug }, opening);
      return made;
    });

  const startNew = (host: VideoHomeHost, ws: string, o: NewProject) => {
    const name = o.name || t.untitled;
    void make(host, ws, name, () => (o.make ? o.make(ws) : createProject(ws, name, presetFor(look.format, look.duration))), o.opening);
  };

  /** A quick action: its files first, then a video with them and the editor with its tool ready. */
  const quick = async (host: VideoHomeHost, ws: string, action: QuickAction) => {
    const paths = await pickFilesFor(action, t);
    if (!paths) return;
    if (!paths.length) return startNew(host, ws, { opening: action.tool });
    void make(host, ws, nameOfFile(paths[0]), () => createFromMedia(ws, paths), action.tool);
  };

  /** A project for what was asked (from the media attached, or empty in the chips' format), whose
   *  chat opens with the request as its first message. */
  const ask = async (host: VideoHomeHost, ws: string, text: string, o: AskOptions) => {
    const media = o.files.filter((f) => isMediaFile(f.file));
    const name = projectNameFrom(text) || t.untitled;
    // Set before the project opens: the chat column mounts with it.
    setFirstMessage({ text, model: o.model, effort: o.effort, files: o.files.filter((f) => !media.includes(f)), pastedContent: o.pastedContent, format: o.format, duration: o.duration });
    const made = await host.make(
      name,
      media.length
        ? async () => createFromMedia(ws, await pathsOfDroppedFiles(ws, media.map((f) => f.file)), name)
        : () => createProject(ws, name, presetFor(o.format, o.duration)),
    );
    if (!made) setFirstMessage(null);
  };

  const run = (host: VideoHomeHost, action: StartAction) => {
    const ws = host.workspace;
    if (!ws) {
      // Nyxs Video has nowhere to put the video yet: the folder first, then what was asked.
      setAfterFolder(action);
      void folder.choose().then((picked) => {
        if (!picked) setAfterFolder(null);
      });
      return;
    }
    if (action.kind === "ask") void ask(host, ws, action.text, action.options);
    else if (action.kind === "new") startNew(host, ws, action.o);
    else if (action.kind === "quick") void quick(host, ws, action.action);
    else void host.openVideoFile();
  };

  /** The composer, from any page: its page first, then `then` once it is on screen. */
  const atComposer = (then: (c: ComposerHandle) => void) => {
    setPage("home");
    requestAnimationFrame(() => composer.current && then(composer.current));
  };

  const pageHost = (host: VideoHomeHost): PageHost => ({
    workspace: host.workspace,
    projects: host.projects,
    thumbs: host.thumbs,
    openProject: (slug, opening) => {
      if (opening && host.workspace) openEditorWith({ workspace: host.workspace, slug }, opening);
      host.open(slug);
    },
    newProject: (o = {}) => run(host, { kind: "new", o }),
    startIdea: (id) => {
      const idea = IDEAS.find((i) => i.id === id);
      if (!idea) return;
      setLook({ format: idea.format, duration: idea.duration });
      atComposer((c) => c.fill(t[idea.prompt]));
    },
    goTo: setPage,
  });

  const pickFolder = () => void folder.choose();
  const home = (host: VideoHomeHost) => {
    const forPage = pageHost(host);
    const blank = { about: lookText, onClick: () => forPage.newProject() };
    const editExisting = () => run(host, { kind: "existing" });
    // Why no video can open yet (Node.js missing, the engine installing), over whichever page.
    const notice = host.notice && (
      <div className="mx-auto w-full max-w-[968px] px-6 pt-6">
        <div className="h-72 overflow-hidden rounded-[8px] border border-bg-300 bg-bg-100">{host.notice}</div>
      </div>
    );
    return (
      <div className="flex h-full">
        <VideoSidebar
          page={page}
          onPage={setPage}
          onNew={() => atComposer((c) => c.focus())}
          projects={host.projects}
          onOpen={host.open}
          workspace={host.workspace}
          onFolder={(path) => void folder.switchTo(path)}
          onPickFolder={pickFolder}
          version={version}
          onWhatsNew={() => setWhatsNew(true)}
        />
        {/* A card set in the window's frame, as Nyxs' main area (App.tsx). */}
        <div className="video-page-card relative min-w-0 flex-1 overflow-hidden rounded-tl-[10px] border-l border-t border-bg-300">
          <span aria-hidden className="app-card-corner z-10" />
          <HomeVeil column="960px" />
          {/* The start stays behind the other pages: what was being written there isn't lost. */}
          <div data-file-drop-zone className="relative h-full" hidden={page !== "home"}>
            <div className="h-full overflow-y-auto custom-scrollbar">
              {notice}
              <VideoHome
                host={host}
                page={forPage}
                look={look}
                onLook={setLook}
                composerRef={composer}
                onAsk={(text, options) => run(host, { kind: "ask", text, options })}
                onQuickAction={(action) => run(host, { kind: "quick", action })}
                onEditExisting={editExisting}
                onPickFolder={pickFolder}
              />
            </div>
          </div>
          {page !== "home" && (
            <div key={page} className="h-full overflow-y-auto custom-scrollbar">
              {notice}
              {page === "videos" && <VideosPage host={host} blank={blank} onEditExisting={editExisting} onPickFolder={pickFolder} />}
              {page === "templates" && <TemplatesPage host={forPage} />}
              {page === "library" && <LibraryPage host={forPage} />}
              {page === "channel" && <ChannelPage host={forPage} />}
            </div>
          )}
          {host.pending && <PendingNotice pending={host.pending} onDismiss={host.dismissPending} />}
        </div>
        {afterFolder && host.workspace && (
          <RunOnce
            run={() => {
              setAfterFolder(null);
              run(host, afterFolder);
            }}
          />
        )}
      </div>
    );
  };

  return (
    // Its own stacking context: the theme's picture (-z-10) sits over the window's color.
    <div className="isolate flex h-screen flex-col overflow-hidden bg-bg-0 text-text-100">
      <ThemeScene />
      <div
        data-tauri-drag-region
        className={cn("relative z-[60] flex h-9 shrink-0 select-none items-center justify-between bg-bg-frame pl-3", isMac ? "pl-[78px] pr-2" : "pr-0")}
      >
        <div data-tauri-drag-region className="flex min-w-0 items-center gap-2">
          <img src="/nyxs-video.png" alt="" width={16} height={16} draggable={false} className="shrink-0" />
          <span data-tauri-drag-region className="shrink-0 text-[13px] font-medium text-text-100">
            Nyxs Video
          </span>
          {chatId && session?.title && (
            <span data-tauri-drag-region className="ml-[17px] min-w-0 truncate text-[14px] leading-5 text-text-100">
              {session.title}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center">
          <AccountButton onOpenSettings={(page) => setSettingsAt(page ?? "editor")} />
          <WindowControls />
        </div>
      </div>
      {/* data-side-chat-area: the themes style the composer only inside it (night.css, ink.css). */}
      <main data-side-chat-area className="flex min-h-0 flex-1 overflow-hidden">
        {open && workspace && (
          <ChatColumn>
            <VideoChatPane
              key={`${workspace}|${open.slug}|${paneChat ?? ""}`}
              workspace={workspace}
              chatId={paneChat}
              project={{ slug: open.slug, name: open.name, path: open.path }}
              firstMessage={firstMessage}
              onFirstMessageSent={() => setFirstMessage(null)}
              onSession={(s) => setSession(s && { slug: open.slug, ...s })}
            />
          </ChatColumn>
        )}
        <div className={cn("min-w-0 flex-1", open && "border-l border-bg-300")}>
          <VideoView
            workspace={workspace}
            chatId={chatId}
            home={home}
            onProjectChange={(p) => {
              setProject(p);
              // Back at the start, a request that never reached its chat is dropped.
              if (!p) setFirstMessage(null);
            }}
          />
        </div>
      </main>
      <PublishHost />
      <VideoModelDialogs />
      <TooltipLayer />
      {whatsNew && <ChangelogModal open onClose={() => setWhatsNew(false)} />}
      {settingsAt && <VideoSettingsDialog page={settingsAt} onPage={setSettingsAt} workspace={workspace} onClose={() => setSettingsAt(null)} />}
    </div>
  );
}

/** Runs `run` once it is drawn: what was asked before a folder existed, now that the Video view
 *  has it. */
function RunOnce({ run }: { run: () => void }) {
  const done = useRef(false);
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    latest.current();
  }, []);
  return null;
}
