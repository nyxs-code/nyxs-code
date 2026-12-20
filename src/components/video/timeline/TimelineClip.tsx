import { memo, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from "react";
import { Plus, VolumeX } from "lucide-react";
import { speedAtFrame, type Asset, type Clip, type ClipType, type VideoClip } from "@/lib/video/timelineSchema";
import { assetFramesInComp, keyframeFrames } from "@/lib/video/timelineOps";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useUnreadableSound } from "@/lib/video/soundFormat";
import { CLIP_INSET, isMusic, SELECTED_HANDLE_PX, TRIM_HANDLE_PX } from "./geometry";
import { FRAME_STRIP_MIN_ZOOM, frameStrip } from "./frameStrip";
import { ShotMarks } from "../search/ShotsPopover";
import { BeatMarks } from "./BeatMarks";
import { useFrames, useImageThumbnail, useWaveform, type MediaProject } from "./mediaCache";
import { usePictures } from "./pictures";
import { tileStrip } from "./tileStrip";

export type ClipPart = "body" | "start" | "end";

/** Colours per clip type, solid and the same on every theme: a clip is told by its colour from
 *  across the timeline. `name` sits on the clip's own colour, over its wave. */
const TYPE_STYLE: Record<ClipType | "music", { box: string; name: string; wave: string }> = {
  video: { box: "bg-[#27465c]", name: "bg-black/55 text-white", wave: "" },
  image: { box: "bg-[#1f5560]", name: "bg-black/55 text-white", wave: "" },
  audio: { box: "bg-[#1f5f56]", name: "bg-[#1f5f56] text-[#d2fff4]", wave: "stroke-[#7fe0cd]" },
  music: { box: "bg-[#4a3b78]", name: "bg-[#4a3b78] text-[#e6dcff]", wave: "stroke-[#a893ec]" },
  text: { box: "bg-[#e8b45c]", name: "text-[#3a2604]", wave: "" },
  captions: { box: "bg-[#ef9a6b]", name: "text-[#431c07]", wave: "" },
  shape: { box: "bg-[#8f86e6]", name: "text-[#1c1547]", wave: "" },
  scene: { box: "bg-[#a3446f]", name: "text-[#ffe6f0]", wave: "" },
};

const styleOf = (clip: Clip) => TYPE_STYLE[isMusic(clip) ? "music" : clip.type];

export interface TimelineClipProps {
  clip: Clip;
  asset: Asset | undefined;
  project: MediaProject | null;
  fps: number;
  zoom: number;
  height: number;
  selected: boolean;
  /** The agent just edited it. */
  agentTouched?: boolean;
  locked: boolean;
  dimmed: boolean;
  /** Held over others, off its place by `--held-x` and `--held-y`; `settling` once let go. */
  held?: "held" | "settling";
  /** Draw keyframe diamonds (the only selected clip). */
  showKeyframes: boolean;
  /** Touches the previous clip, so a transition can join them. */
  canTransition: boolean;
  /** Visible part of the lane, in px from the lane origin, rounded so scrolling re-renders rarely. */
  viewLeft: number;
  viewRight: number;
  typeLabel: string;
  addTransitionLabel: string;
  transitionLabel: string;
  /** Each transition's name in the user's language, by its kind in camelCase. */
  transitionNames: Readonly<Record<string, string>>;
  keyframeLabel: string;
  onPointerDown(e: ReactPointerEvent, clipId: string, part: ClipPart): void;
  onContextMenu(e: ReactMouseEvent, clipId: string): void;
  onKeyframePointerDown(e: ReactPointerEvent, clipId: string, frame: number): void;
  onKeyframeDelete(clipId: string, frame: number): void;
  onTransitionPointerDown(e: ReactPointerEvent, clipId: string): void;
  onAddTransition(clipId: string): void;
  onRemoveTransition(clipId: string): void;
}

function clipLabel(clip: Clip, asset: Asset | undefined, typeLabel: string): string {
  if (clip.name) return clip.name;
  if (clip.type === "text") return clip.text;
  if (clip.type === "scene") return clip.exportName;
  return asset?.name ?? typeLabel;
}

