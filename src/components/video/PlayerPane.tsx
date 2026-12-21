import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Gauge,
  Grid3x3,
  Maximize,
  Minimize,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Repeat,
  RotateCcw,
  ScanLine,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  Volume1,
  Volume2,
  VolumeX,
  Zap,
} from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ACTIVE_TOOL } from "@/lib/uiClasses";
import { usePlayhead, useSelection, useTimeline, useTimelineStore } from "@/lib/video/timelineStore";
import { Button } from "@/components/ui/button";
import { DEFAULT_SPLIT, MAX_SPLIT, MIN_SPLIT, comparableClip, setCompare, useCompare, withoutEffects, type CompareState } from "@/lib/video/compare";
import type { Composition } from "@/lib/video/timelineSchema";
import { shortcutAction } from "@/lib/video/shortcuts";
import { runVideoCommandHere } from "@/lib/video/commands";
import { useLightCopiesEnabled } from "@/lib/video/lightCopies";
import { useMissingPreview } from "@/lib/video/scenePreviewFeed";
import { setPlayerFullscreen, usePlayerFullscreen } from "@/lib/video/playerView";
import { formatClock, formatTimecode, parseTimecode } from "./timecode";
import { CutoutTrialView } from "./CutoutTrialView";
import { FrameEditBar } from "./FrameEditBar";
import { LoadingNotice } from "./LoadingNotice";
import { DrawBar } from "./marks/DrawBar";
import { MarksLayer } from "./marks/MarksCanvas";
import { useDrawing } from "./marks/useDrawing";
import { usePlayerKeys } from "./playerKeys";
import { PictureNotice, PictureNotices } from "./PictureNotices";
import { SceneIssues } from "./SceneIssues";
import { useComparePlayer } from "./useComparePlayer";
import { PLAYBACK_RATES, type PlayerActions, type PlayerState, type PlayerZoom } from "./usePlayer";

const ZOOMS: PlayerZoom[] = ["fit", 0.5, 1, 2];

interface Props {
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
  state: PlayerState;
  actions: PlayerActions;
  /** The project's latest still, shown until the player is ready. */
  poster: string | null;
  /** The room for the floating transport: less in a short editor. */
  barHeight: number;
}

