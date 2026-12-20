import React, { createContext, useContext } from "react";
import { applyEasing, clipFit, resolveCover, resolveCrop, resolveFocus, resolveMask } from "./schema";
import type { Asset, Clip, Composition, Effect, ImageClip, SceneClip, VideoClip } from "./schema";
import { cssFilter } from "./effects";
import { coverArea, frameStyles, lineEnds, pictureBox, shapePath, shapePx, shortSide, type LookBox, type CoverArea, type LookStyle, type PictureMove } from "./frameLook";

export type PictureClip = VideoClip | ImageClip | SceneClip;

/** The clip whose crop is being dragged in the player: it shows whole meanwhile, and the player
 *  darkens what is cut off. Never set when rendering. */
export const CroppingClip = createContext<string | null>(null);

export const clipPicture = (clip: Clip, asset: Pick<Asset, "width" | "height"> | undefined, composition: Pick<Composition, "width" | "height">, frame: number): LookBox =>
  pictureBox(composition, asset, clipFit(clip), resolveFocus(clip, frame));

/** Where the slow zoom of a still picture has it at a frame. */
export function kenBurnsAt(clip: PictureClip, frame: number): PictureMove | undefined {
  if (clip.type !== "image" || !clip.kenBurns) return undefined;
  const k = clip.kenBurns;
  const p = applyEasing("ease-in-out", Math.min(1, Math.max(0, frame / Math.max(1, clip.durationInFrames - 1))));
  const at = (from: number, to: number) => from + (to - from) * p;
  return { x: at(k.fromX, k.toX), y: at(k.fromY, k.toY), scale: at(k.fromScale, k.toScale) };
}

const css = (style: LookStyle) => style as React.CSSProperties;
const fill: React.CSSProperties = { position: "absolute", inset: 0 };

/**
 * A clip's picture inside its crop and its mask, with the areas it covers. The elements are always
 * the same ones, so putting a mask on or off never loads the video again.
 */
export const PictureFrame: React.FC<{
  clip: PictureClip;
  asset: Asset | undefined;
  composition: Pick<Composition, "width" | "height">;
  frame: number;
  /** What goes over the picture and stays with the box when the picture moves in it. */
  over?: React.ReactNode;
  children: React.ReactNode;
}> = ({ clip, asset, composition, frame, over, children }) => {
  const cropping = useContext(CroppingClip) === clip.id;
  const box = { width: composition.width, height: composition.height };
  const picture = clipPicture(clip, asset, composition, frame);
  const crop = cropping ? undefined : resolveCrop(clip.crop, frame);
  const mask = cropping ? undefined : resolveMask(clip.mask, frame);
  const styles = frameStyles(box, picture, crop, mask);
  const covers = (clip.effects ?? []).filter((e): e is Extract<Effect, { kind: "cover" }> => e.kind === "cover");
  const framed = !!(clip.crop || clip.mask);
  const border = mask ? clip.mask?.border : undefined;
  const move = kenBurnsAt(clip, frame);
  const placed: React.CSSProperties =
    resolveFocus(clip, frame) && asset?.width && asset.height ? { position: "absolute", left: picture.x, top: picture.y, width: picture.width, height: picture.height } : fill;
  const areas = covers.map((c) => coverArea(box, picture, resolveCover(c, frame), move));
  const hiding = areas.length ? coverFilterId(areas) : null;
  const looks = framed ? cssFilter(clip.effects?.filter((e) => e.kind !== "drop-shadow"), frame) : undefined;
  return (
    <div style={css(styles.outer)}>
      <div style={css(styles.inner)}>
        <div style={css(styles.window)}>
          <div style={{ ...fill, filter: looks }}>
            <div style={{ ...fill, overflow: "hidden", filter: hiding ? `url(#${hiding})` : undefined }}>
              <div style={placed}>{children}</div>
              {over}
            </div>
            {hiding ? <CoverFilter id={hiding} areas={areas} /> : null}
          </div>
          {mask && border && border.width > 0 ? <Border box={box} picture={picture} mask={mask} border={border} /> : null}
        </div>
      </div>
    </div>
  );
};

