import { useVideoAgentClips } from "@/lib/video/videoControl";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  AlertTriangle,
  Blend,
  Check,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Crop,
  Eye,
  EyeOff,
  Film,
  Gauge,
  Flag,
  Keyboard,
  Lock,
  LockOpen,
  Magnet,
  Maximize2,
  MoreHorizontal,
  Pencil,
  Plus,
  RectangleVertical,
  Replace,
  Rows3,
  Scissors,
  SlidersHorizontal,
  ListFilter,
  MessageSquare,
  RotateCcw,
  Snowflake,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  ZoomIn,
  Unlink,
  ZoomOut,
} from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { runVideoCommandHere } from "@/lib/video/commands";
import { cn } from "@/lib/utils";
import type { Clip, TimelineComment, Track, TrackKind } from "@/lib/video/timelineSchema";
import { addCommentTo, commentsOf, removeCommentIn, reopenCommentIn, resolveCommentIn } from "@/lib/video/comments";
import { TRACK_KINDS, newId } from "@/lib/video/timelineSchema";
import * as ops from "@/lib/video/timelineOps";
import { heldPicture } from "@/lib/video/holdFrame";
import { registerTimelineScroll } from "@/lib/video/timelineScroll";
import { isMediaClip } from "@/lib/video/replaceClip";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  flushSave,
  getPlayhead,
  getTimelineState,
  subscribePlayhead,
  takeZoomRestored,
  timelineActions,
  useComposition,
  usePlayhead,
  useSelection,
  useTimeline,
  useTimelineStore,
} from "@/lib/video/timelineStore";
import { TRACK_SIZES } from "@/lib/video/trackHeights";
import { revealClipSection } from "@/lib/video/inspectorFocus";
import { useTranscriptSelectionFrames } from "@/lib/video/transcriptSelection";
import { useSilencePreview } from "@/lib/video/silencePreview";
import { askNyxsAboutVideo, selectionOf, type VideoSelection } from "@/lib/video/editorSelection";
import { CLIP_INSET, HEADER_WIDTH, RULER_HEIGHT, fitZoom, laneWidthFor, layoutRows, playheadLeft, rowAt, visibleClips } from "./geometry";
import { TimelineClip } from "./TimelineClip";
import { TimelineRuler } from "./TimelineRuler";
import { TrackHeader } from "./TrackHeader";
import { ContextMenu, ShortcutsPopover, type MenuItem } from "./TimelineMenus";
import { shortcutAction, type ShortcutAction } from "@/lib/video/shortcuts";
import { BeatButton } from "./BeatButton";
import { RecordLane } from "../record/RecordLane";
import { SilenceButton } from "./SilenceButton";
import { TOOLBAR_BUTTON, TOOLBAR_NAME } from "./toolbar";
import { AskNyxsBox } from "./AskNyxsBox";
import { TimelineCommentBox } from "./TimelineCommentBox";
import { useTimelineInteractions, type Insertion, type MarqueeRect } from "./interactions";
import { ReorderNotice } from "./ReorderNotice";
import { tellReordered } from "./reorderTold";
import {
  VIDEO_ASSET_MIME,
  VIDEO_CAPTION_STYLE_MIME,
  VIDEO_CLIP_MIME,
  VIDEO_COLOR_MIME,
  VIDEO_MOTION_MIME,
  VIDEO_MOVE_MIME,
  VIDEO_SOUND_MIME,
  VIDEO_TEXT_MOTION_MIME,
  VIDEO_TRANSITION_MIME,
  assetBeingDragged,
  hasTimelineDragData,
} from "./dnd";
import { hasOsFiles, pathsOfDroppedFiles } from "../media";
import { usePlayerKeys } from "../playerKeys";
import { draggedFiles, dropPlan, kindOfMime, type DraggedMedia } from "../replace/dropPlan";
import { ReplaceTarget } from "../replace/DropHint";
import { clipBox } from "../replace/clipElement";
import { DropStatus } from "../replace/DropStatus";
import { addFiles, openReplace, replaceableSelection, replaceWith, replaceWithFile } from "../replace/replaceActions";
import { openLibrary } from "../library/openLibrary";
import { longEnough, openShorts } from "../shorts/shortsActions";
import { placeStretch } from "../search/stretch";
import { openShots } from "../search/shotsPanel";
import { ShotsPopover } from "../search/ShotsPopover";
import type { Stretch } from "@/lib/video/footageSearch";
import { droppedSubtitles, importSubtitles } from "../library/captionLanguageActions";
import { dropSound, type SoundDrag } from "../library/soundActions";
import { applyMotion } from "../library/motionActions";
import { applyMove, applyTextAnimation } from "../library/moveActions";
import type { MoveCard, MoveSide } from "../library/moveCards";
import { applyTransition } from "../library/transitionActions";
import { applyColor } from "../library/colorActions";
import { applyCaptionStyle } from "../library/captionActions";
import type { CaptionStyleId } from "@/lib/video/captionStyles";
import { focusClipText } from "../library/textActions";
import type { MediaProject } from "./mediaCache";

/** Rendering window granularity: the visible range snaps to this many px (plus a margin), so
 *  scrolling re-renders the clips only every so often. */
const VIEW_QUANTUM = 256;

type MenuState =
  | { kind: "clip"; x: number; y: number; clipId: string }
  | { kind: "lane"; x: number; y: number; frame: number; trackId?: string }
  | { kind: "track"; x: number; y: number; trackId: string }
  | { kind: "marker"; x: number; y: number; markerId: string }
  | { kind: "ruler"; x: number; y: number; frame: number }
  | { kind: "comment"; x: number; y: number; commentId: string }
  | { kind: "addTrack"; x: number; y: number }
  | { kind: "more"; x: number; y: number };

function isTypingTarget(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null;
  return !!node && (node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.isContentEditable);
}

export interface TimelineProps {
  className?: string;
}

/**
 * The multi-track timeline editor. Reads and edits the store in `timelineStore.ts`; the panel
 * opens the project (`openTimeline`) and mounts this in its bottom area.
 */
