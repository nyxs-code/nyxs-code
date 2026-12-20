import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as Remotion from "remotion";
import { staticFile } from "remotion";
import { cutoutNeeds, resolveAnimatable, sourceSecs } from "./schema";
import type { Asset, Clip, Composition, ImageClip, VideoClip } from "./schema";
import { drawsInSoftware, load, paint, type CutoutLook, type CutoutPictures } from "./cutoutPainter";
import { findEffect, vignetteStops } from "./effects";
import { ImageContent, VideoContent } from "./media";
import { clipPicture } from "./pictureFrame";

export type PersonClip = VideoClip | ImageClip;

/** The cutouts the app made, by asset id: one file with the picture and its matte, at the file's own times,
 *  and the seconds of it that were looked at. A `url` without a protocol is a file in public/. */
export type CutoutSources = Record<string, { url: string; spans: [number, number][]; width: number; height: number }>;

let sources: CutoutSources = {};
/** Whether a picture may go out with a background that was to be taken out: to look at, never as a video. */
let mayLack = false;

export function setCutouts(map: CutoutSources | undefined | null, lacking?: boolean) {
  sources = map ?? {};
  mayLack = !!lacking;
}

const env = Remotion as unknown as { getRemotionEnvironment?: () => { isRendering: boolean } };
const isRendering = () =>
  typeof env.getRemotionEnvironment === "function" ? env.getRemotionEnvironment().isRendering : typeof window !== "undefined" && Boolean((window as { remotion_isRendering?: boolean }).remotion_isRendering);

export interface Cutout {
  /** As an asset has it: a file in public/, or an address. */
  src: string;
  url: string;
  width: number;
  height: number;
}

/** The clips of a composition whose people are drawn apart, each with its file, once it is ready. A render
 *  without one stops: a video never goes out with a background it shouldn't have and no word about it. */
export function cutoutsOf(composition: Composition): Map<string, Cutout> {
  const out = new Map<string, Cutout>();
  const lacking = new Set<string>();
  for (const need of cutoutNeeds(composition)) {
    const { clip } = need;
    const source = sources[clip.assetId];
    const from = clip.type === "image" ? 0 : sourceSecs(clip, need.from, composition.fps);
    const to = clip.type === "image" ? 0 : sourceSecs(clip, need.to, composition.fps);
    if (source?.spans.some(([a, b]) => a <= from + 1e-6 && b >= to - 1e-6)) {
      out.set(clip.id, { src: source.url, url: /^[a-z][a-z\d+.-]*:/i.test(source.url) ? source.url : staticFile(source.url), width: source.width, height: source.height });
    } else lacking.add(clip.id);
  }
  for (const id of lacking) out.delete(id);
  if (lacking.size && isRendering() && !mayLack) throw new Error(`The background of ${[...lacking].map((id) => `"${id}"`).join(", ")} hasn't been taken out yet, so the video would go out with it.`);
  return out;
}

/** What the player drew last of a clip, for whoever draws its people somewhere else: one video is
 *  decoded and both come from the same frame. */
interface Drawn {
  pictures: CutoutPictures | null;
  others: Set<() => void>;
}
const drawn = new Map<string, Drawn>();
const drawnOf = (id: string): Drawn => {
  let d = drawn.get(id);
  if (!d) drawn.set(id, (d = { pictures: null, others: new Set() }));
  return d;
};

const fill: React.CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%" };
/** Past this a render gains nothing from a bigger picture; and the player, from a bigger photo. */
const MOST = 3840;
const MOST_PLAYED = 1920;

/** What a clip's canvas measures in the player. Without a graphics card every point is the processor's work:
 *  a quarter of them. */
function fitPlayed(canvas: HTMLCanvasElement, { width, height }: CutoutPictures) {
  const k = Math.min(1, MOST_PLAYED / Math.max(width, height)) * (drawsInSoftware() ? 0.5 : 1);
  fitCanvas(canvas, Math.round(width * k), Math.round(height * k));
}

/** The clip's vignette covers its box, and the picture may not fill it, or be cut by it. */
function shadeOf(clip: PersonClip, cutout: Cutout, box: Props["box"], frame: number): CutoutLook["shade"] {
  const amount = findEffect(clip.effects, "vignette")?.amount ?? 0;
  if (amount <= 0 || !box) return undefined;
  const picture = clipPicture(clip, cutout, box, frame);
  const [clear, dark] = vignetteStops(amount);
  return {
    x: (box.width / 2 - picture.x) / picture.width,
    y: (box.height / 2 - picture.y) / picture.height,
    rx: (Math.SQRT1_2 * box.width) / picture.width,
    ry: (Math.SQRT1_2 * box.height) / picture.height,
    clear,
    dark,
  };
}

