import { useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type Ref } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Loader2 } from "lucide-react";
// The captions' face, bundled as the Subtitles tab has it: the app's security policy doesn't load Google Fonts.
import "@fontsource/anton/latin-400.css";
import { invoke } from "@/lib/ipc";
import { useTranslations } from "@/lib/i18n";
import { captionPages, captionWords } from "@/lib/video/captionLook";
import { captionStyleById, captionStyleFields } from "@/lib/video/captionStyles";
import { toCaptions, type WordTiming } from "@/lib/video/captions";
import { useLightCopy } from "@/lib/video/lightCopies";
import { centerAt, cropAt, REFRAME_DEFAULTS, REFRAME_HEIGHT, REFRAME_WIDTH, trackOf, type ReframeAnalysis } from "@/lib/video/reframe";
import { SHORT_STYLE } from "@/lib/video/shorts";
import type { Asset } from "@/lib/video/timelineSchema";

/** Where the window can play a file of the project from: its light copy, or the file itself. */
function useAssetUrl(workspace: string, slug: string, asset: Asset): string | null {
  const copy = useLightCopy(workspace, slug, asset.id);
  const light = copy?.state === "ready" && copy.path ? copy.path : null;
  const [original, setOriginal] = useState<string | null>(null);
  useEffect(() => {
    if (light) return;
    let alive = true;
    const path = `${workspace.replace(/[\\/]+$/, "")}/videos/${slug}/${asset.src}`;
    invoke<{ localPath: string }>("agent_prepare_video", { path, scope: null, workspace })
      .then((r) => alive && setOriginal(r.localPath))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [light, workspace, slug, asset.src]);
  const file = light ?? original;
  return file ? convertFileSrc(file) : null;
}

export interface ShortPlayer {
  /** Plays from a moment of the file to the end of the short. */
  play: (fromMs: number) => void;
  pause: () => void;
}

/** A moment as the short will be: vertical, on the face once it's known where it is, with its captions. */
export function ShortPreview({ workspace, slug, asset, words, startMs, endMs, faces, width, onPlaying, ref }: { workspace: string; slug: string; asset: Asset; words: readonly WordTiming[]; startMs: number; endMs: number; faces: ReframeAnalysis | null; width: number; onPlaying: (on: boolean) => void; ref: Ref<ShortPlayer> }) {
  const t = useTranslations().videoPanel;
  const url = useAssetUrl(workspace, slug, asset);
  const video = useRef<HTMLVideoElement>(null);
  const [ms, setMs] = useState(startMs);
  const [size, setSize] = useState<{ w: number; h: number } | null>(asset.width && asset.height ? { w: asset.width, h: asset.height } : null);
  const [broken, setBroken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const ends = useRef(endMs);
  useEffect(() => {
    ends.current = endMs;
  }, [endMs]);

  // At rest it shows the moment's first picture.
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    el.pause();
    el.currentTime = startMs / 1000;
    setMs(startMs);
  }, [startMs, url]);

  useImperativeHandle(ref, () => ({
    play: (fromMs) => {
      const el = video.current;
      if (!el) return;
      el.currentTime = fromMs / 1000;
      void el.play().catch(() => undefined);
    },
    pause: () => video.current?.pause(),
  }));

  const run = () => {
    onPlaying(true);
    const step = () => {
      const el = video.current;
      if (!el || el.paused) return;
      const now = el.currentTime * 1000;
      setMs(now);
      if (now >= ends.current) el.pause();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  const track = useMemo(() => (faces ? trackOf(faces, REFRAME_DEFAULTS.mode, REFRAME_DEFAULTS.smoothingMs) : null), [faces]);
  const f = width / REFRAME_WIDTH;
  let place: CSSProperties = { inset: 0, width: "100%", height: "100%", objectFit: "cover" };
  if (size) {
    const at = (track && centerAt(track, ms)) ?? { cx: size.w / 2, cy: size.h / 2 };
    // The light copy is smaller than the file the faces were found in: the same picture, other pixels.
    const zoom = faces ? REFRAME_DEFAULTS.zoom : 100;
    const crop = cropAt(REFRAME_WIDTH, REFRAME_HEIGHT, size.w, size.h, at.cx, at.cy, zoom);
    const s = Math.max(REFRAME_WIDTH / size.w, REFRAME_HEIGHT / size.h) * crop.scale;
    place = { width: size.w * s * f, height: size.h * s * f, left: (crop.x - (size.w * s) / 2) * f, top: (crop.y - (size.h * s) / 2) * f, maxWidth: "none" };
  }

  return (
    <div className="relative shrink-0 overflow-hidden rounded-[8px] bg-black" style={{ width, height: (width * REFRAME_HEIGHT) / REFRAME_WIDTH }}>
      {url && broken !== url && (
        <video
          ref={video}
          src={url}
          playsInline
          preload="metadata"
          className="absolute"
          style={place}
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            el.currentTime = startMs / 1000;
            if (!asset.width || !asset.height) setSize({ w: el.videoWidth, h: el.videoHeight });
          }}
          onSeeked={() => setReady(true)}
          onPlay={run}
          onPause={() => onPlaying(false)}
          onError={() => setBroken(url)}
        />
      )}
      {broken && broken === url ? (
        <p className="absolute inset-0 flex items-center justify-center px-5 text-center text-[12px] leading-snug text-white/80">{t.shortsCantPlay}</p>
      ) : (
        !ready && <Loader2 className="absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 animate-spin text-white/70" />
      )}
      <Caption words={words} startMs={startMs} endMs={endMs} ms={ms} scale={f} />
    </div>
  );
}