export const TimelineClip = memo(function TimelineClip(p: TimelineClipProps) {
  const { clip, zoom, height } = p;
  const t = useTranslations().videoPanel;
  const silent = useUnreadableSound(p.project, clip.type === "video" || clip.type === "audio" ? clip.assetId : undefined);
  const left = clip.from * zoom;
  const width = Math.max(2, clip.durationInFrames * zoom);
  const style = styleOf(clip);
  const label = clipLabel(clip, p.asset, p.typeLabel);
  // The part of the clip on screen, relative to the clip's left edge.
  const visFrom = Math.max(0, p.viewLeft - left);
  const visTo = Math.min(width, p.viewRight - left);
  // Over a wave the name needs more room: a short effect says more with its shape.
  const roomy = width > (clip.type === "audio" ? 72 : 36);
  const boxH = height - CLIP_INSET * 2;
  // The bars at the selected clip's ends, while they leave something of it between them.
  const bars = p.selected && !p.locked && width > SELECTED_HANDLE_PX * 3;
  const handle = Math.min(bars ? SELECTED_HANDLE_PX : TRIM_HANDLE_PX, width / 3);
  const picture = clip.type === "video" || clip.type === "image";
  const transition = clip.transitionIn;

  return (
    <div
      data-clip-id={clip.id}
      className={cn(
        "group/clip absolute overflow-hidden rounded-[6px] select-none",
        style.box,
        p.selected && "z-[2] ring-2 ring-accent",
        p.agentTouched && "ring-2 ring-inset ring-amber-400 motion-safe:animate-pulse",
        p.dimmed && "opacity-45",
        p.locked ? "cursor-default" : "cursor-grab active:cursor-grabbing",
        p.held ? "z-30 shadow-[0_8px_24px_rgba(0,0,0,0.45)]" : "motion-safe:group-data-[making-room]/lanes:transition-[left] motion-safe:group-data-[making-room]/lanes:duration-150",
        p.held === "settling" && "motion-safe:transition-transform motion-safe:duration-150",
      )}
      style={{ left, transform: p.held && "translate(var(--held-x, 0), var(--held-y, 0))", top: CLIP_INSET, width: Math.max(2, width - 1), height: boxH }}
      onPointerDown={(e) => p.onPointerDown(e, clip.id, "body")}
      onContextMenu={(e) => p.onContextMenu(e, clip.id)}
    >
      {picture && (
        <ThumbStrip {...p} width={width} visFrom={visFrom} visTo={visTo} />
      )}
      {clip.type === "audio" && !silent && <Waveform {...p} width={width} visFrom={visFrom} visTo={visTo} className={style.wave} />}
      <BeatMarks clip={clip} project={p.project} fps={p.fps} zoom={zoom} height={boxH} visFrom={visFrom} visTo={visTo} />
      {clip.type === "video" && <ShotMarks clip={clip} zoom={zoom} visFrom={visFrom} visTo={visTo} />}

      {transition && transition.kind !== "none" && (
        <div
          className="absolute inset-y-0 left-0 border-r border-white/60 bg-[linear-gradient(90deg,rgba(0,0,0,0.5),rgba(0,0,0,0.08))]"
          style={{ width: Math.min(width, transition.durationInFrames * zoom) }}
          data-tooltip={p.transitionLabel.replace("{kind}", p.transitionNames[transition.kind.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())] ?? transition.kind)}
          onDoubleClick={(e) => {
            e.stopPropagation();
            p.onRemoveTransition(clip.id);
          }}
        >
          {!p.locked && (
            <span
              className="absolute inset-y-0 -right-[3px] w-[6px] cursor-ew-resize"
              onPointerDown={(e) => {
                e.stopPropagation();
                p.onTransitionPointerDown(e, clip.id);
              }}
            />
          )}
        </div>
      )}

      {roomy && (
        <div
          className={cn("pointer-events-none absolute inset-x-0 flex px-[5px]", picture ? "top-[5px]" : "inset-y-0 items-center")}
          style={bars ? { paddingLeft: SELECTED_HANDLE_PX + 5, paddingRight: SELECTED_HANDLE_PX + 2 } : undefined}
        >
          <span className={cn("truncate rounded-[4px] px-1.5 py-px text-[11px] font-semibold leading-[15px]", style.name)}>{label}</span>
        </div>
      )}

      {silent && width > 24 && (
        // Said on the clip: without a wave, a sound that isn't there would look like a failure.
        <span
          role="img"
          aria-label={t.soundCantRead}
          data-tooltip={t.soundCantRead}
          className={cn("absolute right-[10px] flex h-[18px] items-center gap-1 rounded-[5px] bg-black/60 px-1 text-[10.5px] font-medium text-white", picture ? "top-[5px]" : "top-1/2 -translate-y-1/2")}
        >
          <VolumeX className="h-3 w-3 shrink-0" />
          {width > 190 && t.soundNone}
        </span>
      )}

      {p.canTransition && !transition && !p.locked && width > 28 && (
        <button
          type="button"
          aria-label={p.addTransitionLabel}
          data-tooltip={p.addTransitionLabel}
          className="absolute bottom-[4px] left-[12px] z-[1] hidden h-[18px] w-[18px] items-center justify-center rounded-[5px] bg-text-100 text-bg-100 group-hover/clip:flex"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            p.onAddTransition(clip.id);
          }}
        >
          <Plus className="h-3 w-3" />
        </button>
      )}

      {clip.type === "video" && clip.speedCurve && width > 24 && <SpeedMiniCurve clip={clip} width={width} height={boxH} />}

      {p.showKeyframes && <KeyframeDiamonds {...p} width={width} />}

      {!p.locked &&
        (["start", "end"] as const).map((part) => (
          <span
            key={part}
            className={cn("absolute inset-y-0 flex cursor-ew-resize items-center justify-center", part === "start" ? "left-0" : "right-0", bars ? "bg-accent" : "hover:bg-white/30")}
            style={{ width: handle }}
            onPointerDown={(e) => {
              e.stopPropagation();
              p.onPointerDown(e, clip.id, part);
            }}
          >
            {bars && <span aria-hidden className="h-[45%] max-h-[22px] w-[3px] rounded-full bg-bg-0/80" />}
          </span>
        ))}
    </div>
  );
});