const lookOf = (clip: PersonClip, frame: number, peopleOnly?: boolean): CutoutLook => ({
  behind: clip.cutout?.behind ?? "none",
  blur: clip.cutout?.blur === undefined ? 0.45 : resolveAnimatable(clip.cutout.blur, frame),
  color: clip.cutout?.color ?? "#00b140",
  peopleOnly,
});

const sizeOf = (s: CanvasImageSource): [number, number] => {
  const v = s as Partial<Record<"videoWidth" | "videoHeight" | "naturalWidth" | "naturalHeight" | "displayWidth" | "displayHeight" | "width" | "height", number>>;
  return [v.videoWidth ?? v.naturalWidth ?? v.displayWidth ?? v.width ?? 0, v.videoHeight ?? v.naturalHeight ?? v.displayHeight ?? v.height ?? 0];
};

function fitCanvas(canvas: HTMLCanvasElement, width: number, height: number) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

interface Props {
  clip: PersonClip;
  asset: Asset;
  cutout: Cutout;
  frame: number;
  trackVolume: number;
  muted: boolean;
  /** The clip's box, for the people over a text. */
  box?: { width: number; height: number };
}

/** A clip with something else behind its people, or nothing. A clip whose people only go over a text has no
 *  `cutout` of its own and is drawn whole. */
export const CutoutContent: React.FC<Props> = (props) => (isRendering() ? <Rendered {...props} /> : <Played {...props} />);

/** Only the people of a clip, over whatever is under this. */
export const PeopleContent: React.FC<Omit<Props, "trackVolume" | "muted">> = (props) =>
  isRendering() ? <Rendered {...props} trackVolume={0} muted peopleOnly /> : <PlayedPeople {...props} />;

const objectFit = (clip: PersonClip) => clip.fit ?? (clip.type === "image" ? "cover" : "contain");

const Played: React.FC<Props> = ({ clip, asset, cutout, frame, trackVolume, muted }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const store = drawnOf(clip.id);
  const look = lookOf(clip, frame);
  const whole = !clip.cutout;
  const lookRef = useRef({ look, whole });
  lookRef.current = { look, whole };
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const { pictures } = store;
    if (!canvas || !pictures) return;
    const [w, h] = sizeOf(pictures.color as CanvasImageSource);
    if (!w || !h) return;
    fitPlayed(canvas, pictures);
    load(pictures);
    if (lookRef.current.whole) canvas.getContext("2d")?.drawImage(pictures.color as CanvasImageSource, 0, 0, w, pictures.stacked ? h / 2 : h, 0, 0, canvas.width, canvas.height);
    else paint(canvas, lookRef.current.look, pictures);
    for (const other of store.others) other();
  }, [store]);
  const onFrame = useCallback(
    (source: CanvasImageSource) => {
      store.pictures = { color: source as TexImageSource, matte: source as TexImageSource, width: cutout.width, height: cutout.height, stacked: true };
      draw();
    },
    [store, draw, cutout.width, cutout.height],
  );
  // A photo's colors come from the file itself, which can have a profile of its own.
  const photo = useRef<{ color?: HTMLImageElement; matte?: HTMLImageElement }>({});
  const onPhoto = useCallback(
    (which: "color" | "matte", img: HTMLImageElement) => {
      photo.current[which] = img;
      const { color, matte } = photo.current;
      if (!color || !matte) return;
      store.pictures = { color, matte, width: color.naturalWidth, height: color.naturalHeight, stacked: false };
      draw();
    },
    [store, draw],
  );
  // Paused, another color or blur shows at once.
  const key = `${whole} ${JSON.stringify(look)}`;
  useLayoutEffect(draw, [draw, key]);
  useEffect(() => () => void (store.pictures = null), [store]);
  const canvas = <canvas ref={canvasRef} style={{ ...fill, objectFit: objectFit(clip) }} />;
  if (clip.type === "image") {
    return (
      <>
        <Remotion.Img src={cutout.url} crossOrigin="anonymous" onLoad={(e: React.SyntheticEvent<HTMLImageElement>) => onPhoto("matte", e.currentTarget)} style={{ ...fill, opacity: 0 }} />
        <ImageContent clip={clip} asset={asset} frame={frame} picture={{ onFrame: (s) => onPhoto("color", s as HTMLImageElement) }}>
          {canvas}
        </ImageContent>
      </>
    );
  }
  return (
    <>
      <VideoContent clip={clip} asset={asset} trackVolume={trackVolume} muted={muted} picture={{ onFrame, playerSrc: cutout.url }} />
      {canvas}
    </>
  );
};
const NOTHING = { onFrame: () => undefined };