/** The center of the editor: the player iframe and its transport. */
export function PlayerPane({ iframeRef, state, actions, poster, barHeight }: Props) {
  const t = useTranslations().videoPanel;
  const boxRef = useRef<HTMLDivElement>(null);
  const fullscreen = usePlayerFullscreen();
  const comp = useTimelineStore((s) => s.timeline?.compositions.find((c) => c.id === s.compositionId) ?? null);
  const inPoint = useTimelineStore((s) => s.inPoint);
  const outPoint = useTimelineStore((s) => s.outPoint);
  const fps = comp?.fps ?? 30;
  const duration = comp?.durationInFrames ?? 1;

  const selection = useSelection();
  const compare = useCompare();
  const stageRef = useRef<HTMLDivElement>(null);
  const selected = comparableClip(comp, selection.clipIds);

  // The comparison follows the selection, and goes away with it.
  useEffect(() => {
    if (!compare) return;
    if (!selected) setCompare(null);
    else if (selected.id !== compare.clipId) setCompare({ clipId: selected.id, split: compare.split });
  }, [compare, selected]);

  // The store is what the transport's button, F and the agent set; the DOM follows it.
  useEffect(() => {
    const box = boxRef.current;
    const actual = document.fullscreenElement === box;
    if (fullscreen && box && !actual) void box.requestFullscreen().catch(() => setPlayerFullscreen(false));
    else if (!fullscreen && actual) void document.exitFullscreen().catch(() => {});
  }, [fullscreen]);
  useEffect(() => {
    const on = () => setPlayerFullscreen(document.fullscreenElement === boxRef.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  const toggleFullscreen = useCallback(() => void runVideoCommandHere("player.fullscreen"), []);

  usePlayerKeys("player", (action) => {
    if (action !== "fullscreen") return false;
    toggleFullscreen();
    return true;
  });
  // F, as the transport button says; the editor's own handler leaves it unhandled.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || shortcutAction(e) !== "fullscreen") return;
      if ((e.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable='true']")) return;
      e.preventDefault();
      toggleFullscreen();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleFullscreen]);

  // At "fit" the player's page is cut to the video's shape, with its corners; zoomed in, or with a
  // message of its own to show, it takes the whole area.
  const framed = !!comp && !fullscreen && state.zoom === "fit" && !state.sceneError && !state.startError && !state.timedOut;
  const waiting = !state.ready && !state.startError && !state.timedOut && !state.sceneError;
  const [volumeOpen, setVolumeOpen] = useState(false);
  const drawing = useDrawing(state.ready);

  // A press on the stage around the video gives the editor the keys. One on the video lands in its page, which
  // keeps the focus and sends the shortcuts pressed there (`playerKeys.ts`).
  return (
    <div ref={boxRef} className={cn("flex h-full min-h-0 flex-col", fullscreen && "bg-bg-100")}>
      <div
        ref={stageRef}
        onPointerDown={() => requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-video-keys]")?.focus())}
        className={cn("relative flex min-h-0 flex-1 items-center justify-center overflow-hidden", !fullscreen && "px-1 pt-1")}
        style={{ containerType: "size" }}
      >
        <div
          className={cn("relative overflow-hidden", framed ? "rounded-[8px]" : "h-full w-full")}
          style={framed && comp ? { aspectRatio: `${comp.width} / ${comp.height}`, width: `min(100cqw, calc(100cqh * ${comp.width / comp.height}))` } : undefined}
        >
          {state.url && !state.asleep && (
            <iframe
              ref={iframeRef}
              src={state.url}
              title={t.playerTitle}
              // The player runs the project's own code (scenes the agent wrote): scripts only, with
              // an opaque origin, so it can reach neither the app nor its own server's storage. The
              // player's server sends CORS headers for what it fetches (fonts, media data).
              sandbox="allow-scripts"
              allow="autoplay; fullscreen"
              onLoad={actions.frameLoaded}
              className={cn("absolute inset-0 h-full w-full border-0 bg-transparent transition-opacity", state.ready || state.sceneError || state.timedOut ? "opacity-100" : "opacity-0")}
            />
          )}
          {/* The clip without its effects, under the same frame, cut by the curtain. */}
          {compare && state.url && !state.asleep && (
            <CompareLayer
              url={state.url}
              compare={compare}
              comp={comp}
              playing={state.playing}
              rate={state.rate}
              zoom={state.zoom}
              t={t}
            />
          )}
          {/* The wait looks like the video: its latest still (or its background) where the canvas
              will be, fading out over the player once it has painted. */}
          <div
            aria-hidden
            className={cn("pointer-events-none absolute inset-0 transition-opacity", waiting ? "opacity-100 duration-0" : "opacity-0 delay-100 duration-300")}
            style={{ background: comp?.background }}
          >
            {poster && <img src={poster} alt="" draggable={false} className="absolute inset-0 h-full w-full object-contain" />}
          </div>
          {/* After "Done" too, until the message goes: they are part of it. */}
          {comp && drawing.place && state.ready && (
            <MarksLayer place={drawing.place} composition={comp} tool={drawing.on ? drawing.tool : null} color={drawing.color} onBegin={() => state.playing && actions.pause()} />
          )}
          <FrameEditBar />
          <CutoutTrialView />
          <PictureNotices comp={comp} zoom={waiting ? "fit" : state.zoom}>
            {waiting && <PictureNotice end>{t.playerStarting}</PictureNotice>}
            {state.ready && state.playing && <LoadingNotice comp={comp} loading={state.loading} />}
            {state.ready && state.playing && <PreviewNotice comp={comp} />}
          </PictureNotices>
        </div>
        {comp && drawing.on && <DrawBar drawing={drawing} comp={comp} zoom={state.zoom} />}
        {/* The video's page keeps the mouse to itself: without this, leaving the volume over it isn't seen. */}
        {volumeOpen && <div className="absolute inset-0 z-30" onPointerMove={() => setVolumeOpen(false)} onPointerDown={() => setVolumeOpen(false)} />}
        {!state.ready && !state.startError && state.timedOut && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <AlertTriangle className="h-5 w-5 text-amber-500" />
            <p className="text-[13px] font-medium text-text-100">{t.playerTimeout}</p>
            <ul className="max-w-md space-y-0.5 text-left font-mono text-[11.5px] leading-snug text-text-300">
              <li>{t.playerDiagServer}: {state.url ?? t.playerDiagNone}</li>
              <li>{t.playerDiagPage}: {state.url ? (state.loaded ? t.playerDiagLoaded : t.playerDiagNotLoaded) : "—"}</li>
              <li>{t.playerDiagMessage}: {state.lastMessage ?? t.playerDiagNone}</li>
            </ul>
            <Button variant="secondary" onClick={actions.retry}>
              <RotateCcw className="h-3.5 w-3.5" />
              {t.retry}
            </Button>
          </div>
        )}
        {state.startError && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <AlertTriangle className="h-5 w-5 text-amber-500" />
            <p className="max-w-md whitespace-pre-wrap text-[12.5px] leading-relaxed text-text-200">{t.playerFailed.replace("{error}", state.startError)}</p>
            <Button variant="secondary" onClick={actions.retry}>
              <RotateCcw className="h-3.5 w-3.5" />
              {t.retry}
            </Button>
          </div>
        )}
      </div>

      <div className="@container flex shrink-0 items-center justify-center px-1" style={{ height: barHeight }}>
        <div className="flex h-10 max-w-full items-center gap-0.5 rounded-[8px] bg-[var(--studio-card,var(--bg-100))] px-1.5">
          <IconBtn label={t.toStart} kbd="Home" onClick={actions.toStart} className="hidden @[420px]:flex">
            <SkipBack className="h-[15px] w-[15px]" />
          </IconBtn>
          <IconBtn label={t.frameBack} kbd="Left" onClick={() => actions.step(-1)} className="hidden @[560px]:flex">
            <StepBack className="h-[15px] w-[15px]" />
          </IconBtn>
          <button
            type="button"
            onClick={actions.toggle}
            aria-label={state.playing ? t.pause : t.play}
            data-tooltip={state.playing ? t.pause : t.play}
            data-tooltip-kbd="Space"
            aria-keyshortcuts="Space"
            className="mx-0.5 flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[6px] bg-text-100 text-bg-100 transition-opacity hover:opacity-85"
          >
            {state.playing ? <Pause className="h-[15px] w-[15px] fill-current" /> : <Play className="h-[15px] w-[15px] fill-current" />}
          </button>
          <IconBtn label={t.frameForward} kbd="Right" onClick={() => actions.step(1)} className="hidden @[560px]:flex">
            <StepForward className="h-[15px] w-[15px]" />
          </IconBtn>
          <IconBtn label={t.toEnd} kbd="End" onClick={actions.toEnd} className="hidden @[420px]:flex">
            <SkipForward className="h-[15px] w-[15px]" />
          </IconBtn>

          <PlayheadReadout fps={fps} duration={duration} onSeek={actions.seek} hint={t.timecodeHint} label={t.frame} />
          <SceneIssues issues={state.sceneIssues} />
          {state.rate !== 1 && state.playing && (
            <span className="rounded-[4px] bg-bg-200 px-1 text-[11px] font-medium tabular-nums text-text-200">{state.rate}×</span>
          )}

          <span className="mx-1 h-4 w-px shrink-0 bg-bg-300" />
          <VolumeControl state={state} actions={actions} open={volumeOpen} onOpen={setVolumeOpen} />
          <div className="hidden @[480px]:flex">
            <MiniSelect
              label={t.zoom}
              value={String(state.zoom)}
              options={ZOOMS.map((z) => ({ value: String(z), label: z === "fit" ? t.zoomFit : `${z * 100}%` }))}
              onChange={(v) => actions.setZoom(v === "fit" ? "fit" : Number(v))}
            />
          </div>
          <IconBtn
            label={compare || selected ? t.compareToggle : t.compareNeedsClip}
            active={!!compare}
            disabled={!compare && !selected}
            onClick={() => (compare ? setCompare(null) : selected && setCompare({ clipId: selected.id, split: DEFAULT_SPLIT }))}
            className="hidden @[420px]:flex"
          >
            <Columns2 className="h-[15px] w-[15px]" />
          </IconBtn>
          <IconBtn label={t.drawOver} active={drawing.on} disabled={!drawing.possible} onClick={drawing.toggle}>
            <Pencil className="h-[15px] w-[15px]" />
          </IconBtn>
          <PlayerOptions state={state} actions={actions} loopLabel={inPoint !== null && outPoint !== null ? t.loopInOut : t.loop} />
          <IconBtn label={fullscreen ? t.exitFullscreen : t.fullscreen} kbd="F" onClick={toggleFullscreen}>
            {fullscreen ? <Minimize className="h-[15px] w-[15px]" /> : <Maximize className="h-[15px] w-[15px]" />}
          </IconBtn>
        </div>
      </div>
    </div>
  );
}

