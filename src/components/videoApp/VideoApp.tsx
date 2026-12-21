import { useEffect, useRef, useState } from "react";
import { WindowControls } from "@/components/titlebar/WindowControls";
import { pathsOfDroppedFiles } from "@/components/video/media";
import { PublishHost } from "@/components/video/publish/PublishHost";
import { VideoView, type VideoHomeHost } from "@/components/video/VideoView";
import { useTranslations } from "@/lib/i18n";
import { lazyDialog } from "@/lib/lazyRetry";
import { getActiveModels, getModel } from "@/lib/models";
import { loadSelectedModel, loadSettings } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { createFromMedia, createProject, type VideoProjectInfo } from "@/lib/video/videoApi";
import { setVideoModelSource } from "@/lib/video/videoChats";
import { AccountButton } from "./AccountButton";
import { ChatColumn } from "./ChatColumn";
import { VideoModelDialogs } from "./chat/VideoModelDialogs";
import { VideoChatPane, type VideoFirstMessage } from "./chat/VideoChatPane";
import { isMediaFile, presetFor, projectNameFrom } from "./newProject";
import { ThemeScene } from "./ThemeScene";
import { useAgentOpen } from "./useAgentOpen";
import { useFolder } from "./useFolder";
import { useToolHost } from "./useToolHost";
import { useVideoAppOpen } from "./useVideoAppOpen";
import { VideoHome, type AskOptions, type NewVideoSpec } from "./VideoHome";
import type { VideoSettingsPage } from "./settings/videoSettingsNav";
import "./videoApp.css";

/** Loaded on the first open: it brings Nyxs' own Settings pages along. */
const VideoSettingsDialog = lazyDialog(() => import("./settings/VideoSettingsDialog"));

/** macOS draws its own window buttons over the bar's left end (video_window.rs). */
const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent);

/** What the start was asked to do, kept while there is no folder to do it in yet. */
type StartAction = { kind: "ask"; text: string; options: AskOptions } | { kind: "new"; spec: NewVideoSpec };

/** The session the chat column shows, and the project it was for. */
interface ShownSession {
  slug: string;
  id: string;
  title: string;
}

/** Nyxs Video's window (video.html): its title bar, as Nyxs' own (36 px, the frame's colour, the
 *  window's buttons at the right), and under it the start, or an open project with its chat on the
 *  left and the editor on the right. */
export function VideoApp() {
  const tp = useTranslations().videoPanel;
  const folder = useFolder();
  const { workspace, setWorkspace } = folder;
  /** Asked for with no folder: it goes on once the user has picked one. */
  const [afterFolder, setAfterFolder] = useState<StartAction | null>(null);
  const [project, setProject] = useState<VideoProjectInfo | null>(null);
  const [session, setSession] = useState<ShownSession | null>(null);
  /** What the start's composer asked for, waiting for the project it makes to open. */
  const [firstMessage, setFirstMessage] = useState<VideoFirstMessage | null>(null);
  /** The Settings page shown, while Settings is open. */
  const [settingsAt, setSettingsAt] = useState<VideoSettingsPage | null>(null);
  const open = workspace && project ? project : null;
  const chatId = open && session?.slug === open.slug ? session.id : undefined;

  useToolHost(chatId);
  useVideoAppOpen(workspace, setWorkspace);
  // The chat whose agent opened this project shows in the column, not the project's own session.
  const agentOpen = useAgentOpen(chatId, workspace, setWorkspace);
  const paneChat = open && agentOpen?.slug === open.slug ? agentOpen.chat : undefined;
  // What the editor asks a model on its own (translating subtitles) uses the one picked here.
  useEffect(() => {
    setVideoModelSource(() => {
      const settings = loadSettings();
      const model = getModel(loadSelectedModel(), settings) ?? getActiveModels(settings)[0];
      return model ? { modelId: model.id, settings } : null;
    });
  }, []);

  const startBlank = (host: VideoHomeHost, ws: string, spec: Extract<NewVideoSpec, { from: "blank" }>) => {
    const name = tp.namePlaceholder;
    void host.make(name, () => createProject(ws, name, presetFor(spec.format, spec.duration)));
  };

  /** A project for what was asked (from the media attached, or empty in the chips' format), whose
   *  chat opens with the request as its first message. */
  const ask = async (host: VideoHomeHost, ws: string, text: string, o: AskOptions) => {
    const media = o.files.filter((f) => isMediaFile(f.file));
    const name = projectNameFrom(text) || tp.namePlaceholder;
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
    else if (action.spec.from === "blank") startBlank(host, ws, action.spec);
    else void host.openVideoFile();
  };

  const home = (host: VideoHomeHost) => (
    <div className="h-full overflow-y-auto custom-scrollbar">
      <VideoHome
        workspace={host.workspace}
        library={host}
        pending={host.pending}
        onDismissPending={host.dismissPending}
        notice={host.notice}
        onOpenProject={(path) => {
          const p = host.projects?.find((x) => x.path === path);
          if (p) host.open(p.slug);
        }}
        onNewVideo={(spec) => run(host, { kind: "new", spec })}
        onAsk={(text, options) => run(host, { kind: "ask", text, options })}
        onPickFolder={() => void folder.choose()}
      />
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
              folder.projectOpen(!!p);
              // Back at the start, a request that never reached its chat is dropped.
              if (!p) setFirstMessage(null);
            }}
          />
        </div>
      </main>
      <PublishHost />
      <VideoModelDialogs />
      {settingsAt && <VideoSettingsDialog initial={settingsAt} workspace={workspace} onClose={() => setSettingsAt(null)} />}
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
