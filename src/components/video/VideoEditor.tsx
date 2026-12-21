import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronLeft, Download, Loader2, PanelLeft, PanelRight, Redo2, Square, Undo2, Upload, X, Wrench } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { runVideoCommandHere } from "@/lib/video/commands";
import { checkExternalChange, closeTimeline, getTimelineState, openTimeline, SHOW_CLIP_PROPERTIES_EVENT, timelineActions, useTimelineStore } from "@/lib/video/timelineStore";
import { getVideoSettings } from "@/lib/video/videoSettings";
import { readTimeline, writeTimeline, type VideoProjectInfo } from "@/lib/video/videoApi";
import { registerEditorShell, stopVideoAgent, useVideoAgentActivity } from "@/lib/video/videoControl";
import { shortcutAction, type ShortcutAction } from "@/lib/video/shortcuts";
import { Button } from "@/components/ui/button";
import { useFrameEdit } from "@/lib/video/frameTarget";
import { InspectorColumn } from "./inspector/InspectorColumn";
import { LibraryPanel, LibraryRail } from "./library/LibraryPanel";
import { LIBRARY_TABS } from "./library/libraryTab";
import { useNewMedia } from "./useNewMedia";
import { useEditorOpening } from "./editorOpening";
import { repairTimelineJson } from "./timelineRepair";
import { FormatMenu } from "./FormatMenu";
import { ProjectMenu } from "./ProjectMenu";
import { thumbnailUrl } from "./media";
import { RenameInput, type ThumbUpdates } from "./ProjectPicker";
import type { ProjectActions } from "./useProjectActions";
import { IconBtn, PlayerPane } from "./PlayerPane";
import { RecordChip, RecordHost } from "./record/RecordHost";
import { ReplaceHost } from "./replace/ReplaceHost";
import { MadeNotice } from "./templates/MadeNotice";
import { SilentNotice } from "./SilentNotice";
import { ShortsHost } from "./shorts/ShortsHost";
import { CompositionMenu } from "./CompositionMenu";
import { VersionsButton, VersionsHost } from "./versions/VersionsHost";
import { stopLooking } from "./versions/versionsStore";
import { RenderDialog } from "./render/RenderDialog";
import { RenderQueue } from "./render/RenderQueue";
import { isRenderActive, useRenderJobs } from "./render/renderJobs";
import { Timeline } from "./timeline/Timeline";
import { usePlayer } from "./usePlayer";
import { usePlayerKeys } from "./playerKeys";
import { GAP, NARROW_BIN, NARROW_INSPECTOR, railRow, railWidth, transportHeight, type EditorBox, type VideoSplit } from "./layoutBounds";
import { useVideoLayout } from "./useVideoLayout";
import { loadResume, trackResume } from "./projectResume";

/** The editor's areas are cards on its canvas. */
const CARD = "overflow-hidden rounded-[8px] bg-[var(--studio-card)]";

/** A side column open over the player, in a narrow editor. */
const DRAWER_WIDTH = 300;

/** Below this width the header's main button is only its icon. */
const NARROW_HEADER = 540;

/** What the keyboard does while an old version is on screen. */
const LOOKING_KEYS = new Set(["play", "frame-back", "frame-forward", "frame-back-ten", "frame-forward-ten", "start", "end", "shuttle-back", "shuttle-stop", "shuttle-forward"]);

/** From this width the header has room for "Saved" and the format's name. */
const ROOM_FOR_SAVED = 820;

export interface EditorStart {
  compositionId?: string;
  frame?: number;
}

interface Props {
  workspace: string;
  project: VideoProjectInfo;
  start: EditorStart | null;
  onBack: () => void;
  /** Rename, duplicate, delete… shared with the picker (VideoView owns them and the dialog). */
  projectActions: ProjectActions;
  /** False while the view is mounted but out of sight. */
  visible: boolean;
  /** A newer thumbnail than the project's, if one arrived. */
  thumbUpdate?: ThumbUpdates[string];
  /** The chat whose panel it is in. */
  chatId?: string;
}