const PlayedPeople: React.FC<Omit<Props, "trackVolume" | "muted">> = ({ clip, asset, cutout, frame, box }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const store = drawnOf(clip.id);
  const shade = JSON.stringify(shadeOf(clip, cutout, box, frame) ?? null);
  const look = useMemo(() => ({ ...lookOf(clip, 0, true), shade: (JSON.parse(shade) as CutoutLook["shade"] | null) ?? undefined }), [clip, shade]);
  useLayoutEffect(() => {
    const draw = () => {
      const canvas = canvasRef.current;
      const { pictures } = store;
      if (!canvas || !pictures) return;
      fitPlayed(canvas, pictures);
      paint(canvas, look, pictures);
    };
    const { pictures } = store;
    if (pictures && sizeOf(pictures.color as CanvasImageSource)[0]) {
      load(pictures);
      draw();
    }
    store.others.add(draw);
    return () => void store.others.delete(draw);
  }, [store, look]);
  const canvas = <canvas ref={canvasRef} style={{ ...fill, objectFit: objectFit(clip) }} />;
  return clip.type === "image" ? (
    <ImageContent clip={clip} asset={asset} frame={frame} picture={NOTHING}>
      {canvas}
    </ImageContent>
  ) : (
    canvas
  );
};

/** A render takes the colors from the file itself, at its size, and the matte from the cutout: Remotion hands
 *  over both for the same frame before it takes the picture. */
const Rendered: React.FC<Props & { peopleOnly?: boolean }> = ({ clip, asset, cutout, frame, trackVolume, muted, peopleOnly, box }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const got = useRef<{ frame: number; color?: CanvasImageSource; matte?: CanvasImageSource }>({ frame: -1 });
  const whole = !clip.cutout && !peopleOnly;
  const look = { ...lookOf(clip, frame, peopleOnly), shade: peopleOnly ? shadeOf(clip, cutout, box, frame) : undefined };
  const now = useRef({ frame, look });
  now.current = { frame, look };
  const take = useCallback((which: "color" | "matte", source: CanvasImageSource) => {
    const at = now.current.frame;
    // A photo is handed over once, and stays for every frame.
    if (clip.type === "video" && got.current.frame !== at) got.current = { frame: at };
    got.current[which] = source;
    const { color, matte } = got.current;
    const canvas = canvasRef.current;
    if (!color || !matte || !canvas) return;
    const [w, h] = sizeOf(color);
    if (!w || !h) return;
    const k = Math.min(1, MOST / Math.max(w, h));
    fitCanvas(canvas, Math.round(w * k), Math.round(h * k));
    const pictures: CutoutPictures = { color: color as TexImageSource, matte: matte as TexImageSource, width: w, height: h, stacked: false };
    load(pictures);
    paint(canvas, now.current.look, pictures);
  }, [clip.type]);
  const onColor = useCallback((s: CanvasImageSource) => take("color", s), [take]);
  const onMatte = useCallback((s: CanvasImageSource) => take("matte", s), [take]);
  const key = JSON.stringify(look);
  useLayoutEffect(() => {
    const { matte } = got.current;
    if (clip.type === "image" && matte) take("matte", matte);
  }, [key, clip.type, take]);
  const pack = useMemo<Asset>(() => ({ ...asset, src: cutout.src, width: cutout.width, height: cutout.height * 2 }), [asset, cutout]);
  const silent = useMemo(() => ({ ...clip, sound: undefined, pan: undefined, volume: 0 }) as VideoClip, [clip]);
  if (clip.type === "image") {
    return (
      <>
        <Remotion.Img src={cutout.url} crossOrigin="anonymous" onLoad={(e: React.SyntheticEvent<HTMLImageElement>) => onMatte(e.currentTarget)} style={{ ...fill, opacity: 0 }} />
        <ImageContent clip={clip} asset={asset} frame={frame} picture={{ onFrame: onColor }}>
          <canvas ref={canvasRef} style={{ ...fill, objectFit: objectFit(clip) }} />
        </ImageContent>
      </>
    );
  }
  if (whole) return <VideoContent clip={clip} asset={asset} trackVolume={trackVolume} muted={muted} />;
  return (
    <>
      <VideoContent clip={peopleOnly ? silent : clip} asset={asset} trackVolume={trackVolume} muted={muted} picture={{ onFrame: onColor }} />
      <VideoContent clip={silent} asset={pack} trackVolume={0} muted picture={{ onFrame: onMatte }} />
      <canvas ref={canvasRef} style={{ ...fill, objectFit: objectFit(clip) }} />
    </>
  );
};

export const hasPeople = (clip: Clip): clip is PersonClip => clip.type === "video" || clip.type === "image";