export function Timeline({ className }: TimelineProps) {
  const agentClips = useVideoAgentClips();
  const { videoTimeline: t, videoPanel: tp } = useTranslations();
  const timeline = useTimeline();
  const comp = useComposition();
  const selection = useSelection();
  const project = useTimelineStore((s) => s.project);
  const status = useTimelineStore((s) => s.status);
  const loadError = useTimelineStore((s) => s.error);
  const externalError = useTimelineStore((s) => s.externalError);
  const saveError = useTimelineStore((s) => s.saveError);
  const zoom = useTimelineStore((s) => s.zoom);
  const looking = useTimelineStore((s) => s.viewing !== null);
  const snapping = useTimelineStore((s) => s.snapping);
  const inPoint = useTimelineStore((s) => s.inPoint);
  const outPoint = useTimelineStore((s) => s.outPoint);
  const hasClipboard = useTimelineStore((s) => s.hasClipboard);
  const compositionId = useTimelineStore((s) => s.compositionId);
  const trackSize = useTimelineStore((s) => s.trackSize);
  const trackHeights = useTimelineStore((s) => s.trackHeights);

  const rootRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const lanesRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState({ left: 0, right: 2048, width: 0, height: 0 });
  const [guide, setGuide] = useState<number | null>(null);
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);
  const [insertion, setInsertion] = useState<Insertion | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  // "Ask Nyxs…" is open: where it was asked from and the selection frozen at that click.
  const [ask, setAsk] = useState<{ x: number; y: number; selection: VideoSelection; initialText?: string } | null>(null);
  // The note being written or edited, where the user right-clicked.
  const [commentBox, setCommentBox] = useState<{ x: number; y: number; frame: number; commentId?: string; initial?: string } | null>(null);
  const [editingTrack, setEditingTrack] = useState<string | null>(null);
  const [editingMarker, setEditingMarker] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [dropRow, setDropRow] = useState<string | null>(null);
  /** The clip whose file what is being dragged would replace. */
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const zoomAnchor = useRef<{ frame: number; offset: number } | null>(null);
  const transcriptCut = useTranscriptSelectionFrames();
  const silenceCut = useSilencePreview();

  const focus = useCallback(() => rootRef.current?.focus({ preventScroll: true }), []);
  const [dragging, setDragging] = useState(false);
  const act = useTimelineInteractions({ lanes: lanesRef, scroller: scrollerRef, setGuide, setMarquee, setInsertion, onReordered: tellReordered, focus, setDragging });

  const mediaProject = useMemo<MediaProject | null>(() => (project ? { workspace: project.workspace, slug: project.slug } : null), [project]);
  const assets = useMemo(() => new Map((timeline?.assets ?? []).map((a) => [a.id, a])), [timeline?.assets]);
  const selected = useMemo(() => new Set(selection.clipIds), [selection.clipIds]);
  const layout = useMemo(() => (comp ? layoutRows(comp, { trackSize, trackHeights }) : { rows: [], height: 0 }), [comp, trackSize, trackHeights]);
  // Clips that start right where the previous clip of their track ends: a transition can join them.
  const joined = useMemo(() => {
    const out = new Set<string>();
    for (const tr of comp?.tracks ?? []) {
      for (let i = 1; i < tr.clips.length; i++) if (ops.clipEnd(tr.clips[i - 1]) === tr.clips[i].from) out.add(tr.clips[i].id);
    }
    return out;
  }, [comp]);

  const duration = comp?.durationInFrames ?? 0;
  const fps = comp?.fps ?? 30;
  const laneWidth = laneWidthFor(duration, zoom, view.width, dragging);
  const lanesHeight = Math.max(layout.height + 48, view.height - RULER_HEIGHT);

  // Visible window in lane px, quantized.
  const updateView = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const width = el.clientWidth - HEADER_WIDTH;
    const left = Math.max(0, Math.floor(el.scrollLeft / VIEW_QUANTUM) * VIEW_QUANTUM - VIEW_QUANTUM);
    const right = Math.ceil((el.scrollLeft + width) / VIEW_QUANTUM) * VIEW_QUANTUM + VIEW_QUANTUM;
    setView((v) => (v.left === left && v.right === right && v.width === width && v.height === el.clientHeight ? v : { left, right, width, height: el.clientHeight }));
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateView);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(updateView);
    ro.observe(el);
    updateView();
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [updateView, status]);

  const fit = useCallback(() => {
    const el = scrollerRef.current;
    const c = getTimelineState();
    const comp = c.timeline && c.compositionId ? ops.getComposition(c.timeline, c.compositionId) : undefined;
    if (!el || !comp) return;
    timelineActions.setZoom(fitZoom(comp.durationInFrames, el.clientWidth - HEADER_WIDTH), true);
    el.scrollLeft = 0;
  }, []);

  useEffect(
    () =>
      registerTimelineScroll({
        to: (frame) => {
          const el = scrollerRef.current;
          if (el) el.scrollLeft = Math.max(0, frame * getTimelineState().zoom - 32);
        },
        shown: () => {
          const el = scrollerRef.current;
          const { zoom } = getTimelineState();
          return el ? [Math.floor(el.scrollLeft / zoom), Math.floor((el.scrollLeft + el.clientWidth - HEADER_WIDTH) / zoom)] : [0, 0];
        },
      }),
    [],
  );

  // Fit the whole composition when a project or composition opens.
  useEffect(() => {
    if (status !== "ready" || !compositionId) return;
    const id = requestAnimationFrame(() => {
      // A project reopens at the zoom it was left at; everything else opens fitted.
      if (!takeZoomRestored()) fit();
    });
    return () => cancelAnimationFrame(id);
  }, [status, compositionId, project, fit]);

  // Another window size, a side panel dragged: a timeline that showed everything still does.
  useEffect(() => {
    if (view.width > 0 && getTimelineState().zoomFitted) fit();
  }, [view.width, fit]);

  // Keep the frame under the pointer in place while Ctrl+wheel zooms.
  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    const el = scrollerRef.current;
    if (!anchor || !el) return;
    zoomAnchor.current = null;
    el.scrollLeft = Math.max(0, anchor.frame * zoom - anchor.offset);
  }, [zoom]);

  const zoomAround = useCallback((nextZoom: number, clientX?: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
    const r = el.getBoundingClientRect();
    const offset = clientX === undefined ? (el.clientWidth - HEADER_WIDTH) / 2 : clientX - r.left - HEADER_WIDTH;
    const frame = (el.scrollLeft + offset) / getTimelineState().zoom;
    zoomAnchor.current = { frame, offset };
    timelineActions.setZoom(z);
  }, []);

  // Ctrl+wheel zoom needs a non-passive listener to stop the page from zooming.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomAround(getTimelineState().zoom * Math.exp(-e.deltaY * 0.0015), e.clientX);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAround, status]);

  // Follow the playhead while the player plays: page to it when it leaves the view.
  useEffect(
    () =>
      subscribePlayhead((frame, source) => {
        const el = scrollerRef.current;
        if (source !== "player" || !el) return;
        const x = frame * getTimelineState().zoom;
        const width = el.clientWidth - HEADER_WIDTH;
        if (x < el.scrollLeft || x > el.scrollLeft + width - 16) el.scrollLeft = Math.max(0, x - 32);
      }),
    [],
  );

  const kindName = useCallback((kind: TrackKind) => t.kinds[kind], [t]);
  const newTrackName = useCallback(
    (kind: TrackKind) => {
      const c = getTimelineState();
      const comp = c.timeline && c.compositionId ? ops.getComposition(c.timeline, c.compositionId) : undefined;
      const n = (comp?.tracks.filter((tr) => tr.kind === kind).length ?? 0) + 1;
      return `${kindName(kind)} ${n}`;
    },
    [kindName],
  );

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (isTypingTarget(e.target)) return;
    const action = shortcutAction(e);
    if (!action || !runKey(action)) return;
    e.preventDefault();
    e.stopPropagation();
  };

  const runKey = (action: ShortcutAction): boolean => {
    // The editor has the keys that work with an old version on screen.
    if (looking || !comp) return false;
    const step = action === "frame-back-ten" || action === "frame-forward-ten" ? 10 : 1;
    switch (action) {
      case "undo": void runVideoCommandHere("history.undo"); break;
      case "redo": void runVideoCommandHere("history.redo"); break;
      case "copy": void runVideoCommandHere("clip.copy"); break;
      case "cut": void runVideoCommandHere("clip.cut"); break;
      case "paste": void runVideoCommandHere("clip.paste"); break;
      case "duplicate": void runVideoCommandHere("clip.duplicateSelection"); break;
      case "select-all": void runVideoCommandHere("selection.all"); break;
      case "split": void runVideoCommandHere("clip.splitAtPlayhead"); break;
      case "delete": void runVideoCommandHere("clip.deleteSelection"); break;
      case "ripple-delete": void runVideoCommandHere("clip.deleteSelection", { ripple: true }); break;
      case "marker": void runVideoCommandHere("marker.toggle"); break;
      case "replace": {
        const id = replaceableSelection();
        const box = id && clipBox(id);
        if (id) openReplace(id, box ? box.left : 0, box ? box.bottom + 4 : 0);
        break;
      }
      case "in": void runVideoCommandHere("timeline.markIn"); break;
      case "out": void runVideoCommandHere("timeline.markOut"); break;
      case "frame-back":
      case "frame-forward":
      case "frame-back-ten":
      case "frame-forward-ten": {
        const delta = (action === "frame-back" || action === "frame-back-ten" ? -1 : 1) * step;
        if (selection.clipIds.length) timelineActions.nudge(delta);
        else timelineActions.setPlayhead(getPlayhead() + delta);
        break;
      }
      case "escape": void runVideoCommandHere("selection.clear"); break;
      case "help": setShortcutsOpen((o) => !o); break;
      // Transport keys belong to the editor around the timeline: it lets them through.
      default: return false;
    }
    return true;
  };
  usePlayerKeys("timeline", runKey);

  // The selection as it is at the click, frozen: later changes while the box is open don't alter
  // what the message says.
  const askSelection = useCallback((extra?: { clipIds?: readonly string[]; point?: { frame: number; trackId?: string | null }; markerId?: string | null; commentId?: string | null }): VideoSelection | null => {
    const s = getTimelineState();
    const c = s.timeline && s.compositionId ? ops.getComposition(s.timeline, s.compositionId) : undefined;
    if (!s.timeline || !c) return null;
    return selectionOf(s.timeline, c, {
      slug: s.project?.slug ?? "",
      clipIds: extra?.clipIds ?? s.selection.clipIds,
      playhead: getPlayhead(),
      inPoint: s.inPoint,
      outPoint: s.outPoint,
      point: extra?.point,
      markerId: extra?.markerId,
      commentId: extra?.commentId,
    });
  }, []);
  const askNyxs = useCallback(
    (x: number, y: number, extra?: { clipIds?: readonly string[]; point?: { frame: number; trackId?: string | null }; markerId?: string | null; commentId?: string | null }) => {
      const selection = askSelection(extra);
      if (selection) setAsk({ x, y, selection });
    },
    [askSelection],
  );

  const openClipMenu = useCallback((e: ReactMouseEvent, clipId: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (!getTimelineState().selection.clipIds.includes(clipId)) timelineActions.select([clipId]);
    setMenu({ kind: "clip", x: e.clientX, y: e.clientY, clipId });
  }, []);
  const openTrackMenu = useCallback((trackId: string, x: number, y: number) => {
    timelineActions.selectTrack(trackId);
    setMenu({ kind: "track", x, y, trackId });
  }, []);
  const openMarkerMenu = useCallback((e: ReactMouseEvent, markerId: string) => {
    e.preventDefault();
    e.stopPropagation();
    timelineActions.selectMarker(markerId);
    setMenu({ kind: "marker", x: e.clientX, y: e.clientY, markerId });
  }, []);
  const openCommentMenu = useCallback((e: ReactMouseEvent, comment: TimelineComment) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ kind: "comment", x: e.clientX, y: e.clientY, commentId: comment.id });
  }, []);
  // The comment goes in the selection, so "resolve it" cannot mean another one.
  const askAboutComment = useCallback(
    (comment: TimelineComment, x: number, y: number) => {
      const selection = askSelection({ clipIds: [], commentId: comment.id });
      if (selection) setAsk({ x, y, selection, initialText: t.commentAskText });
    },
    [askSelection, t.commentAskText],
  );
  const writeComment = useCallback((frame: number, note: string) => {
    timelineActions.apply((tl, cid) => addCommentTo(tl, cid, { frame, note, author: "user" }).timeline);
  }, []);
  const changeCommentNote = useCallback((commentId: string, note: string) => {
    void runVideoCommandHere("comment.update", { comment: commentId, note });
  }, []);

  const defaultTransition = useCallback((clipId: string) => {
    const c = getTimelineState();
    const comp = c.timeline && c.compositionId ? ops.getComposition(c.timeline, c.compositionId) : undefined;
    void runVideoCommandHere("clip.transition", { clip_id: clipId, kind: "fade", durationInFrames: Math.round((comp?.fps ?? 30) / 2) });
  }, []);
  const removeTransition = useCallback((clipId: string) => void runVideoCommandHere("clip.transition", { clip_id: clipId, kind: "none" }), []);
  const deleteKeyframe = useCallback((clipId: string, frame: number) => timelineActions.removeKeyframes(clipId, frame), []);
  const toggleTrackFlag = useCallback((trackId: string, flag: "hidden" | "muted" | "locked") => {
    const c = getTimelineState();
    const comp = c.timeline && c.compositionId ? ops.getComposition(c.timeline, c.compositionId) : undefined;
    const track = comp?.tracks.find((tr) => tr.id === trackId);
    if (track) void runVideoCommandHere("track.set", { track_id: trackId, [flag]: !track[flag] });
  }, []);
  const setTrackVolume = useCallback((trackId: string, volume: number) => timelineActions.setTrackProps(trackId, { volume }, `volume:${trackId}`), []);
  const renameTrack = useCallback((trackId: string, name: string) => {
    void runVideoCommandHere("track.rename", { track_id: trackId, name });
    setEditingTrack(null);
  }, []);
  const resetTrackHeight = useCallback((trackId: string) => void runVideoCommandHere("track.height", { track_id: trackId, height: null }), []);
  const selectTrack = useCallback((trackId: string) => void runVideoCommandHere("selection.track", { track_id: trackId }), []);
  const renameMarker = useCallback((markerId: string, label: string) => {
    void runVideoCommandHere("marker.update", { marker_id: markerId, label });
    setEditingMarker(null);
  }, []);

  const draggedMedia = (assetId: string | null): DraggedMedia | null => {
    const asset = assetId ? assets.get(assetId) : undefined;
    const clip = asset && comp ? ops.clipFromAsset(asset, comp, 0) : null;
    return asset ? { kind: asset.kind, assetId: asset.id, frames: clip?.durationInFrames } : null;
  };
  const clearDrop = () => {
    setDropRow(null);
    setDropOn(null);
    setGuide(null);
  };
  const onDragOver = (e: ReactDragEvent) => {
    const files = hasOsFiles(e);
    if (!files && !hasTimelineDragData(e.dataTransfer)) return;
    e.preventDefault();
    // The chat composer listens for files dragged over the window; here they are for the video.
    if (files) e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    const p = act.lanePoint(e);
    const row = p.y < layout.height ? rowAt(layout.rows, p.y) : null;
    const media = files ? draggedFiles(e.dataTransfer) : e.dataTransfer.types.includes(VIDEO_ASSET_MIME) ? draggedMedia(assetBeingDragged()) : null;
    const plan = dropPlan(row?.track ?? null, Math.max(0, p.x / zoom), zoom, media);
    setDropOn(plan.kind === "replace" ? plan.clipId : null);
    setDropRow(plan.kind === "replace" ? null : row?.track.id ?? null);
    setGuide(plan.kind === "add" ? plan.frame : null);
  };
  /** Files from the system: one over the middle of a clip replaces its file, the rest are added. */
  const dropFiles = (files: File[], track: Track | null, at: number) => {
    const workspace = project?.workspace;
    if (!workspace || !files.length) return;
    const paths = () => pathsOfDroppedFiles(workspace, files);
    const kind = files.length === 1 ? kindOfMime(files[0].type) : null;
    const plan = dropPlan(track, at, zoom, kind && { kind });
    if (plan.kind === "replace") void replaceWithFile([plan.clipId], paths);
    else void addFiles(paths, files.length, { frame: Math.round(at), trackId: track?.id ?? null }, newTrackName);
  };
  const onDrop = (e: ReactDragEvent) => {
    clearDrop();
    const subtitles = droppedSubtitles(e.dataTransfer.files);
    if (subtitles) {
      e.preventDefault();
      e.stopPropagation();
      openLibrary("captions");
      void importSubtitles(subtitles);
      return;
    }
    const files = hasOsFiles(e);
    if ((!files && !hasTimelineDragData(e.dataTransfer)) || !timeline) return;
    e.preventDefault();
    focus();
    const p = act.lanePoint(e);
    const frame = Math.max(0, Math.round(p.x / zoom));
    const row = p.y < layout.height ? rowAt(layout.rows, p.y) : null;
    const trackId = row?.track.id ?? null;
    if (files) {
      e.stopPropagation();
      dropFiles(Array.from(e.dataTransfer.files), row?.track ?? null, Math.max(0, p.x / zoom));
      return;
    }
    try {
      const assetData = e.dataTransfer.getData(VIDEO_ASSET_MIME);
      if (assetData) {
        const { assetId, stretch } = JSON.parse(assetData) as { assetId: string; stretch?: Stretch };
        const asset = timeline.assets.find((a) => a.id === assetId);
        if (stretch) {
          placeStretch(assetId, stretch, trackId, frame);
          return;
        }
        const plan = dropPlan(row?.track ?? null, Math.max(0, p.x / zoom), zoom, draggedMedia(assetId));
        if (plan.kind === "replace") {
          replaceWith([plan.clipId], assetId);
          return;
        }
        const kind: TrackKind = asset?.kind === "audio" ? "audio" : "video";
        timelineActions.placeAsset(assetId, trackId, frame, newTrackName(kind));
        return;
      }
      const soundData = e.dataTransfer.getData(VIDEO_SOUND_MIME);
      if (soundData) {
        // Made by the same code as the agent's sfx and music tools; the bin shows its progress.
        void dropSound(JSON.parse(soundData) as SoundDrag, frame, (err) => (err instanceof Error ? err.message : String(err)));
        return;
      }
      const motionData = e.dataTransfer.getData(VIDEO_MOTION_MIME);
      if (motionData) {
        // A camera move goes on the clip under the pointer, as keyframe {action: "preset"} does.
        const target = row?.track.clips.find((c) => frame >= c.from && frame < c.from + c.durationInFrames);
        if (target) applyMotion((JSON.parse(motionData) as { preset: string }).preset, [target.id], frame);
        return;
      }
      const moveData = e.dataTransfer.getData(VIDEO_MOVE_MIME);
      const textMotionData = e.dataTransfer.getData(VIDEO_TEXT_MOTION_MIME);
      if (moveData || textMotionData) {
        // On the clip under the pointer, as effect {action: "animate"} does; selected, so its settings are at hand.
        const target = row?.track.clips.find((c) => frame >= c.from && frame < c.from + c.durationInFrames);
        const ids = target ? [target.id] : [];
        const { side, card } = JSON.parse(moveData || "{}") as { side: MoveSide; card: MoveCard };
        if (moveData ? applyMove(side, card, ids) : applyTextAnimation((JSON.parse(textMotionData) as { id: string }).id, ids)) timelineActions.select(ids);
        return;
      }
      const transitionData = e.dataTransfer.getData(VIDEO_TRANSITION_MIME);
      if (transitionData) {
        // Into the clip under the pointer, as set_transition does.
        const target = row?.track.clips.find((c) => frame >= c.from && frame < c.from + c.durationInFrames);
        if (target) applyTransition((JSON.parse(transitionData) as { kind: string }).kind, [target.id]);
        return;
      }
      const colorData = e.dataTransfer.getData(VIDEO_COLOR_MIME);
      if (colorData) {
        // On the clip under the pointer, as effect {action: "style"} does.
        const target = row?.track.clips.find((c) => frame >= c.from && frame < c.from + c.durationInFrames);
        if (target) applyColor((JSON.parse(colorData) as { style: string }).style, [target.id]);
        return;
      }
      const captionData = e.dataTransfer.getData(VIDEO_CAPTION_STYLE_MIME);
      if (captionData) {
        // On the clip under the pointer: a captions clip is restyled, a video or audio one is
        // transcribed. Anywhere else, the selection decides, as a double click does.
        const target = row?.track.clips.find((c) => frame >= c.from && frame < c.from + c.durationInFrames);
        void applyCaptionStyle((JSON.parse(captionData) as { style: CaptionStyleId }).style, target?.id);
        return;
      }
      const clipData = e.dataTransfer.getData(VIDEO_CLIP_MIME);
      if (clipData) {
        const clip = JSON.parse(clipData) as Clip;
        const placed = { ...clip, id: newId("clip"), from: frame } as Clip;
        // A dropped title gets its text field focused, to type over the sample.
        if (timelineActions.placeClip(placed, trackId, newTrackName(ops.trackKindForClip(clip.type))) && clip.type === "text") focusClipText();
      }
    } catch {
      // A malformed payload from another drag source: ignore it.
    }
  };

  /** Holds the clip's picture at the playhead for 2 s. */
  const freezeAtPlayhead = async (clipId: string) => {
    const { project: open } = getTimelineState();
    const clip = comp && ops.locateClip(comp, clipId)?.clip;
    if (!open || !comp || clip?.type !== "video") return;
    const frame = getPlayhead();
    try {
      const still = await heldPicture(open.workspace, open.slug, comp, clip, frame, flushSave);
      if (still) timelineActions.freezeFrame(clipId, frame, still, Math.round(fps * 2));
      setActionError(null);
    } catch (e) {
      setActionError(t.freezeFailed.replace("{error}", e instanceof Error ? e.message : String(e)));
    }
  };

  const menuItems = (m: MenuState): (MenuItem | null)[] => {
    const c = comp;
    if (!c) return [];
    switch (m.kind) {
      case "clip": {
        const loc = ops.locateClip(c, m.clipId);
        const locked = !!loc?.track.locked;
        const ph = getPlayhead();
        const canSplit = selection.clipIds.some((id) => {
          const clip = ops.locateClip(c, id)?.clip;
          return !!clip && clip.from < ph && ops.clipEnd(clip) > ph;
        });
        const prev = ops.adjacentPrev(c, m.clipId);
        const clip = loc?.clip;
        const replace: MenuItem[] = clip && isMediaClip(clip) ? [{ label: tp.replaceMenu, icon: Replace, kbd: "R", disabled: locked, onSelect: () => openReplace(m.clipId, m.x, m.y) }] : [];
        const footage: (MenuItem | null)[] =
          clip?.type === "video"
            ? [
                ...replace,
                {
                  label: t.detachAudio,
                  icon: Unlink,
                  disabled: locked || (clip.playbackRate ?? 1) !== 1 || clip.volume === 0,
                  onSelect: () => timelineActions.detachAudio(m.clipId, newTrackName("audio")),
                },
                {
                  label: t.freezeFrame,
                  icon: Snowflake,
                  disabled: locked || ph < clip.from || ph >= ops.clipEnd(clip),
                  onSelect: () => void freezeAtPlayhead(m.clipId),
                },
                {
                  label: t.speed,
                  icon: Gauge,
                  disabled: locked,
                  onSelect: () => revealClipSection(m.clipId, "speed"),
                  chips: [0.5, 1, 1.5, 2].map((rate) => ({
                    label: `${rate}×`,
                    active: (clip.playbackRate ?? 1) === rate,
                    onSelect: () => timelineActions.setClipSpeed(m.clipId, rate),
                  })),
                },
                { label: tp.shotsMenu, icon: Film, disabled: locked, onSelect: () => openShots(m.clipId, m.x, m.y) },
                ...(longEnough(assets.get(clip.assetId)) ? [{ label: tp.shortsMenu, icon: RectangleVertical, onSelect: () => void openShorts(clip.assetId) }] : []),
                null,
              ]
            : replace.length
              ? [...replace, null]
              : [];
        return [
          { label: t.askNyxs, icon: Sparkles, onSelect: () => askNyxs(m.x, m.y) },
          null,
          { label: t.splitAtPlayhead, icon: Scissors, kbd: "S", disabled: !canSplit || locked, onSelect: () => void runVideoCommandHere("clip.splitAtPlayhead") },
          { label: t.duplicate, icon: CopyPlus, kbd: "Ctrl+D", disabled: locked, onSelect: () => void runVideoCommandHere("clip.duplicateSelection") },
          { label: t.copy, icon: Copy, kbd: "Ctrl+C", onSelect: () => void runVideoCommandHere("clip.copy") },
          { label: t.trimToInOut, icon: Crop, disabled: locked || (inPoint === null && outPoint === null), onSelect: () => void runVideoCommandHere("timeline.trimToInOut") },
          null,
          ...footage,
          loc?.clip.transitionIn
            ? { label: t.removeTransition, disabled: locked, onSelect: () => removeTransition(m.clipId) }
            : { label: t.addTransition, disabled: locked || !prev, onSelect: () => defaultTransition(m.clipId) },
          { label: t.properties, icon: ListFilter, onSelect: () => void runVideoCommandHere("clip.showProperties", { clip_id: m.clipId }) },
          null,
          { label: t.delete, icon: Trash2, kbd: "Del", danger: true, disabled: locked, onSelect: () => void runVideoCommandHere("clip.deleteSelection") },
          { label: t.rippleDelete, kbd: "Shift+Del", danger: true, disabled: locked, onSelect: () => void runVideoCommandHere("clip.deleteSelection", { ripple: true }) },
        ];
      }
      case "lane":
        return [
          { label: t.askNyxs, icon: Sparkles, onSelect: () => askNyxs(m.x, m.y, { clipIds: [], point: { frame: m.frame, trackId: m.trackId ?? null } }) },
          null,
          {
            label: t.pasteHere,
            icon: ClipboardPaste,
            kbd: "Ctrl+V",
            disabled: !hasClipboard,
            onSelect: () => void runVideoCommandHere("clip.paste", { frame: m.frame }),
          },
          {
            label: t.addMarker,
            icon: Flag,
            onSelect: () => void runVideoCommandHere("marker.add", { frame: m.frame }),
          },
          { label: t.addComment, icon: MessageSquare, onSelect: () => setCommentBox({ x: m.x, y: m.y, frame: m.frame }) },
        ];
      case "track": {
        const track = c.tracks.find((tr) => tr.id === m.trackId);
        if (!track) return [];
        const sound = track.kind === "audio" || track.kind === "video";
        return [
          track.hidden
            ? { label: t.showTrack, icon: Eye, onSelect: () => toggleTrackFlag(track.id, "hidden") }
            : { label: t.hideTrack, icon: EyeOff, onSelect: () => toggleTrackFlag(track.id, "hidden") },
          ...(sound
            ? [
                track.muted
                  ? { label: t.unmuteTrack, icon: Volume2, onSelect: () => toggleTrackFlag(track.id, "muted") }
                  : { label: t.muteTrack, icon: VolumeX, onSelect: () => toggleTrackFlag(track.id, "muted") },
              ]
            : []),
          track.locked
            ? { label: t.unlockTrack, icon: LockOpen, onSelect: () => toggleTrackFlag(track.id, "locked") }
            : { label: t.lockTrack, icon: Lock, onSelect: () => toggleTrackFlag(track.id, "locked") },
          ...(sound
            ? [{ label: t.volume, icon: SlidersHorizontal, onSelect: () => {}, slider: { value: track.volume ?? 1, max: 2, onChange: (v: number) => setTrackVolume(track.id, v) } }]
            : []),
          null,
          { label: t.renameTrack, icon: Pencil, onSelect: () => setEditingTrack(m.trackId) },
          ...TRACK_KINDS.map((kind) => ({
            label: t.addTrackAbove.replace("{kind}", kindName(kind)),
            icon: Plus,
            onSelect: () => {
              const index = c.tracks.findIndex((tr) => tr.id === m.trackId) + 1;
              void runVideoCommandHere("track.add", { kind, name: newTrackName(kind), index });
            },
          })),
          null,
          { label: t.deleteTrack, icon: Trash2, danger: true, onSelect: () => void runVideoCommandHere("track.remove", { track_id: m.trackId }) },
        ];
      }
      case "marker":
        return [
          { label: t.askNyxs, icon: Sparkles, onSelect: () => askNyxs(m.x, m.y, { clipIds: [], markerId: m.markerId }) },
          null,
          { label: t.renameMarker, icon: Pencil, onSelect: () => setEditingMarker(m.markerId) },
          { label: t.deleteMarker, icon: Trash2, danger: true, onSelect: () => void runVideoCommandHere("marker.remove", { marker_id: m.markerId }) },
        ];
      case "ruler":
        return [
          { label: t.askNyxs, icon: Sparkles, onSelect: () => askNyxs(m.x, m.y, { clipIds: [], point: { frame: m.frame } }) },
          { label: t.addComment, icon: MessageSquare, onSelect: () => setCommentBox({ x: m.x, y: m.y, frame: m.frame }) },
        ];
      case "comment": {
        const comment = commentsOf(c).find((x) => x.id === m.commentId);
        if (!comment) return [];
        return [
          { label: t.askNyxs, icon: Sparkles, onSelect: () => askAboutComment(comment, m.x, m.y) },
          { label: t.commentEdit, icon: Pencil, onSelect: () => setCommentBox({ x: m.x, y: m.y, frame: comment.frame, commentId: comment.id, initial: comment.note }) },
          comment.resolution
            ? { label: t.commentReopen, icon: RotateCcw, onSelect: () => timelineActions.apply((tl, cid) => reopenCommentIn(tl, cid, comment.id)) }
            : { label: t.commentResolve, icon: Check, onSelect: () => timelineActions.apply((tl, cid) => resolveCommentIn(tl, cid, comment.id, "user")) },
          null,
          { label: t.delete, icon: Trash2, danger: true, onSelect: () => timelineActions.apply((tl, cid) => removeCommentIn(tl, cid, comment.id)) },
        ];
      }
      case "addTrack":
        return TRACK_KINDS.map((kind) => ({
          label: kindName(kind),
          icon: Plus,
          onSelect: () => void runVideoCommandHere("track.add", { kind, name: newTrackName(kind) }),
        }));
      case "more":
        return [
          { label: t.addMarker, icon: Flag, kbd: "M", onSelect: () => void runVideoCommandHere("marker.toggle") },
          {
            label: t.trackHeight,
            icon: Rows3,
            onSelect: () => {},
            chips: TRACK_SIZES.map((size) => ({ label: size.toUpperCase(), active: trackSize === size, onSelect: () => void runVideoCommandHere("view.trackSize", { size }) })),
          },
          { label: t.zoomFit, icon: Maximize2, onSelect: fit },
          null,
          { label: t.shortcuts, icon: Keyboard, kbd: "?", onSelect: () => setShortcutsOpen(true) },
        ];
    }
  };

  if (status !== "ready" || !comp) {
    return (
      <div className={cn("flex h-full items-center justify-center bg-bg-100 text-[12px] text-text-400", className)}>
        {status === "error" ? (
          <span role="alert" className="flex max-w-[480px] items-start gap-2 whitespace-pre-wrap text-danger">
            <AlertTriangle className="mt-px h-4 w-4 shrink-0" />
            {t.loadError.replace("{error}", loadError ?? "")}
          </span>
        ) : status === "loading" ? (
          t.loading
        ) : (
          t.noProject
        )}
      </div>
    );
  }

  const noClip = selection.clipIds.length === 0;
  const inShade = inPoint !== null || outPoint !== null;
  const zoomSlider = (Math.log(zoom) - Math.log(MIN_ZOOM)) / (Math.log(MAX_ZOOM) - Math.log(MIN_ZOOM));

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label={t.label}
      className={cn("relative flex h-full min-h-0 flex-col bg-bg-100 outline-none", className)}
    >
      <ReorderNotice />
      <div inert={looking} className={cn("@container/bar flex h-[42px] shrink-0 items-center gap-0.5 px-2", looking && "opacity-50")}>
        <ToolbarButton text={t.split} label={t.splitAtPlayhead} kbd="S" icon={Scissors} onClick={() => void runVideoCommandHere("clip.splitAtPlayhead")} />
        <ToolbarButton text={t.delete} label={t.delete} kbd="Del" icon={Trash2} disabled={noClip} onClick={() => void runVideoCommandHere("clip.deleteSelection")} />
        <ToolbarButton text={t.duplicate} label={t.duplicate} kbd="Ctrl+D" icon={Copy} disabled={noClip} onClick={() => void runVideoCommandHere("clip.duplicateSelection")} />
        <span className="mx-1 h-4 w-px shrink-0 bg-bg-300" />
        {project && <SilenceButton workspace={project.workspace} slug={project.slug} comp={comp} />}
        {project && <BeatButton workspace={project.workspace} slug={project.slug} comp={comp} />}
        <ToolbarButton
          text={t.askNyxs.replace("…", "")}
          label={t.askNyxs}
          icon={Sparkles}
          accent
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            askNyxs(r.left, r.bottom + 4);
          }}
        />
        <DropStatus />
        {actionError && !externalError && !saveError && (
          <span role="alert" className="ml-2 flex min-w-0 items-center gap-1.5 truncate text-[11.5px] text-danger" data-tooltip={actionError}>
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{actionError}</span>
          </span>
        )}
        {(externalError || saveError) && (
          <span
            role="alert"
            className="ml-2 flex min-w-0 items-center gap-1.5 truncate text-[11.5px] text-warning"
            data-tooltip={externalError ?? saveError ?? undefined}
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{externalError ? t.externalError : t.saveError}</span>
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <ToolbarButton label={t.snapping} icon={Magnet} active={snapping} onClick={() => void runVideoCommandHere("view.snapping", { on: !snapping })} />
          <ToolbarButton label={t.zoomOut} icon={ZoomOut} onClick={() => zoomAround(zoom / 1.5)} />
          <input
            type="range"
            min={0}
            max={1}
            step={0.001}
            value={zoomSlider}
            aria-label={t.zoom}
            onChange={(e) => zoomAround(Math.exp(Math.log(MIN_ZOOM) + Number(e.target.value) * (Math.log(MAX_ZOOM) - Math.log(MIN_ZOOM))))}
            className="mx-1 hidden h-1 w-24 cursor-pointer accent-[var(--text-100)] @[560px]/bar:block"
          />
          <ToolbarButton label={t.zoomIn} icon={ZoomIn} onClick={() => zoomAround(zoom * 1.5)} />
          <button
            ref={moreRef}
            type="button"
            aria-label={t.moreOptions}
            aria-haspopup="menu"
            aria-expanded={menu?.kind === "more"}
            data-tooltip={menu?.kind === "more" ? undefined : t.moreOptions}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ kind: "more", x: r.right - 240, y: r.bottom + 4 });
            }}
            className={cn(TOOLBAR_BUTTON, "w-7 justify-center px-0", menu?.kind === "more" ? "bg-bg-200 text-text-100" : "text-text-300 hover:bg-bg-200 hover:text-text-100")}
          >
            <MoreHorizontal className="h-[15px] w-[15px]" />
          </button>
          <ShortcutsPopover t={t} anchorRef={moreRef} open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        </div>
      </div>

      <div ref={scrollerRef} className="relative min-h-0 flex-1 overflow-auto [scrollbar-width:thin]">
        <div className="relative" style={{ width: HEADER_WIDTH + laneWidth, minHeight: RULER_HEIGHT + lanesHeight }}>
          {/* An old version is only looked at: anywhere on it moves the playhead. */}
          {looking && <div className="absolute inset-0 z-40 cursor-default" onPointerDown={act.rulerPointerDown} onContextMenu={(e) => e.preventDefault()} />}
          <div className="sticky top-0 z-30 flex" style={{ height: RULER_HEIGHT }}>
            <div className="sticky left-0 z-30 flex shrink-0 items-center justify-center bg-bg-100" style={{ width: HEADER_WIDTH }}>
              <button
                type="button"
                aria-label={t.addTrack}
                aria-haspopup="menu"
                data-tooltip={menu?.kind === "addTrack" ? undefined : t.addTrack}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenu({ kind: "addTrack", x: r.left, y: r.bottom + 4 });
                }}
                className="flex h-6 w-7 items-center justify-center rounded-[5px] text-text-400 hover:bg-bg-200 hover:text-text-100"
              >
                <Plus className="h-[15px] w-[15px]" />
              </button>
            </div>
            <TimelineRuler
              width={laneWidth}
              zoom={zoom}
              fps={fps}
              durationInFrames={duration}
              viewLeft={view.left}
              viewRight={view.right}
              markers={comp.markers}
              selectedMarkerId={selection.markerId}
              editingMarkerId={editingMarker}
              comments={commentsOf(comp)}
              selectedCommentId={null}
              onRulerContextMenu={(e) => setMenu({ kind: "ruler", x: e.clientX, y: e.clientY, frame: Math.round(act.frameAt(e)) })}
              onCommentContextMenu={openCommentMenu}
              onCommentAsk={askAboutComment}
              onCommentEdit={(comment, x, y) => setCommentBox({ x, y, frame: comment.frame, commentId: comment.id, initial: comment.note })}
              onCommentResolve={(comment) => timelineActions.apply((tl, cid) => resolveCommentIn(tl, cid, comment.id, "user"))}
              onCommentReopen={(comment) => timelineActions.apply((tl, cid) => reopenCommentIn(tl, cid, comment.id))}
              inPoint={inPoint}
              outPoint={outPoint}
              markerLabel={t.marker}
              onScrubStart={act.rulerPointerDown}
              onMarkerPointerDown={act.markerPointerDown}
              onMarkerContextMenu={openMarkerMenu}
              onMarkerEdit={setEditingMarker}
              onMarkerRename={renameMarker}
            />
          </div>

          <div className="flex">
            <div className="sticky left-0 z-20 shrink-0 bg-bg-100" style={{ width: HEADER_WIDTH, minHeight: lanesHeight }}>
              {layout.rows.map((row) => (
                <TrackHeader
                  key={row.track.id}
                  track={row.track}
                  height={row.height}
                  selected={selection.trackId === row.track.id}
                  editing={editingTrack === row.track.id}
                  t={t}
                  onSelect={selectTrack}
                  onEdit={setEditingTrack}
                  onRename={renameTrack}
                  onToggle={toggleTrackFlag}
                  onReorderStart={act.trackReorderStart}
                  onResizeStart={act.trackResizeStart}
                  onResetHeight={resetTrackHeight}
                  onMenu={openTrackMenu}
                />
              ))}
            </div>

            <div
              ref={lanesRef}
              data-lanes
              data-making-room={insertion ? "" : undefined}
              // Layers of its own: scrolled away, nothing in it is drawn over the track icons.
              className="group/lanes relative isolate"
              style={{ width: laneWidth, height: lanesHeight }}
              onPointerDown={act.lanePointerDown}
              onContextMenu={(e) => {
                e.preventDefault();
                const row = rowAt(layout.rows, act.lanePoint(e).y);
                setMenu({ kind: "lane", x: e.clientX, y: e.clientY, frame: Math.round(act.frameAt(e)), ...(row ? { trackId: row.track.id } : {}) });
              }}
              onDragOver={onDragOver}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) clearDrop();
              }}
              onDrop={onDrop}
            >
              <div className="pointer-events-none absolute inset-y-0 right-0 rounded-l-[6px] bg-[var(--studio-well,var(--bg-200))] opacity-60" style={{ left: duration * zoom }} />
              {layout.rows.map((row) => {
                const fromFrame = view.left / zoom;
                const toFrame = view.right / zoom;
                return (
                  <div
                    key={row.track.id}
                    className={cn(
                      "absolute inset-x-0",
                      row.track.locked && "bg-[repeating-linear-gradient(135deg,transparent_0_6px,color-mix(in_srgb,var(--bg-300)_45%,transparent)_6px_7px)]",
                      dropRow === row.track.id && "bg-accent/10",
                    )}
                    style={{ top: row.top, height: row.height }}
                  >
                    {insertion?.trackId === row.track.id && <InsertionPlace at={insertion} zoom={zoom} />}
                    {visibleClips(row.track.clips, fromFrame, toFrame).map((clip) => {
                      const isSel = selected.has(clip.id);
                      return (
                        <TimelineClip
                          key={clip.id}
                          agentTouched={agentClips.includes(clip.id)}
                          clip={clip}
                          asset={"assetId" in clip ? assets.get(clip.assetId) : undefined}
                          project={mediaProject}
                          fps={fps}
                          zoom={zoom}
                          height={row.height}
                          selected={isSel}
                          held={insertion?.clipIds.includes(clip.id) ? (insertion.settling ? "settling" : "held") : undefined}
                          locked={!!row.track.locked}
                          dimmed={!!row.track.hidden || (!!row.track.muted && row.track.kind === "audio")}
                          showKeyframes={isSel && selection.clipIds.length === 1}
                          canTransition={joined.has(clip.id)}
                          viewLeft={view.left}
                          viewRight={view.right}
                          typeLabel={t.clipTypes[clip.type]}
                          addTransitionLabel={t.addTransition}
                          transitionLabel={t.transition}
                          transitionNames={tp.transitions}
                          keyframeLabel={t.keyframe}
                          onPointerDown={act.clipPointerDown}
                          onContextMenu={openClipMenu}
                          onKeyframePointerDown={act.keyframePointerDown}
                          onKeyframeDelete={deleteKeyframe}
                          onTransitionPointerDown={act.transitionPointerDown}
                          onAddTransition={defaultTransition}
                          onRemoveTransition={removeTransition}
                        />
                      );
                    })}
                    {row.height >= 40 &&
                      !insertion &&
                      visibleClips(row.track.clips, fromFrame, toFrame).map((clip) =>
                        joined.has(clip.id) && clip.transitionIn && clip.transitionIn.kind !== "none" ? (
                          <TransitionBadge key={`t-${clip.id}`} clipId={clip.id} x={clip.from * zoom} label={t.editTransition} />
                        ) : null,
                      )}
                    {row.track.clips.map((clip) => (clip.id === dropOn ? <ReplaceTarget key={`r-${clip.id}`} clip={clip} zoom={zoom} height={row.height} /> : null))}
                  </div>
                );
              })}

              <RecordLane compositionId={compositionId} top={layout.height + 4} zoom={zoom} fps={fps} viewLeft={view.left} viewRight={view.right} />
              {inShade && (
                <>
                  {inPoint !== null && inPoint > 0 && (
                    <div className="pointer-events-none absolute inset-y-0 left-0 z-10 bg-black/15 dark:bg-black/30" style={{ width: inPoint * zoom }} />
                  )}
                  {outPoint !== null && (
                    <div className="pointer-events-none absolute inset-y-0 right-0 z-10 bg-black/15 dark:bg-black/30" style={{ left: outPoint * zoom }} />
                  )}
                </>
              )}
              {transcriptCut.map(([s, e]) => (
                // What the Transcript tab's selected words would cut, on every track.
                <div key={`t-${s}`} className="pointer-events-none absolute inset-y-0 z-10 border-x border-dashed border-red-500/80 bg-red-500/[0.18]" style={{ left: s * zoom, width: (e - s) * zoom }} />
              ))}
              {silenceCut.map(([s, e]) => (
                // What the Silence button's preview would cut, on every track.
                <div key={`s-${s}`} className="pointer-events-none absolute inset-y-0 z-10 border-x border-dashed border-red-500/80 bg-red-500/[0.18]" style={{ left: s * zoom, width: (e - s) * zoom }} />
              ))}
              {guide !== null && (
                <div className="pointer-events-none absolute inset-y-0 z-20 w-px bg-accent" style={{ left: guide * zoom }} />
              )}
              {marquee && (
                <div
                  className="pointer-events-none absolute z-20 rounded-[2px] border border-accent bg-accent/10"
                  style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
                />
              )}
              <PlayheadLine zoom={zoom} />
              {layout.rows.length === 0 && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[12px] text-text-400">{t.empty}</div>
              )}
            </div>
          </div>
        </div>
      </div>

      <ShotsPopover />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu)} onClose={() => setMenu(null)} />}
      {ask && (
        <AskNyxsBox
          x={ask.x}
          y={ask.y}
          selection={ask.selection}
          initialText={ask.initialText}
          onSend={(text) => askNyxsAboutVideo({ text, selection: ask.selection })}
          onClose={() => setAsk(null)}
        />
      )}
      {commentBox && (
        <TimelineCommentBox
          x={commentBox.x}
          y={commentBox.y}
          frame={commentBox.frame}
          fps={fps}
          initial={commentBox.initial}
          onSave={(note) => (commentBox.commentId ? changeCommentNote(commentBox.commentId, note) : writeComment(commentBox.frame, note))}
          onClose={() => setCommentBox(null)}
        />
      )}
    </div>
  );
}