/** The sound's button, and its slider over the bar rather than in it: opening must not move the buttons from
 *  under the mouse. The slider's padding joins it to the button, so the mouse gets there without leaving. */
function VolumeControl({ state, actions, open, onOpen }: { state: PlayerState; actions: PlayerActions; open: boolean; onOpen: (open: boolean) => void }) {
  const t = useTranslations().videoPanel;
  const Icon = state.muted || state.volume === 0 ? VolumeX : state.volume < 0.5 ? Volume1 : Volume2;
  return (
    <div
      className="group/vol relative flex items-center"
      onPointerEnter={() => onOpen(true)}
      // A drag that goes out of it is still on it.
      onPointerLeave={(e) => e.buttons === 0 && onOpen(false)}
    >
      <IconBtn label={state.muted ? t.unmute : t.mute} quiet onClick={() => actions.setMuted(!state.muted)}>
        <Icon className="h-[15px] w-[15px]" />
      </IconBtn>
      <div
        className={cn(
          "absolute bottom-full left-1/2 z-40 -translate-x-1/2 pb-2 transition-opacity group-has-[:focus-visible]/vol:pointer-events-auto group-has-[:focus-visible]/vol:opacity-100",
          open ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      >
        <div className="flex h-8 items-center rounded-[8px] border border-bg-300 bg-bg-100 px-2.5 shadow-xl">
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={state.muted ? 0 : state.volume}
            aria-label={t.volume}
            onChange={(e) => actions.setVolume(Number(e.target.value))}
            onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
            // Moved with the mouse, it gives the keys back: Space plays and Ctrl+Z undoes.
            onPointerUp={(e) => e.currentTarget.closest<HTMLElement>("[data-video-keys]")?.focus({ preventScroll: true })}
            onKeyDown={(e) => e.stopPropagation()}
            className="h-1 w-24 cursor-pointer accent-[var(--color-accent,currentColor)]"
          />
        </div>
      </div>
    </div>
  );
}

/** What playing needs less often: loop, speed, safe areas and grid. A dot says one is on. */
function PlayerOptions({ state, actions, loopLabel }: { state: PlayerState; actions: PlayerActions; loopLabel: string }) {
  const t = useTranslations().videoPanel;
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
    };
    // The player's page swallows the press on it, and takes the focus instead.
    const blur = () => setOpen(false);
    window.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", blur);
    };
  }, [open]);
  const rate = Math.abs(state.rate);
  const light = useLightCopiesEnabled();
  const items = [
    { label: loopLabel, icon: Repeat, on: state.loop, set: actions.setLoop },
    { label: t.safeAreas, icon: ScanLine, on: state.safeAreas, set: actions.setSafeAreas },
    { label: t.grid, icon: Grid3x3, on: state.grid, set: actions.setGrid },
    { label: t.lightPreview, icon: Zap, on: light, set: (on: boolean) => void runVideoCommandHere("view.lightCopies", { on }) },
  ];
  const changed = rate !== 1 || state.loop || state.safeAreas || state.grid || !light;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={t.moreOptions}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tooltip={open ? undefined : t.moreOptions}
        onClick={() => setOpen((o) => !o)}
        className={cn("relative flex h-7 w-7 items-center justify-center rounded-[6px] transition-colors", open ? "bg-bg-200 text-text-100" : "text-text-300 hover:bg-bg-200 hover:text-text-100")}
      >
        <MoreHorizontal className="h-[15px] w-[15px]" />
        {changed && <span aria-hidden className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent" />}
      </button>
      {open && (
        <div role="menu" data-mod-menu data-webview-hole className="absolute bottom-full right-0 z-30 mb-2 w-max min-w-[220px] rounded-[8px] border border-bg-300 bg-bg-100 p-1 shadow-xl">
          <div className="flex items-center gap-2.5 px-2 py-1 text-[13px] text-text-200">
            <Gauge className="h-4 w-4 shrink-0 text-text-400" />
            <span className="flex-1 whitespace-nowrap pr-3">{t.speed}</span>
            <span className="flex gap-0.5">
              {PLAYBACK_RATES.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="menuitemradio"
                  aria-checked={rate === r}
                  onClick={() => actions.setRate(r)}
                  className={cn("rounded-[5px] px-1.5 py-0.5 text-[11.5px] tabular-nums hover:bg-bg-200", rate === r ? "bg-accent/12 text-accent" : "text-text-300")}
                >
                  {r}×
                </button>
              ))}
            </span>
          </div>
          {items.map(({ label, icon: Icon, on, set }) => (
            <button
              key={label}
              type="button"
              role="menuitemcheckbox"
              aria-checked={on}
              onClick={() => set(!on)}
              className="flex w-full items-center gap-2.5 rounded-[6px] px-2 py-1.5 text-left text-[13px] text-text-200 hover:bg-bg-200"
            >
              <Icon className="h-4 w-4 shrink-0 text-text-400" />
              <span className="flex-1 whitespace-nowrap">{label}</span>
              {on && <Check className="h-4 w-4 text-accent" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** While it plays a scene whose smooth preview isn't ready yet. */
function PreviewNotice({ comp }: { comp: Composition | null }) {
  const t = useTranslations().videoPanel;
  const percent = useMissingPreview(comp);
  if (percent === null) return null;
  return <PictureNotice end>{t.previewPreparing.replace("{percent}", String(percent))}</PictureNotice>;
}

/** The playhead in the transport, on its own: playback moves it every frame and must re-render
 *  this and nothing else of the pane. */
function PlayheadReadout({ fps, duration, onSeek, hint, label }: { fps: number; duration: number; onSeek: (f: number) => void; hint: string; label: string }) {
  const frame = usePlayhead();
  return (
    <>
      <TimecodeField frame={frame} fps={fps} duration={duration} onSeek={onSeek} hint={hint} />
      <FrameField frame={frame} fps={fps} duration={duration} onSeek={onSeek} hint={hint} label={label} />
    </>
  );
}

/** The clip without its effects, under the same frame, cut by the curtain. Its own island: it
 *  follows the playhead every frame and keeps the second player alive while the curtain is open. */
function CompareLayer({ url, compare, comp, playing, rate, zoom, t }: {
  url: string;
  compare: CompareState;
  comp: Composition | null;
  playing: boolean;
  rate: number;
  zoom: PlayerZoom;
  t: ReturnType<typeof useTranslations>["videoPanel"];
}) {
  const playhead = usePlayhead();
  const timeline = useTimeline();
  const layerRef = useRef<HTMLDivElement>(null);
  // Keyed by the clip, not by the split: dragging the curtain must not reload the second player.
  const stripped = useMemo(
    () => (timeline && comp ? withoutEffects(timeline, comp.id, compare.clipId) : null),
    [timeline, comp, compare.clipId],
  );
  const { ref: beforeRef } = useComparePlayer({
    url,
    timeline: stripped,
    compositionId: comp?.id ?? null,
    frame: playhead,
    playing,
    rate,
    zoom,
    active: true,
  });
  const splitAt = (clientX: number) => {
    const box = layerRef.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    setCompare({ clipId: compare.clipId, split: (clientX - box.left) / box.width });
  };
  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    splitAt(e.clientX);
    const move = (ev: PointerEvent) => splitAt(ev.clientX);
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div ref={layerRef} className="pointer-events-none absolute inset-0 z-10">
      <div className="absolute inset-0" style={{ clipPath: `inset(0 ${(1 - compare.split) * 100}% 0 0)` }}>
        <iframe
          ref={beforeRef}
          src={url}
          title={`${t.playerTitle} · ${t.compareBefore}`}
          sandbox="allow-scripts"
          className="absolute inset-0 h-full w-full border-0 bg-transparent"
        />
      </div>
      <div className="absolute inset-y-0 z-20 w-px bg-accent" style={{ left: `${compare.split * 100}%` }} />
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t.compareToggle}
        aria-valuenow={Math.round(compare.split * 100)}
        aria-valuemin={MIN_SPLIT * 100}
        aria-valuemax={MAX_SPLIT * 100}
        className="pointer-events-auto absolute inset-y-0 z-30 w-6 -translate-x-1/2 touch-none cursor-ew-resize"
        style={{ left: `${compare.split * 100}%` }}
        onPointerDown={startDrag}
      >
        <span className="pointer-events-none absolute left-1/2 top-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center gap-px rounded-full border border-bg-300 bg-bg-100/95 text-text-300">
          <ChevronLeft className="h-2.5 w-2.5" />
          <ChevronRight className="h-2.5 w-2.5" />
        </span>
      </div>
      <span className="absolute left-2 top-2 z-20 rounded-[6px] bg-black/55 px-1.5 py-1 text-[11px] leading-none text-white/85">{t.compareBefore}</span>
      <span className="absolute right-2 top-2 z-20 rounded-[6px] bg-black/55 px-1.5 py-1 text-[11px] leading-none text-white/85">{t.compareAfter}</span>
    </div>
  );
}

export function IconBtn({ label, quiet, kbd, active, pressed, onClick, children, disabled, className }: { label: string; /** Without a tooltip, which would cover what opens over it. */ quiet?: boolean; kbd?: string; active?: boolean; /** On without standing out: a panel that is open. */ pressed?: boolean; onClick: () => void; children: ReactNode; disabled?: boolean; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active ?? pressed}
      aria-keyshortcuts={kbd}
      data-tooltip={quiet ? undefined : label}
      data-tooltip-kbd={kbd}
      className={cn(
        "flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] transition-colors disabled:pointer-events-none disabled:opacity-40",
        active ? ACTIVE_TOOL : pressed ? "text-text-100 hover:bg-bg-200" : "text-text-300 hover:bg-bg-200 hover:text-text-100",
        className,
      )}
    >
      {children}
    </button>
  );
}

function MiniSelect({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  const current = options.find((o) => o.value === value)?.label ?? value;
  return (
    <label data-tooltip={label} className="relative flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[12.5px] font-medium tabular-nums text-text-200 hover:bg-bg-200">
      <span>{current}</span>
      <ChevronDown className="h-3 w-3 text-text-400" />
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
        className="absolute inset-0 cursor-pointer opacity-0"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </label>
  );
}

interface SeekFieldProps {
  frame: number;
  fps: number;
  duration: number;
  onSeek: (f: number) => void;
  hint: string;
}

/** What both fields share: the text being typed, and on Enter or blur a seek read by
 *  `parseTimecode`, as the agent's `seek` reads its timecode. Escape leaves the playhead. */
function useSeekText({ fps, duration, onSeek }: SeekFieldProps) {
  const [text, setText] = useState<string | null>(null);
  const cancelled = useRef(false);
  const commit = () => {
    if (text !== null && !cancelled.current) {
      const f = parseTimecode(text, fps);
      if (f !== null) onSeek(Math.min(duration - 1, f));
    }
    cancelled.current = false;
    setText(null);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === "Enter") e.currentTarget.blur();
    if (e.key === "Escape") {
      cancelled.current = true;
      e.currentTarget.blur();
    }
  };
  return { text, setText, commit, onKeyDown };
}

/** Where the playhead is out of the whole, "0:21 / 1:04"; click to type a time (to the frame, as
 *  HH:MM:SS:FF) or a frame number. */
function TimecodeField(p: SeekFieldProps) {
  const { text, setText, commit, onKeyDown } = useSeekText(p);
  if (text !== null) {
    return (
      <input
        autoFocus
        value={text}
        aria-label={p.hint}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={onKeyDown}
        spellCheck={false}
        className="mx-1 h-7 w-[96px] shrink-0 rounded-[6px] border border-accent/70 bg-[var(--studio-well,var(--bg-0))] px-2 text-[12.5px] tabular-nums text-text-100 outline-none"
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => setText(formatTimecode(p.frame, p.fps))}
      aria-label={p.hint}
      data-tooltip={p.hint}
      className="ml-1 flex h-7 shrink-0 items-center whitespace-nowrap rounded-[6px] px-2 text-[12.5px] tabular-nums text-text-300 hover:bg-bg-200"
    >
      <span className="font-semibold text-text-100">{formatClock(p.frame, p.fps)}</span>
      &nbsp;/ {formatClock(p.duration, p.fps)}
    </button>
  );
}

/** «f 367»; click to type a frame. */
function FrameField(p: SeekFieldProps & { label: string }) {
  const { text, setText, commit, onKeyDown } = useSeekText(p);
  if (text !== null) {
    return (
      <input
        autoFocus
        value={text}
        aria-label={p.hint}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={onKeyDown}
        spellCheck={false}
        className="h-7 w-16 shrink-0 rounded-[6px] border border-accent/70 bg-[var(--studio-well,var(--bg-0))] px-1.5 text-[12px] tabular-nums text-text-100 outline-none"
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => setText(String(p.frame))}
      aria-label={`${p.label} ${p.frame} / ${Math.max(0, p.duration - 1)}`}
      data-tooltip={p.hint}
      className="hidden h-7 shrink-0 items-center rounded-[6px] px-1.5 text-[11.5px] tabular-nums text-text-400 hover:bg-bg-200 hover:text-text-200 @[360px]:flex"
    >
      f {p.frame}
    </button>
  );
}