/** The short's captions at a moment, drawn with the same look file as the player and the render. */
function Caption({ words, startMs, endMs, ms, scale }: { words: readonly WordTiming[]; startMs: number; endMs: number; ms: number; scale: number }) {
  const look = useMemo(() => captionStyleFields(captionStyleById(SHORT_STYLE)!, { width: REFRAME_WIDTH, height: REFRAME_HEIGHT }), []);
  const pages = useMemo(() => {
    const said = words.filter((w) => (w.startMs + w.endMs) / 2 >= startMs && (w.startMs + w.endMs) / 2 < endMs);
    return captionPages({ captions: toCaptions(said.map((w) => ({ ...w, startMs: w.startMs - startMs, endMs: w.endMs - startMs }))), mode: look.mode, maxWords: look.maxWords });
  }, [words, startMs, endMs, look]);
  const at = Math.max(0, ms - startMs);
  // At rest the first words show, though they're said a moment later.
  const page = pages.find((p) => at >= p.startMs && at < p.endMs) ?? (at < (pages[0]?.startMs ?? 0) ? pages[0] : undefined);
  if (!page) return null;
  const { style } = look;
  const px = (v: number) => `${v * scale}px`;
  return (
    <div
      className="pointer-events-none absolute left-1/2 text-center"
      style={{
        top: px(look.transform.y as number),
        width: px(style.maxWidth ?? REFRAME_WIDTH),
        transform: "translate(-50%, -50%)",
        fontFamily: `"${style.fontFamily}", Inter, sans-serif`,
        fontSize: px(style.fontSize),
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeight,
        color: style.color,
        WebkitTextStroke: style.stroke ? `${px(style.strokeWidth ?? style.fontSize * 0.07)} ${style.stroke}` : undefined,
        paintOrder: "stroke fill",
        textTransform: look.uppercase ? "uppercase" : undefined,
      }}
    >
      {captionWords({ mode: look.mode, highlightColor: look.highlightColor, active: look.active }, page.tokens, at).map((w, i) => (
        <span key={i}>
          {w.space ? " " : null}
          <span style={w.css as CSSProperties}>{w.text}</span>
        </span>
      ))}
    </div>
  );
}