function ToolbarButton({
  label,
  icon: Icon,
  text,
  kbd,
  active,
  accent,
  disabled,
  onClick,
}: {
  label: string;
  icon: typeof Plus;
  /** Its name beside the icon, while the bar has room for it. */
  text?: string;
  kbd?: string;
  active?: boolean;
  /** The icon in the accent colour. */
  accent?: boolean;
  disabled?: boolean;
  onClick(e: ReactMouseEvent<HTMLButtonElement>): void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      aria-keyshortcuts={kbd}
      data-tooltip={text && !kbd ? undefined : label}
      data-tooltip-kbd={kbd}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        TOOLBAR_BUTTON,
        !text && "w-7 justify-center px-0",
        active ? "bg-bg-200 text-accent" : text ? "text-text-200 hover:bg-bg-200 hover:text-text-100" : "text-text-300 hover:bg-bg-200 hover:text-text-100",
      )}
    >
      <Icon className={cn("h-[15px] w-[15px]", accent ? "text-accent" : text && "text-text-300")} />
      {text && <span className={TOOLBAR_NAME}>{text}</span>}
    </button>
  );
}

/** The transition between two clips, on their joint: click to change it in the inspector. */
const TransitionBadge = memo(function TransitionBadge({ clipId, x, label }: { clipId: string; x: number; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      data-tooltip={label}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        revealClipSection(clipId, "transition");
      }}
      className="absolute top-1/2 z-[3] flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[5px] bg-text-100 text-bg-100 shadow-[0_0_0_2px_var(--bg-100)] hover:bg-accent"
      style={{ left: x }}
    >
      <Blend className="h-3 w-3" />
    </button>
  );
});

/** Where the held clips go in: the room the others made, with a line at its start. */
function InsertionPlace({ at, zoom }: { at: Insertion; zoom: number }) {
  return (
    <div data-insertion aria-hidden className="pointer-events-none absolute z-[1] rounded-[6px] border border-dashed border-accent/70 bg-accent/10" style={{ left: at.from * zoom, width: Math.max(2, (at.to - at.from) * zoom - 1), top: CLIP_INSET, bottom: CLIP_INSET }}>
      <span className="absolute -left-[2px] z-40 w-[3px] rounded-full bg-accent" style={{ top: -CLIP_INSET, bottom: -CLIP_INSET }} />
    </div>
  );
}

/** Playhead line over the lanes; the only part of the lanes that re-renders during playback. */
function PlayheadLine({ zoom }: { zoom: number }) {
  const frame = usePlayhead();
  return <div data-playhead className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-text-100" style={{ left: playheadLeft(frame, zoom) }} />;
}