/** The same areas always give the same id, and any change another one: a filter that changes while
 *  its id stays can be drawn a frame late. */
function coverFilterId(areas: CoverArea[]): string {
  let h = 5381;
  for (const ch of JSON.stringify(areas)) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return `nyxs-cover-${h.toString(36)}`;
}

/**
 * What covers the areas, as one filter of the picture itself and not as something laid over it. An
 * element over the picture, also one with `backdrop-filter`, is cut by a transition on its own: the
 * picture showed along the cut, and a blur that sees only a sliver of it doesn't blur it.
 *
 * Each area takes its whole upright box out of the picture and puts the blur or the color there, with
 * primitives that need nothing loaded. A round or turned one then gives its corners back through a small
 * picture: were that one late, the box would stay hidden whole, never shown. (An `feImage` of an element
 * of the page would need no loading, but over a playing video it is drawn out of place.)
 */
const CoverFilter: React.FC<{ id: string; areas: CoverArea[] }> = ({ id, areas }) => (
  <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden>
    <defs>
      <filter id={id} filterUnits="objectBoundingBox" primitiveUnits="userSpaceOnUse" x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB">
        {areas.flatMap((a, i) => {
          const before = i === 0 ? "SourceGraphic" : `done${i - 1}`;
          return [
            <feFlood key={`f${i}`} {...a.bounds} floodColor={a.color ?? "#000"} result={`box${i}`} />,
            <feComposite key={`o${i}`} in={before} in2={`box${i}`} operator="out" result={`rest${i}`} />,
            ...a.blurs.map((sigma, k) => (
              <feGaussianBlur key={`b${i}-${k}`} in={k === 0 ? "SourceGraphic" : `blur${i}`} stdDeviation={sigma} {...(k === a.blurs.length - 1 ? a.bounds : {})} result={`blur${i}`} />
            )),
            // By the picture's edge a blur mixes in the nothing past it: laid over itself it is solid
            // again, and it stays inside the picture.
            <feMerge key={`m${i}`} result={`solid${i}`}>
              {(a.blurs.length ? [0, 1, 2, 3] : [0]).map((k) => (
                <feMergeNode key={k} in={a.blurs.length ? `blur${i}` : `box${i}`} />
              ))}
            </feMerge>,
            <feComposite key={`i${i}`} in={`solid${i}`} in2="SourceAlpha" operator="in" result={`cover${i}`} />,
            ...(a.corners
              ? [
                  <feImage key={`c${i}`} {...a.corners.at} preserveAspectRatio="none" href={`data:image/svg+xml,${encodeURIComponent(a.corners.svg)}`} result={`corners${i}`} />,
                  <feComposite key={`k${i}`} in={before} in2={`corners${i}`} operator="in" result={`back${i}`} />,
                ]
              : []),
            <feMerge key={`d${i}`} result={`done${i}`}>
              <feMergeNode in={`rest${i}`} />
              <feMergeNode in={`cover${i}`} />
              {a.corners ? <feMergeNode in={`back${i}`} /> : null}
            </feMerge>,
          ];
        })}
      </filter>
    </defs>
  </svg>
);

/** The mask's colored edge: a line twice as wide along it, whose outer half the mask cuts off. */
const Border: React.FC<{
  box: { width: number; height: number };
  picture: LookBox;
  mask: NonNullable<ReturnType<typeof resolveMask>>;
  border: { width: number; color: string };
}> = ({ box, picture, mask, border }) => {
  const s = shapePx(picture, mask);
  const width = border.width * (mask.shape === "line" ? shortSide(picture) : Math.min(s.width, s.height));
  const ends = mask.shape === "line" ? lineEnds(box, s) : null;
  const d = ends ? `M${ends[0].x} ${ends[0].y}L${ends[1].x} ${ends[1].y}` : shapePath(mask.shape as "circle" | "rect", s);
  return (
    <svg width={box.width} height={box.height} viewBox={`0 0 ${box.width} ${box.height}`} style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none" }} aria-hidden>
      <path d={d} fill="none" stroke={border.color} strokeWidth={width * 2} />
    </svg>
  );
};
