import React, { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as Remotion from "remotion";
import { Img, OffthreadVideo, Sequence } from "remotion";
import { applyEasing, resolveAnimatable, speedAtFrame } from "./schema";
import type { Asset, AudioClip, ImageClip, SpeedCurve, VideoClip } from "./schema";
import { assetUrl, clamp01, isSilent, playerUrl, soundUrl } from "./assets";
import { findEffect, useChromaCanvas } from "./effects";

const fill: React.CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%" };

// The engine also runs inside adopted projects pinned to older Remotion 4 releases, so the
// media components and prop names are picked at runtime instead of imported by name.
type AnyMedia = React.ComponentType<Record<string, unknown>>;
const R = Remotion as unknown as Record<string, unknown>;
const HtmlVideo = (R.Html5Video ?? R.Video) as AnyMedia;
const HtmlAudio = (R.Html5Audio ?? R.Audio) as AnyMedia;

function remotionPatch(): number {
  const m = /^4\.0\.(\d+)/.exec(String(R.VERSION ?? ""));
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

// `startFrom` was renamed `trimBefore` in Remotion 4.0.319; newer versions reject the old name.
const TRIM_PROP = remotionPatch() >= 319 ? "trimBefore" : "startFrom";

function trimProps(frames: number): Record<string, number> {
  return frames > 0 ? { [TRIM_PROP]: frames } : {};
}

export function isRendering(): boolean {
  const get = R.getRemotionEnvironment as (() => { isRendering: boolean }) | undefined;
  if (typeof get === "function") return get().isRendering;
  return typeof window !== "undefined" && Boolean((window as { remotion_isRendering?: boolean }).remotion_isRendering);
}

/** Keys every presented frame of a playing <video> (player side; renders use onVideoFrame). */
function useVideoFrames(ref: React.RefObject<HTMLVideoElement | null>, onFrame: ((v: HTMLVideoElement) => void) | null) {
  useEffect(() => {
    const video = ref.current;
    if (!video || !onFrame) return;
    type RVFC = (cb: () => void) => number;
    const withCallback = video as HTMLVideoElement & { requestVideoFrameCallback?: RVFC; cancelVideoFrameCallback?: (id: number) => void };
    let id = 0;
    let stopped = false;
    const draw = () => {
      if (!stopped && video.readyState >= 2) onFrame(video);
    };
    const loop = () => {
      draw();
      if (!stopped && withCallback.requestVideoFrameCallback) id = withCallback.requestVideoFrameCallback(loop);
    };
    if (withCallback.requestVideoFrameCallback) id = withCallback.requestVideoFrameCallback(loop);
    video.addEventListener("seeked", draw);
    video.addEventListener("loadeddata", draw);
    return () => {
      stopped = true;
      if (id && withCallback.cancelVideoFrameCallback) withCallback.cancelVideoFrameCallback(id);
      video.removeEventListener("seeked", draw);
      video.removeEventListener("loadeddata", draw);
    };
  }, [ref, onFrame]);
}

/** The speed at each clip frame and how many source frames have played before it. */
function curveTable(curve: SpeedCurve, frames: number): { speeds: number[]; source: number[] } {
  const n = Math.max(1, frames);
  const speeds: number[] = new Array(n);
  const source: number[] = new Array(n + 1);
  source[0] = 0;
  for (let f = 0; f < n; f++) {
    speeds[f] = speedAtFrame(curve.points, f);
    source[f + 1] = source[f] + speeds[f];
  }
  return { speeds, source };
}

/** How far the player lets the video drift from the curve before seeking, in seconds. */
const CURVE_DRIFT_SECS = 0.12;

/**
 * Plays a <video> or <audio> along a speed curve in the player: its playbackRate changes as the curve
 * says and it only seeks when it drifted from the accumulated table, so nothing remounts per frame.
 * The sound follows at the same rate, with the browser's pitch preservation.
 */
function useCurvePlayback(
  ref: React.RefObject<HTMLMediaElement | null>,
  clip: VideoClip,
  src: string,
  volume: (frame: number) => number,
  muted: boolean,
) {
  const frame = (R.useCurrentFrame as () => number)();
  const { fps } = (R.useVideoConfig as () => { fps: number })();
  const table = useMemo(() => curveTable(clip.speedCurve ?? { points: [] }, clip.durationInFrames), [clip.speedCurve, clip.durationInFrames]);
  const at = Math.max(0, Math.min(table.source.length - 2, Math.round(frame)));
  const speed = Math.max(0.0625, Math.min(16, table.speeds[at] ?? 1));
  // The trim and the curve count frames of the composition, whatever the footage's own rate is.
  const want = (clip.trimStart + table.source[at]) / fps;
  const lastFrame = useRef(frame);
  const pauseTimer = useRef<number | null>(null);

  // A frame later than the last one is playback; a jump is a scrub (seek, don't play).
  useLayoutEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.playbackRate = speed;
    v.volume = Math.max(0, Math.min(1, volume(frame) * (muted ? 0 : 1)));
    const advanced = Math.abs(frame - lastFrame.current) <= 2;
    lastFrame.current = frame;
    // While playing, a seek still decoding (a long GOP takes a second or more) is left to land:
    // starting another one every few frames cancelled it each time and the clip stayed black.
    if (Math.abs(v.currentTime - want) > CURVE_DRIFT_SECS && !(advanced && v.seeking)) v.currentTime = want;
    if (pauseTimer.current !== null) window.clearTimeout(pauseTimer.current);
    pauseTimer.current = null;
    if (advanced) {
      void v.play().catch(() => undefined);
      // The frame stops ticking when the player pauses: stop the sound shortly after.
      pauseTimer.current = window.setTimeout(() => {
        v.pause();
        pauseTimer.current = null;
      }, 200);
    } else {
      v.pause();
    }
  }, [frame, speed, want, muted, volume, ref]);

  useEffect(() => {
    const v = ref.current;
    if (v) v.currentTime = want; // the first frame, before anything plays
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);
}

/** A clip with a speed curve in the player. */
const CurveVideo: React.FC<{
  clip: VideoClip;
  src: string;
  style: React.CSSProperties;
  volume: (frame: number) => number;
  muted: boolean;
  crossOrigin?: "anonymous";
  videoRef: React.RefObject<HTMLVideoElement | null>;
}> = ({ clip, src, style, volume, muted, crossOrigin, videoRef }) => {
  useCurvePlayback(videoRef, clip, src, volume, muted);
  return <video ref={videoRef} src={src} crossOrigin={crossOrigin} muted={muted} playsInline style={style} />;
};

/** And the sound the app made for it, which then plays instead of the video's own. */
const CurveAudio: React.FC<{ clip: VideoClip; src: string; volume: (frame: number) => number; muted: boolean }> = ({ clip, src, volume, muted }) => {
  const ref = useRef<HTMLAudioElement>(null);
  useCurvePlayback(ref, clip, src, volume, muted);
  return <audio ref={ref} src={src} muted={muted} />;
};

/** The picture of a clip that another component draws: here it only plays, out of sight, and each of its
 *  frames is handed over. */
export interface DrawnElsewhere {
  onFrame: (source: CanvasImageSource) => void;
  /** What the player plays instead of the file. */
  playerSrc?: string;
  /** Its frames are handed over and it is still seen (a shader transition reads them): its own look stays. */
  keepShown?: boolean;
}

/** One callback for the frames that go to a chroma key and to whatever else reads them. */
function useBothFrames(a: ((s: CanvasImageSource) => void) | null, b: ((s: CanvasImageSource) => void) | null) {
  return useMemo(() => (a && b ? (s: CanvasImageSource) => (a(s), b(s)) : (a ?? b)), [a, b]);
}

/**
 * Footage: OffthreadVideo when rendering (frame-exact, handles long files and any codec
 * ffmpeg reads), a plain HTML5 video in the player (streams with HTTP Range, seeks fast).
 * The clip's own audio plays with the clip volume × track volume, unless the track is muted. When the
 * app made another sound for it (the voice clean, leveled, to one side), that one plays instead.
 */
export const VideoContent: React.FC<{ clip: VideoClip; asset: Asset; trackVolume: number; muted: boolean; picture?: DrawnElsewhere }> = ({
  clip,
  asset,
  trackVolume,
  muted: silenced,
  picture,
}) => {
  const muted = silenced || isSilent(asset);
  const shared = picture?.keepShown ? picture : undefined;
  const drawn = shared ? undefined : picture;
  const chroma = drawn ? undefined : findEffect(clip.effects, "chroma-key");
  const { canvasRef, onFrame } = useChromaCanvas(chroma?.color ?? "#00ff00", chroma?.tolerance ?? 0.3);
  const videoRef = useRef<HTMLVideoElement>(null);
  const rendering = isRendering();
  const frame = (R.useCurrentFrame as () => number)();
  const { fps } = (R.useVideoConfig as () => { fps: number })();
  // What the player is given to draw may come without the file's sound.
  const sound = soundUrl(clip, fps) ?? (drawn?.playerSrc && !rendering ? playerUrl(asset) : undefined);
  const hidden = !!drawn || !!chroma;
  const pixels = useBothFrames(drawn?.onFrame ?? (chroma ? onFrame : null), shared?.onFrame ?? null);
  useVideoFrames(videoRef, rendering ? null : pixels);
  const fit = clip.fit ?? "contain";
  const volume = (f: number) => (clip.volume === undefined ? 1 : resolveAnimatable(clip.volume, f)) * trackVolume;
  if (clip.speedCurve) {
    const table = curveTable(clip.speedCurve, clip.durationInFrames);
    const at = Math.max(0, Math.min(table.source.length - 2, Math.round(frame)));
    if (rendering) {
      // Frame-exact: each rendered frame starts the source where the accumulated curve says.
      return (
        <>
          <Sequence from={frame} name="speed">
            <OffthreadVideo
              src={assetUrl(asset)}
              {...trimProps(Math.round(clip.trimStart + table.source[at]))}
              playbackRate={table.speeds[at] ?? 1}
              volume={volume(frame)}
              muted={muted || sound !== undefined}
              pauseWhenBuffering
              onVideoFrame={pixels ?? undefined}
              style={{ ...fill, objectFit: fit, opacity: hidden ? 0 : 1 }}
            />
            {sound ? (
              <HtmlAudio
                src={sound}
                {...trimProps(Math.round(clip.trimStart + table.source[at]))}
                playbackRate={table.speeds[at] ?? 1}
                volume={volume(frame)}
                muted={muted}
              />
            ) : null}
          </Sequence>
          {chroma ? <canvas ref={canvasRef} style={{ ...fill, objectFit: fit }} /> : null}
        </>
      );
    }
    return (
      <>
        <CurveVideo
          clip={clip}
          src={drawn?.playerSrc ?? playerUrl(asset)}
          style={{ ...fill, objectFit: fit, opacity: hidden ? 0 : 1 }}
          volume={volume}
          muted={muted || sound !== undefined}
          crossOrigin={pixels ? "anonymous" : undefined}
          videoRef={videoRef}
        />
        {sound ? <CurveAudio clip={clip} src={sound} volume={volume} muted={muted} /> : null}
        {chroma ? <canvas ref={canvasRef} style={{ ...fill, objectFit: fit }} /> : null}
      </>
    );
  }
  const common = {
    src: rendering ? assetUrl(asset) : (drawn?.playerSrc ?? playerUrl(asset)),
    ...trimProps(clip.trimStart),
    playbackRate: clip.playbackRate ?? 1,
    volume,
    muted: muted || sound !== undefined,
    pauseWhenBuffering: true,
    // Its pixels are read; the player page has an opaque origin, so media must be CORS-clean.
    crossOrigin: pixels ? "anonymous" : undefined,
    style: { ...fill, objectFit: fit, opacity: hidden ? 0 : 1 },
  };
  const video = rendering ? (
    <OffthreadVideo {...(common as React.ComponentProps<typeof OffthreadVideo>)} onVideoFrame={pixels ?? undefined} />
  ) : (
    <HtmlVideo {...common} ref={videoRef} />
  );
  // Always in the same place of the tree: the <video> isn't mounted again, black, when its sound is ready.
  return (
    <>
      {video}
      {sound ? <HtmlAudio src={sound} {...trimProps(clip.trimStart)} playbackRate={clip.playbackRate ?? 1} volume={volume} muted={muted} pauseWhenBuffering /> : null}
      {chroma ? <canvas ref={canvasRef} style={{ ...fill, objectFit: fit }} /> : null}
    </>
  );
};

/** `children` is what another component draws instead of the picture: it zooms with it. */
export const ImageContent: React.FC<{ clip: ImageClip; asset: Asset; frame: number; picture?: DrawnElsewhere; children?: React.ReactNode }> = ({ clip, asset, frame, picture, children }) => {
  const shared = picture?.keepShown ? picture : undefined;
  const drawn = shared ? undefined : picture;
  const chroma = drawn ? undefined : findEffect(clip.effects, "chroma-key");
  const { canvasRef, onFrame } = useChromaCanvas(chroma?.color ?? "#00ff00", chroma?.tolerance ?? 0.3);
  const hidden = !!drawn || !!chroma;
  const pixels = useBothFrames(drawn?.onFrame ?? (chroma ? onFrame : null), shared?.onFrame ?? null);
  const fit = clip.fit ?? "cover";
  let kb: React.CSSProperties = {};
  if (clip.kenBurns) {
    const k = clip.kenBurns;
    const p = applyEasing("ease-in-out", clamp01(frame / Math.max(1, clip.durationInFrames - 1)));
    const scale = k.fromScale + (k.toScale - k.fromScale) * p;
    const x = k.fromX + (k.toX - k.fromX) * p;
    const y = k.fromY + (k.toY - k.fromY) * p;
    kb = { transform: `translate(${x}px, ${y}px) scale(${scale})`, transformOrigin: "center" };
  }
  return (
    <div style={{ ...fill, overflow: "hidden" }}>
      <Img
        src={assetUrl(asset)}
        crossOrigin={pixels ? "anonymous" : undefined}
        onLoad={pixels ? (e: React.SyntheticEvent<HTMLImageElement>) => pixels(e.currentTarget) : undefined}
        style={{ ...fill, objectFit: fit, opacity: hidden ? 0 : 1, ...kb }}
      />
      {children ? <div style={{ ...fill, ...kb }}>{children}</div> : null}
      {chroma ? <canvas ref={canvasRef} style={{ ...fill, objectFit: fit, ...kb }} /> : null}
    </div>
  );
};

export const AudioContent: React.FC<{ clip: AudioClip; asset: Asset; trackVolume: number; muted: boolean }> = ({
  clip,
  asset,
  trackVolume,
  muted: silenced,
}) => {
  const muted = silenced || isSilent(asset);
  const { fps } = (R.useVideoConfig as () => { fps: number })();
  const fadeIn = clip.fadeIn ?? 0;
  const fadeOut = clip.fadeOut ?? 0;
  const volume = (f: number) => {
    let v = clip.volume === undefined ? 1 : resolveAnimatable(clip.volume, f);
    if (fadeIn > 0) v *= clamp01(f / fadeIn);
    if (fadeOut > 0) v *= clamp01((clip.durationInFrames - f) / fadeOut);
    return v * trackVolume;
  };
  return <HtmlAudio src={soundUrl(clip, fps) ?? assetUrl(asset)} {...trimProps(clip.trimStart)} volume={volume} muted={muted} pauseWhenBuffering />;
};