export function VideoEditor({ workspace, project, start, onBack, projectActions, visible, thumbUpdate, chatId }: Props) {
  const t = useTranslations().videoPanel;
  const slug = project.slug;
  const [box, setBox] = useState<EditorBox>({ width: 1200, height: 900 });
  const { sizes, sides, range, dragging, startDrag, onSplitKey, reset, resize, toggle } = useVideoLayout(box);
  const { width } = box;
  const rootRef = useRef<HTMLDivElement>(null);
  const [renderOpen, setRenderOpen] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);

  /** "Repair": sorts clips and moves overlapping ones to new tracks in timeline.json (on disk),
   *  then opens it again ("open") or takes it as the outside change it was ("external"). */
  const repair = async (mode: "open" | "external") => {
    setRepairing(true);
    setRepairError(null);
    try {
      const r = repairTimelineJson(await readTimeline(workspace, slug));
      if (!r.ok) {
        setRepairError(t.repairFailed.replace("{error}", r.errors.slice(0, 4).join("\n")));
        return;
      }
      await writeTimeline(workspace, slug, r.json);
      if (mode === "open") await openTimeline(workspace, slug);
      else await checkExternalChange();
    } catch (e) {
      setRepairError(t.repairFailed.replace("{error}", e instanceof Error ? e.message : String(e)));
    } finally {
      setRepairing(false);
    }
  };
  const [queueOpen, setQueueOpen] = useState(false);
  const queueBtnRef = useRef<HTMLButtonElement>(null);

  const status = useTimelineStore((s) => s.status);
  const loadError = useTimelineStore((s) => s.error);
  const externalError = useTimelineStore((s) => s.externalError);
  const saveError = useTimelineStore((s) => s.saveError);
  const timeline = useTimelineStore((s) => s.timeline);
  const compositionId = useTimelineStore((s) => s.compositionId);
  const canUndo = useTimelineStore((s) => s.canUndo);
  const canRedo = useTimelineStore((s) => s.canRedo);
  /** An old version is on screen: it plays, and nothing in the editor changes it. */
  const looking = useTimelineStore((s) => s.viewing !== null);
  const inPoint = useTimelineStore((s) => s.inPoint);
  const outPoint = useTimelineStore((s) => s.outPoint);
  const comp = timeline?.compositions.find((c) => c.id === compositionId) ?? null;
  const activeRenders = useRenderJobs().filter((j) => j.workspace === workspace && j.slug === slug && isRenderActive(j)).length;

  useNewMedia(workspace, slug, status === "ready");
  useEditorOpening(workspace, slug, status === "ready");
  const player = usePlayer(workspace, slug, projectActions.serverEpoch, visible);
  // The poster shows the project's main composition; another one would flash the wrong picture.
  const poster = compositionId === project.compositions[0]?.id ? thumbnailUrl(thumbUpdate?.path ?? project.thumbnail, thumbUpdate?.version) : null;

  // Out of sight, another project's file watcher may have replaced ours: catch up on return.
  useEffect(() => {
    if (visible && getTimelineState().status === "ready") void checkExternalChange();
  }, [visible]);
  const { actions } = player;

  // Open the document once per project, where it was left (composition, playhead, zoom) unless
  // the agent's VideoOpen asked for a place; then keep remembering where it is.
  const startRef = useRef(start);
  useEffect(() => {
    let alive = true;
    let stopResume: (() => void) | null = null;
    const saved = loadResume(workspace, slug);
    const at = startRef.current;
    void openTimeline(workspace, slug, { compositionId: at?.compositionId ?? saved?.compositionId }).then(() => {
      if (!alive) return;
      const frame = at?.frame ?? (at?.compositionId ? undefined : saved?.frame);
      if (frame !== undefined) timelineActions.setPlayhead(frame);
      // Settings › Editor: the magnet as each video opens, and the tracks' size of one never opened.
      const defaults = getVideoSettings();
      timelineActions.setSnapping(defaults.snapping);
      timelineActions.restoreView({ trackSize: defaults.trackSize, ...saved });
      stopResume = trackResume(workspace, slug);
    });
    return () => {
      alive = false;
      stopResume?.();
      void closeTimeline();
    };
  }, [workspace, slug]);
  useEffect(() => {
    startRef.current = start;
    if (!start || getTimelineState().status !== "ready") return;
    if (start.compositionId) timelineActions.setComposition(start.compositionId);
    if (start.frame !== undefined) timelineActions.setPlayhead(start.frame);
  }, [start]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      // Hidden (display: none) measures zero: the layout stays as it was for when it returns.
      if (e.contentRect.width > 0) setBox({ width: e.contentRect.width, height: e.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // A column without room beside the player opens over it, one at a time.
  const [drawer, setDrawer] = useState<"bin" | "inspector" | null>(null);
  const over = { bin: width < NARROW_BIN, inspector: width < NARROW_INSPECTOR };
  // In a narrow editor the inspector opens over the video, where the handles it has just asked for are.
  const adjusting = useFrameEdit();
  const [adjusted, setAdjusted] = useState(adjusting);
  if (adjusted !== adjusting) {
    setAdjusted(adjusting);
    if (adjusting && over.inspector && drawer === "inspector") setDrawer(null);
  }
  const drawerOpen = drawer !== null && over[drawer];
  const showBin = over.bin ? drawer === "bin" : sides.showBin;
  const showInspector = over.inspector ? drawer === "inspector" : sides.showInspector;
  const togglePanel = (panel: "bin" | "inspector") => {
    if (over[panel]) setDrawer((d) => (d === panel ? null : panel));
    else toggle(panel === "bin" ? "binOpen" : "inspectorOpen");
  };

  // What the agent's video tools need of this editor; a ref, as it changes on every render.
  const shell = { visible, chatId, showBin, showInspector, togglePanel, sizes, resize, reset, back: onBack };
  const shellRef = useRef(shell);
  useEffect(() => { shellRef.current = shell; });

  // "Properties" in the timeline's clip menu brings the inspector back if it was folded away.
  useEffect(() => {
    const show = () => {
      if (!shellRef.current.showInspector) shellRef.current.togglePanel("inspector");
    };
    window.addEventListener(SHOW_CLIP_PROPERTIES_EVENT, show);
    return () => window.removeEventListener(SHOW_CLIP_PROPERTIES_EVENT, show);
  }, []);
  useEffect(
    () =>
      registerEditorShell({
        workspace,
        slug,
        get chat() { return shellRef.current.chatId; },
        visible: () => shellRef.current.visible && (rootRef.current?.getClientRects().length ?? 0) > 0,
        root: () => rootRef.current,
        panels: () => ({ bin: shellRef.current.showBin, inspector: shellRef.current.showInspector }),
        togglePanel: (panel) => shellRef.current.togglePanel(panel),
        timelineWidth: () => Math.max(0, (rootRef.current?.clientWidth ?? 0) - GAP * 2),
        layout: () => shellRef.current.sizes,
        setLayout: (patch) => {
          const s = shellRef.current;
          for (const kind of ["bin", "inspector", "timeline"] as const) {
            const px = patch[kind];
            if (typeof px === "number") s.resize(kind, px);
          }
        },
        resetLayout: () => {
          const s = shellRef.current;
          s.reset("bin");
          s.reset("inspector");
          s.reset("timeline");
        },
        back: () => shellRef.current.back(),
      }),
    [workspace, slug],
  );
  const agent = useVideoAgentActivity(workspace, slug);

  /** Transport keys work anywhere in the editor except while typing; the timeline handles its
   *  own keys first and marks them handled. */
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented) return;
    if (e.key === "Escape" && drawerOpen) {
      e.preventDefault();
      e.stopPropagation();
      return setDrawer(null);
    }
    const el = e.target as HTMLElement;
    if (el.closest("input, textarea, select, [contenteditable='true']")) return;
    const action = shortcutAction(e);
    if (!action || !runKey(action)) return;
    e.preventDefault();
    e.stopPropagation();
  };

  const runKey = (action: ShortcutAction): boolean => {
    if (looking) {
      if (action === "escape") {
        stopLooking();
        return true;
      }
      if (!LOOKING_KEYS.has(action)) return false;
    }
    switch (action) {
      case "undo": void runVideoCommandHere("history.undo"); break;
      case "redo": void runVideoCommandHere("history.redo"); break;
      case "play": actions.toggle(); break;
      case "frame-back": actions.step(-1); break;
      case "frame-forward": actions.step(1); break;
      case "frame-back-ten": actions.step(-10); break;
      case "frame-forward-ten": actions.step(10); break;
      case "start": actions.toStart(); break;
      case "end": actions.toEnd(); break;
      case "shuttle-back": actions.shuttle(-1); break;
      case "shuttle-stop": actions.stopShuttle(); break;
      case "shuttle-forward": actions.shuttle(1); break;
      // In, out and markers only need the playhead: they work from the player's buttons too.
      case "in": void runVideoCommandHere("timeline.markIn"); break;
      case "out": void runVideoCommandHere("timeline.markOut"); break;
      case "marker": void runVideoCommandHere("marker.toggle"); break;
      // Clip edits are the timeline's; fullscreen is the player pane's.
      default: return false;
    }
    return true;
  };
  usePlayerKeys("editor", (action) => {
    if (action === "escape" && drawerOpen) {
      setDrawer(null);
      return true;
    }
    return runKey(action);
  }, visible);

  /** The space between two cards, which drags their edge; its grip shows on hover. Above the
   *  player's iframe, which would swallow the mouse otherwise. */
  const splitter = (kind: VideoSplit) => {
    const row = kind === "timeline";
    const active = dragging === kind;
    const [min, max] = range(kind);
    const label = kind === "timeline" ? t.resizeTimeline : kind === "bin" ? t.resizeMedia : t.resizeInspector;
    return (
      <div
        role="separator"
        tabIndex={0}
        aria-orientation={row ? "horizontal" : "vertical"}
        aria-label={label}
        aria-valuenow={sizes[kind]}
        aria-valuemin={min}
        aria-valuemax={max}
        data-tooltip={dragging ? undefined : t.resizeHint}
        onMouseDown={startDrag(kind)}
        onKeyDown={onSplitKey(kind)}
        className={cn(
          "group relative z-20 shrink-0 outline-none",
          row ? "h-2 w-full cursor-row-resize" : "w-2 cursor-col-resize self-stretch",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors group-hover:bg-accent group-focus-visible:bg-accent",
            row ? "h-1 w-8" : "h-8 w-1",
            active ? "bg-accent" : "bg-text-400/25",
          )}
        />
      </div>
    );
  };

  return (
    <div ref={rootRef} tabIndex={-1} onKeyDown={onKeyDown} data-video-keys className="video-studio relative flex h-full min-h-0 flex-col bg-[var(--studio-canvas)] outline-none">
      <div className="flex h-12 shrink-0 items-center gap-1 px-2">
        <IconBtn label={t.backToProjects} onClick={onBack}>
          <ChevronLeft className="h-4 w-4" />
        </IconBtn>
        {projectActions.renaming === slug ? (
          <RenameInput initial={project.name} label={t.renameProject} onCommit={(name) => projectActions.rename(project, name)} onCancel={projectActions.cancelRename} className="w-[180px]" />
        ) : (
          <span onDoubleClick={project.kind === "remotion" ? undefined : () => projectActions.startRename(slug)} className="min-w-0 max-w-[220px] truncate text-[13.5px] font-semibold text-text-100">{project.name}</span>
        )}
        <ProjectMenu workspace={workspace} project={project} actions={projectActions} onError={setMenuError} versions={width < NARROW_HEADER && !!comp} />
        {timeline && comp && !looking && <CompositionMenu timeline={timeline} comp={comp} compact={width < ROOM_FOR_SAVED} />}
        {saveError ? (
          <span data-tooltip={saveError} className="ml-1 flex shrink-0 items-center text-amber-500">
            <AlertTriangle className="h-3.5 w-3.5" aria-label={saveError} />
          </span>
        ) : (
          comp && width >= ROOM_FOR_SAVED && <SavedNote />
        )}
        <span className="mx-1 h-4 w-px shrink-0 bg-bg-300" />
        <IconBtn label={t.undo} kbd="Ctrl+Z" onClick={() => void runVideoCommandHere("history.undo")} disabled={!canUndo}>
          <Undo2 className="h-[15px] w-[15px]" />
        </IconBtn>
        <IconBtn label={t.redo} kbd="Ctrl+Shift+Z" onClick={() => void runVideoCommandHere("history.redo")} disabled={!canRedo}>
          <Redo2 className="h-[15px] w-[15px]" />
        </IconBtn>
        {width >= NARROW_HEADER && <VersionsButton disabled={!comp} />}

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <RecordChip />
          {agent && (
            <span role="status" className="mr-1 flex shrink-0 items-center gap-1 rounded-[6px] bg-accent/10 py-0.5 pl-1.5 pr-0.5 text-[11.5px] text-text-200">
              <Loader2 className="h-3 w-3 animate-spin text-accent" />
              <span>{t.agentEditing}</span>
              <button type="button" onClick={() => stopVideoAgent(agent.chat)} aria-label={t.agentStop} data-tooltip={t.agentStop} className="flex h-5 w-5 items-center justify-center rounded-[4px] text-text-300 hover:bg-bg-200 hover:text-text-100">
                <Square className="h-2.5 w-2.5 fill-current" />
              </button>
            </span>
          )}
          {comp && <span inert={looking} className={looking ? "opacity-50" : undefined}><FormatMenu comp={comp} workspace={workspace} slug={slug} compact={width < ROOM_FOR_SAVED} /></span>}
          <span className="mx-1 h-4 w-px bg-bg-300" />
          <IconBtn label={t.toggleMedia} pressed={showBin} onClick={() => void runVideoCommandHere("view.panel", { panel: "bin" })}>
            <PanelLeft className="h-[15px] w-[15px]" />
          </IconBtn>
          <IconBtn label={t.toggleInspector} pressed={showInspector} onClick={() => void runVideoCommandHere("view.panel", { panel: "inspector" })}>
            <PanelRight className="h-[15px] w-[15px]" />
          </IconBtn>
          <div className="relative">
            <button
              ref={queueBtnRef}
              type="button"
              onClick={() => setQueueOpen((o) => !o)}
              aria-label={t.renders}
              aria-expanded={queueOpen}
              data-tooltip={queueOpen ? undefined : t.renders}
              className={cn(
                "relative flex h-7 w-7 items-center justify-center rounded-[6px] transition-colors",
                queueOpen ? "bg-bg-200 text-text-100" : "text-text-300 hover:bg-bg-200 hover:text-text-100",
              )}
            >
              {activeRenders > 0 ? <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" /> : <Download className="h-[15px] w-[15px]" />}
              {activeRenders > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-0.5 text-[9.5px] font-semibold text-bg-0">
                  {activeRenders}
                </span>
              )}
            </button>
            {queueOpen && <RenderQueue workspace={workspace} slug={slug} projectName={project.name} onClose={() => setQueueOpen(false)} anchorRef={queueBtnRef} />}
          </div>
          <Button variant="primary" className={cn("ml-1.5 h-[30px] font-semibold", width < NARROW_HEADER ? "px-2" : "px-3.5")} aria-label={t.render} onClick={() => setRenderOpen(true)} disabled={!comp || looking}>
            <Upload className="h-[15px] w-[15px]" />
            {width >= NARROW_HEADER && t.render}
          </Button>
        </div>
      </div>

      {status === "error" || (status !== "ready" && !timeline) ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          {status === "error" ? (
            <>
              <AlertTriangle className="h-5 w-5 text-red-500" />
              <p className="text-[13px] font-medium text-text-100">{t.timelineInvalid}</p>
              <pre className="max-h-48 max-w-lg overflow-auto whitespace-pre-wrap break-words rounded-[6px] bg-bg-200/60 px-2.5 py-2 text-left font-mono text-[11.5px] leading-snug text-text-200 custom-scrollbar">{loadError}</pre>
              {repairError && <p className="max-w-md whitespace-pre-wrap text-[12px] text-red-600 dark:text-red-400">{repairError}</p>}
              <div className="flex gap-2">
                <Button variant="primary" onClick={() => void repair("open")} disabled={repairing}>
                  {repairing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wrench className="h-3.5 w-3.5" />}
                  {t.repair}
                </Button>
                <Button variant="secondary" onClick={() => void openTimeline(workspace, slug)}>{t.retry}</Button>
              </div>
              <p className="max-w-md text-[11.5px] text-text-400">{t.repairHint}</p>
            </>
          ) : (
            <Loader2 className="h-5 w-5 animate-spin text-text-400" />
          )}
        </div>
      ) : (
        <>
          <VersionsHost workspace={workspace} slug={slug} visible={visible} />
          <MadeNotice workspace={workspace} slug={slug} />
          <SilentNotice workspace={workspace} slug={slug} />
          {menuError && (
            <div className="flex shrink-0 items-start gap-2 border-b border-red-500/30 bg-red-500/10 px-3 py-1.5">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
              <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[11.5px] leading-snug text-text-200">{menuError}</p>
              <button type="button" onClick={() => setMenuError(null)} aria-label={t.dismiss} className="rounded-[6px] p-0.5 text-text-400 hover:bg-bg-200 hover:text-text-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {externalError && (
            <div className="flex shrink-0 items-start gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
              <div className="min-w-0 flex-1">
                <p className="text-[11.5px] font-medium text-text-100">{t.timelineInvalidExternal}</p>
                <p className="whitespace-pre-wrap break-words font-mono text-[11px] leading-snug text-text-300">{externalError}</p>
                {repairError && <p className="whitespace-pre-wrap text-[11.5px] text-red-600 dark:text-red-400">{repairError}</p>}
              </div>
              <Button variant="secondary" className="h-6 px-2 text-[11.5px]" onClick={() => void repair("external")} disabled={repairing}>
                {repairing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wrench className="h-3 w-3" />}
                {t.repair}
              </Button>
            </div>
          )}
          <div className="relative flex min-h-0 flex-1 px-2">
            <nav aria-label={t.toggleMedia} className={cn(CARD, "mr-2 shrink-0")} style={{ width: railWidth(box) }}>
              <LibraryRail row={railRow(box, sizes.timeline, LIBRARY_TABS.length)} open={showBin} onToggle={() => void runVideoCommandHere("view.panel", { panel: "bin" })} />
            </nav>
            {showBin && !over.bin && (
              <>
                <aside inert={looking} className={cn(CARD, "min-w-0 shrink-0", looking && "opacity-50")} style={{ width: sizes.bin }}>
                  <LibraryPanel workspace={workspace} slug={slug} />
                </aside>
                {splitter("bin")}
              </>
            )}
            <main className="min-w-0 flex-1">
              <PlayerPane iframeRef={player.iframeRef} state={player.state} actions={actions} poster={poster} barHeight={transportHeight(box)} />
            </main>
            {showInspector && !over.inspector && (
              <>
                {splitter("inspector")}
                <aside inert={looking} className={cn(CARD, "min-w-0 shrink-0", looking && "opacity-50")} style={{ width: sizes.inspector }}>
                  <InspectorColumn workspace={workspace} slug={slug} />
                </aside>
              </>
            )}
            {((showBin && over.bin) || (showInspector && over.inspector)) && (
              <>
                <div aria-hidden className="absolute inset-y-0 z-30" style={{ left: railWidth(box) + GAP * 2, right: showInspector && !over.inspector ? sizes.inspector + GAP * 2 : 0 }} onPointerDown={() => setDrawer(null)} />
                <aside
                  inert={looking}
                  className={cn(CARD, "absolute inset-y-0 z-30 border border-bg-300 shadow-2xl", showInspector && over.inspector && "right-2")}
                  style={{
                    ...(showBin && over.bin ? { left: railWidth(box) + GAP * 2 } : {}),
                    width: Math.min(DRAWER_WIDTH, width - railWidth(box) - GAP * 3),
                  }}
                >
                  {showBin && over.bin ? <LibraryPanel workspace={workspace} slug={slug} /> : <InspectorColumn workspace={workspace} slug={slug} />}
                </aside>
              </>
            )}
          </div>
          {splitter("timeline")}
          <div className="min-h-0 shrink-0 px-2 pb-2">
            <div className={CARD} style={{ height: sizes.timeline }}>
              <Timeline />
            </div>
          </div>
        </>
      )}

      {dragging && (
        // Over the player's iframe the mouse would be lost mid-drag.
        <div data-drag-shield className={cn("fixed inset-0 z-[60]", dragging === "timeline" ? "cursor-row-resize" : "cursor-col-resize")} />
      )}

      <RecordHost workspace={workspace} slug={slug} visible={visible} />
      <ReplaceHost workspace={workspace} slug={slug} visible={visible} />
      <ShortsHost workspace={workspace} slug={slug} visible={visible} />
      {comp && (
        <RenderDialog
          open={renderOpen}
          onClose={() => setRenderOpen(false)}
          workspace={workspace}
          slug={slug}
          comp={comp}
          inPoint={inPoint}
          outPoint={outPoint}
          onStarted={() => setQueueOpen(true)}
        />
      )}
    </div>
  );
}

/** Whether the last edit is on disk; on its own, so an edit repaints this and not the editor. */
function SavedNote() {
  const t = useTranslations().videoPanel;
  const saved = useTimelineStore((s) => s.saved);
  return <span role="status" className="ml-1 shrink-0 text-[12px] text-text-400">{saved ? t.saved : t.saving}</span>;
}