/** The curve itself along the bottom of the clip, in the same 0.25×–4× logarithmic scale the
 *  inspector draws, so a speed-up or a slow-down is visible without opening it. */
function SpeedMiniCurve({ clip, width, height }: { clip: VideoClip; width: number; height: number }) {
  const H = 15;
  const frames = clip.durationInFrames;
  const points = clip.speedCurve?.points ?? [];
  const step = Math.max(1, Math.ceil(frames / 80));
  const logMin = Math.log2(0.25);
  const logMax = Math.log2(4);
  const y = (speed: number) => 2 + (1 - (Math.log2(speed) - logMin) / (logMax - logMin)) * (H - 4);
  const coords: string[] = [];
  for (let f = 0; f < frames; f += step) coords.push(`${(f / Math.max(1, frames - 1)) * width},${y(speedAtFrame(points, f))}`);
  coords.push(`${width},${y(speedAtFrame(points, frames - 1))}`);
  return (
    <svg className="pointer-events-none absolute inset-x-0 bottom-0" width={width} height={H} viewBox={`0 0 ${width} ${H}`} preserveAspectRatio="none" style={{ maxHeight: height / 2 }}>
      <polyline points={coords.join(" ")} fill="none" stroke="var(--accent)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

type StripProps = TimelineClipProps & { width: number; visFrom: number; visTo: number };

/** At a high zoom a video clip shows one whole frame per frame; otherwise fixed tiles along it. */
function ThumbStrip(p: StripProps) {
  return p.clip.type === "video" && p.zoom >= FRAME_STRIP_MIN_ZOOM ? <FrameStrip {...p} /> : <TileStrip {...p} />;
}

/** The exact frame at each timeline frame, whole and centered in its slot: the same frames the
 *  agent gets from `contact_sheet`. Only the visible ones are asked for. */
function FrameStrip(p: StripProps) {
  const plan = frameStrip(p.clip, p.zoom, p.visFrom, p.visTo, p.fps, p.asset);
  const urls = useFrames(p.project, p.asset?.id ?? null, plan?.blocks.join(",") ?? "", p.asset?.durationInFrames ?? 0);
  if (!plan) return null;
  return (
    <div className="pointer-events-none absolute inset-0">
      {plan.tiles.map((tile) => {
        const url = urls.get(tile.frame);
        return url ? (
          <img key={tile.x} src={url} alt="" draggable={false} className="absolute top-0 h-full object-contain" style={{ left: tile.x, width: p.zoom }} />
        ) : null;
      })}
    </div>
  );
}

/** The clip's picture in tiles: the moments of a video each tile stands for, or an image repeated. Only the
 *  tiles on screen are drawn, and only their pictures are made. */
function TileStrip(p: StripProps) {
  const tileH = p.height - CLIP_INSET * 2;
  const tileW = Math.max(24, Math.round((tileH * 16) / 9));
  return p.clip.type === "video" ? <VideoTiles {...p} clip={p.clip} tileW={tileW} /> : <ImageTiles {...p} tileW={tileW} />;
}

function VideoTiles(p: StripProps & { clip: VideoClip; tileW: number }) {
  const plan = tileStrip(p.clip, p.asset, p);
  const urls = usePictures(p.project, p.asset?.id ?? null, plan);
  return <Tiles width={p.tileW} tiles={plan?.tiles.map((tile, i) => ({ x: tile.x, url: urls[i] })) ?? []} />;
}

function ImageTiles(p: StripProps & { tileW: number }) {
  const url = useImageThumbnail(p.project, p.asset?.id ?? null);
  const first = Math.floor(p.visFrom / p.tileW);
  const count = p.visTo > p.visFrom ? Math.min(80, Math.ceil(p.visTo / p.tileW) - first) : 0;
  return <Tiles width={p.tileW} tiles={Array.from({ length: count }, (_, i) => ({ x: (first + i) * p.tileW, url }))} />;
}

function Tiles({ width, tiles }: { width: number; tiles: { x: number; url?: string }[] }) {
  return (
    <div className="pointer-events-none absolute inset-0">
      {tiles.map((tile) =>
        tile.url ? <img key={tile.x} src={tile.url} alt="" draggable={false} className="absolute top-0 h-full object-cover" style={{ left: tile.x, width }} /> : null,
      )}
    </div>
  );
}

function Waveform(p: StripProps & { className: string }) {
  const total = assetFramesInComp(p.asset, p.fps);
  const buckets = Number.isFinite(total) ? Math.min(4000, Math.max(200, Math.round(total / 2))) : 1000;
  const peaks = useWaveform(p.project, p.asset?.id ?? null, buckets);
  if (peaks.length === 0 || p.visTo <= p.visFrom) return null;
  const trimStart = p.clip.type === "audio" ? p.clip.trimStart : 0;
  const framesTotal = Number.isFinite(total) ? total : p.clip.durationInFrames + trimStart;
  const h = p.height - CLIP_INSET * 2;
  const mid = h / 2;
  const amp = Math.max(1, mid - 3);
  const step = 3;
  let bars = "";
  for (let x = Math.floor(p.visFrom / step) * step; x <= p.visTo; x += step) {
    // The loudest of what the bar covers, so a short hit doesn't fall between two bars.
    const at = (px: number) => Math.floor(((trimStart + px / p.zoom) / framesTotal) * peaks.length);
    let v = 0;
    for (let i = Math.max(0, at(x)); i <= Math.min(peaks.length - 1, at(x + step)); i++) v = Math.max(v, peaks[i]);
    const dy = Math.max(0.75, v * amp);
    bars += `M${x + 1.5} ${(mid - dy).toFixed(1)}V${(mid + dy).toFixed(1)}`;
  }
  return (
    <svg className="pointer-events-none absolute left-0 top-0" width={p.width} height={h} aria-hidden>
      <path className={p.className} d={bars} fill="none" strokeWidth={1.6} strokeLinecap="round" />
    </svg>
  );
}

function KeyframeDiamonds(p: TimelineClipProps & { width: number }) {
  const frames = keyframeFrames(p.clip).filter((k) => k.frame >= 0 && k.frame <= p.clip.durationInFrames);
  return (
    <div className="absolute inset-x-0 bottom-[2px] h-[10px]">
      {frames.map((k) => (
        <span
          key={k.frame}
          role="button"
          tabIndex={-1}
          aria-label={p.keyframeLabel}
          data-tooltip={`${p.keyframeLabel} · ${k.paths.join(", ")}`}
          className="absolute top-0 h-[9px] w-[9px] -translate-x-1/2 rotate-45 cursor-ew-resize rounded-[1px] border border-bg-100 bg-amber-400 hover:bg-amber-300"
          style={{ left: Math.min(p.width - 5, Math.max(5, k.frame * p.zoom)) }}
          onPointerDown={(e) => {
            e.stopPropagation();
            p.onKeyframePointerDown(e, p.clip.id, k.frame);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            p.onKeyframeDelete(p.clip.id, k.frame);
          }}
        />
      ))}
    </div>
  );
}
