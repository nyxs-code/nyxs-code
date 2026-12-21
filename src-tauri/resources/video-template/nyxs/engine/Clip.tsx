import React, { useMemo } from "react";
import { Sequence, useCurrentFrame } from "remotion";
import { clipEnd, peopleUnder, resolveAnimatable } from "./schema";
import type { Asset, Clip, Composition, ShapeClip, Track, Transform, Transition } from "./schema";
import { cssFilter, findEffect, TintDefs, Vignette } from "./effects";
import { PictureFrame } from "./pictureFrame";
import { CutoutContent, hasPeople, PeopleContent, type Cutout } from "./cutout";
import { AudioContent, ImageContent, VideoContent } from "./media";
import { TextContent } from "./text";
import { CaptionsContent } from "./captions";
import { SceneContent } from "./sceneClip";
import { isActiveTransition, TransitionWrap } from "./transitions";
import { handFrame, sizeOf } from "./shaderTransition/pair";
import { ShaderTransition, usePreloadProgram } from "./shaderTransition/ShaderTransition";
import type { DrawnElsewhere } from "./media";
import { poseAt, prepareMotion, smearOf, stillPose, type MusicTable, type Pose, type Smear } from "./motionLook";
import { SmearFilter, smearId } from "./motionBlur";
import { mostFolds } from "./motionStage";

/** Attribute the player uses to find clip boxes for hit testing and the selection box. */
export const CLIP_ID_ATTR = "data-nyxs-clip-id";
export const TRACK_ID_ATTR = "data-nyxs-track-id";

/** Where a clip sits when it has no transform. Captions default to the lower part of the frame. */
export function effectiveTransform(clip: Clip, composition: Pick<Composition, "width" | "height">): Transform | undefined {
  if (clip.transform) return clip.transform;
  if (clip.type === "captions") {
    return { x: composition.width / 2, y: Math.round(composition.height * 0.82), scale: 1, rotation: 0, anchor: "center" };
  }
  return undefined;
}

/** Size of the clip box in composition px; null = sized by its content (text). */
export function clipBoxSize(clip: Clip, composition: Pick<Composition, "width" | "height">): { width: number; height?: number } | null {
  switch (clip.type) {
    case "video":
    case "image":
    case "scene":
      return { width: composition.width, height: composition.height };
    case "shape":
      return { width: clip.width, height: clip.shape === "line" ? Math.max(clip.height, clip.strokeWidth ?? 4) : clip.height };
    case "captions":
      return { width: clip.style.maxWidth ?? Math.round(composition.width * 0.9) };
    default:
      return null;
  }
}

/** About the size of what a clip draws, for its blur: a text's own isn't known without measuring it. */
function drawnSize(clip: Clip, size: ReturnType<typeof clipBoxSize>): { width: number; height: number } {
  if (size?.height !== undefined) return { width: size.width, height: Math.max(1, size.height) };
  const style = clip.type === "text" || clip.type === "captions" ? clip.style : null;
  const font = style?.fontSize ?? 60;
  const lines = clip.type === "text" ? clip.text.split("\n") : [""];
  const width = size?.width ?? Math.min(style?.maxWidth ?? Infinity, Math.max(...lines.map((l) => l.length)) * font * 0.55 + font);
  return { width: Math.max(1, width), height: font * (style?.lineHeight ?? 1.2) * Math.max(1, lines.length) };
}

const ShapeContent: React.FC<{ clip: ShapeClip }> = ({ clip }) => {
  const stroke = clip.stroke && (clip.strokeWidth ?? 0) > 0 ? `${clip.strokeWidth}px solid ${clip.stroke}` : undefined;
  if (clip.shape === "line") {
    return <div style={{ width: "100%", height: "100%", background: clip.stroke ?? clip.fill, borderRadius: clip.radius }} />;
  }
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        background: clip.fill,
        border: stroke,
        boxSizing: "border-box",
        borderRadius: clip.shape === "circle" ? "50%" : clip.radius,
      }}
    />
  );
};

/** The place of a clip with a movement of its own, which turns and grows from the clip's middle also when the
 *  clip is placed by its corner. */
function movedCss(t: Pose, center: boolean): string {
  const at = `translate(${t.x}px, ${t.y}px)`;
  const size = `scale(${t.scaleX}, ${t.scaleY})`;
  if (center) return `${at} translate(-50%, -50%) rotate(${t.rotation}deg) scale(${t.scale}) ${size}`;
  return `${at} rotate(${t.turn}deg) scale(${t.scale}) translate(50%, 50%) rotate(${t.rotation - t.turn}deg) ${size} translate(-50%, -50%)`;
}

type ClipFrameProps = {
  clip: Clip;
  track: Track;
  composition: Composition;
  assets: Map<string, Asset>;
  /** Transition of the NEXT clip when it starts exactly where this one ends. */
  exitTransition?: Transition;
  /** The next clip's id when that transition is drawn by a shader: this clip hands it its frames. */
  exitPairId?: string;
  /** Its people apart from what is behind them, once the app has them. */
  cutout?: Cutout;
  /** Only its people, over a text: in these frames of its own. */
  peopleOnly?: { from: number; to: number };
  /** How loud the sound it goes with is, for a clip that moves with the music. */
  music: MusicTable | null;
};

/** A clip a shader transition can read: its own picture, as a file. */
export function drawsByShader(clip: Clip | undefined, cutout?: Cutout): boolean {
  return !!clip && (clip.type === "video" || clip.type === "image") && !(cutout && hasPeople(clip));
}

/** What a shader transition shows of a clip whose picture can't be read: a crossfade, by CSS. */
function cssOf(t: Transition | undefined): Transition | undefined {
  return t?.kind === "shader" ? { ...t, kind: "fade" } : t;
}

const ClipFrame: React.FC<ClipFrameProps> = ({ clip, track, composition, assets, exitTransition: exitAsked, exitPairId, cutout, peopleOnly, music }) => {
  const frame = useCurrentFrame();
  const { width, height, fps } = composition;
  // A shader transition needs the pictures of both clips; whatever can't hand one over crossfades.
  const shaderIn = !peopleOnly && clip.transitionIn?.kind === "shader" && !!clip.transitionIn.program && isActiveTransition(clip.transitionIn) && drawsByShader(clip, cutout) ? clip.transitionIn : undefined;
  const shaderOut = !peopleOnly && exitAsked?.kind === "shader" && exitPairId && drawsByShader(clip, cutout) ? exitAsked : undefined;
  const enterTransition = shaderIn ? undefined : cssOf(clip.transitionIn);
  const exitTransition = shaderOut ? undefined : cssOf(exitAsked);
  usePreloadProgram(shaderIn?.program);
  const fit = clip.type === "video" ? (clip.fit ?? "contain") : clip.type === "image" ? (clip.fit ?? "cover") : "cover";
  const share = useMemo<DrawnElsewhere | undefined>(() => {
    if (!shaderIn && !shaderOut) return undefined;
    return {
      keepShown: true,
      onFrame: (source) => {
        const picture = { source, ...sizeOf(source), fit };
        if (shaderIn) handFrame(clip.id, "to", picture);
        if (shaderOut && exitPairId) handFrame(exitPairId, "from", picture);
      },
    };
  }, [shaderIn, shaderOut, exitPairId, clip.id, fit]);
  const motion = useMemo(() => prepareMotion(clip, { width, height, fps }), [clip, width, height, fps]);
  // Written again at each frame, instead of new ones.
  const [now, before, after, smear] = useMemo(() => [stillPose(), stillPose(), stillPose(), { dx: 0, dy: 0, sigma: 0 } as Smear] as const, []);
  const shutter = clip.type === "audio" ? 0 : (clip.motionBlur ?? composition.motionBlur ?? 0);
  // What its blur is measured by, once for each clip and not for each frame.
  const box = useMemo(() => (shutter > 0 ? drawnSize(clip, clipBoxSize(clip, { width, height })) : null), [clip, shutter, width, height]);
  const trackVolume = track.volume ?? 1;
  const muted = !!track.muted;

  if (clip.type === "audio") {
    const asset = assets.get(clip.assetId);
    return asset ? <AudioContent clip={clip} asset={asset} trackVolume={trackVolume} muted={muted} /> : null;
  }

  const placed = effectiveTransform(clip, composition);
  const t = poseAt(placed, composition, motion, music, frame, now);
  const opacity = (clip.opacity === undefined ? 1 : resolveAnimatable(clip.opacity, frame)) * t.opacity;
  const size = clipBoxSize(clip, composition);
  const vignette = findEffect(clip.effects, "vignette");
  const center = placed?.anchor !== "top-left";
  // Its trail, only while it moves.
  const folds =
    box &&
    smearOf(
      poseAt(placed, composition, motion, music, frame - 0.5, before),
      t,
      poseAt(placed, composition, motion, music, frame + 0.5, after),
      shutter,
      box,
      Math.min(width, height),
      smear,
    )
      ? mostFolds(frame + clip.from)
      : 0;
  const trail = folds ? smearId(smear, folds) : null;

  if (peopleOnly && (frame < peopleOnly.from || frame >= peopleOnly.to)) return null;
  let content: React.ReactNode = null;
  const people = cutout && hasPeople(clip) ? assets.get(clip.assetId) : undefined;
  if (people && cutout && hasPeople(clip)) {
    content = peopleOnly ? (
      <PeopleContent clip={clip} asset={people} cutout={cutout} frame={frame} box={composition} />
    ) : (
      <CutoutContent clip={clip} asset={people} cutout={cutout} frame={frame} trackVolume={trackVolume} muted={muted} />
    );
  } else switch (clip.type) {
    case "video": {
      const asset = assets.get(clip.assetId);
      content = asset ? <VideoContent clip={clip} asset={asset} trackVolume={trackVolume} muted={muted} picture={share} /> : null;
      break;
    }
    case "image": {
      const asset = assets.get(clip.assetId);
      content = asset ? <ImageContent clip={clip} asset={asset} frame={frame} picture={share} /> : null;
      break;
    }
    case "text":
      content = <TextContent clip={clip} frame={frame} />;
      break;
    case "captions":
      content = <CaptionsContent clip={clip} frame={frame} fps={fps} />;
      break;
    case "shape":
      content = <ShapeContent clip={clip} />;
      break;
    case "scene":
      content = <SceneContent clip={clip} visibleFrames={clip.durationInFrames + (exitTransition?.durationInFrames ?? 0)} />;
      break;
  }

  const picture = clip.type === "video" || clip.type === "image" || clip.type === "scene";
  // A masked picture keeps its sharp edge whatever its own effects do; a shadow is the whole shape's.
  // Over a text, a shadow would fall on the words twice.
  const looks = cssFilter(peopleOnly && !(clip.crop || clip.mask) ? clip.effects?.filter((e) => e.kind !== "drop-shadow") : peopleOnly ? undefined : picture && (clip.crop || clip.mask) ? clip.effects?.filter((e) => e.kind === "drop-shadow") : clip.effects, frame);
  let filter = looks;
  if (t.blur > 0.05) filter = `${filter ? `${filter} ` : ""}blur(${t.blur}px)`;
  if (trail) filter = `${filter ? `${filter} ` : ""}url(#${trail})`;
  let node: React.ReactNode = (
    <div
      {...{ [CLIP_ID_ATTR]: clip.id, [TRACK_ID_ATTR]: track.id }}
      style={{
        position: "absolute",
        // A clip that moves by itself stays where it was laid and is only drawn elsewhere: nothing is laid out again.
        left: motion ? 0 : t.x,
        top: motion ? 0 : t.y,
        width: size ? size.width : "max-content",
        height: size?.height,
        transform: motion ? movedCss(t, center) : `${center ? "translate(-50%, -50%) " : ""}rotate(${t.rotation}deg) scale(${t.scale})`,
        transformOrigin: center ? "50% 50%" : "0 0",
        opacity,
        filter,
        overflow: picture ? "hidden" : undefined,
      }}
    >
      {picture ? (
        <PictureFrame
          clip={clip}
          asset={"assetId" in clip ? assets.get(clip.assetId) : undefined}
          composition={composition}
          frame={frame}
          over={vignette && !peopleOnly ? <Vignette amount={vignette.amount} /> : null}
        >
          {content}
        </PictureFrame>
      ) : (
        <>
          {content}
          {vignette ? <Vignette amount={vignette.amount} /> : null}
        </>
      )}
      <TintDefs effects={clip.effects} frame={frame} />
      {trail && box ? <SmearFilter smear={smear} most={folds} id={trail} box={box} /> : null}
    </div>
  );

  if (isActiveTransition(enterTransition)) {
    node = (
      <TransitionWrap transition={enterTransition} direction="entering" frame={frame} width={width} height={height}>
        {node}
      </TransitionWrap>
    );
  }
  if (exitTransition) {
    node = (
      <TransitionWrap transition={exitTransition} direction="exiting" frame={frame - clip.durationInFrames} width={width} height={height}>
        {node}
      </TransitionWrap>
    );
  }
  // While a shader transition plays, its canvas shows both clips: they stay mounted, out of sight, handing
  // it their frames. The clip coming in draws it.
  // Wrapped for its whole life, not only then, or the video would mount again and flash.
  const entering = shaderIn && frame < shaderIn.durationInFrames;
  const leaving = shaderOut && frame >= clip.durationInFrames;
  if (shaderIn || shaderOut) node = <div style={{ position: "absolute", inset: 0, opacity: entering || leaving ? 0 : 1 }}>{node}</div>;
  return (
    <>
      {node}
      {entering && shaderIn.program ? (
        <ShaderTransition pairId={clip.id} programId={shaderIn.program} frame={frame} durationInFrames={shaderIn.durationInFrames} fps={fps} width={width} height={height} />
      ) : null}
    </>
  );
};

/** One track: a layer with a Sequence per clip, in track order. */
export const TrackLayer: React.FC<{
  track: Track;
  composition: Composition;
  assets: Map<string, Asset>;
  keepMounted?: { in: number; out: number } | null;
  cutouts: ReadonlyMap<string, Cutout>;
  /** The table of the sound a clip moves with, null when it doesn't. */
  musicOf: (clip: Clip) => MusicTable | null;
}> = ({ track, composition, assets, keepMounted, cutouts, musicOf }) => {
  return (
    <>
      {track.clips.map((clip, i) => {
        const next = track.clips[i + 1];
        const exitTransition =
          next && clip.type !== "audio" && isActiveTransition(next.transitionIn) && next.from === clipEnd(clip)
            ? next.transitionIn
            : undefined;
        const durationInFrames = clip.durationInFrames + (exitTransition ? exitTransition.durationInFrames : 0);
        const exitPairId = next && exitTransition?.kind === "shader" && drawsByShader(next, cutouts.get(next.id)) ? next.id : undefined;
        const media = clip.type === "video" || clip.type === "audio" || clip.type === "scene";
        // A 3D scene needs longer than a file to be ready to draw (models, sky, programs): two seconds ahead.
        let premount = media ? composition.fps * (clip.type === "scene" ? 2 : 1) : 0;
        let postmount = 0;
        // Inside a playing loop, a media clip that ended or hasn't started yet is still needed on
        // the next pass: keep it mounted from In to Out instead of loading it again each time.
        if (media && keepMounted && clip.from < keepMounted.out && clip.from + durationInFrames > keepMounted.in) {
          premount = Math.max(premount, clip.from - keepMounted.in);
          postmount = Math.max(0, keepMounted.out - (clip.from + durationInFrames));
        }
        // A text behind the people: the words, and the people of what is under them again on top.
        const over = clip.type === "text" && clip.behindPeople ? peopleUnder(composition, clip).filter((n) => cutouts.has(n.clip.id)) : [];
        const own = (
          <Sequence
            key={clip.id}
            from={clip.from}
            durationInFrames={durationInFrames}
            name={clip.name ?? `${clip.type} ${clip.id}`}
            premountFor={premount}
            postmountFor={postmount}
          >
            <ClipFrame clip={clip} track={track} composition={composition} assets={assets} exitTransition={exitTransition} exitPairId={exitPairId} cutout={cutouts.get(clip.id)} music={musicOf(clip)} />
          </Sequence>
        );
        if (!over.length) return own;
        return (
          <React.Fragment key={clip.id}>
            {own}
            {over.map((need) => {
              const under = composition.tracks.find((t) => t.clips.includes(need.clip)) as Track;
              const after = under.clips[under.clips.indexOf(need.clip) + 1];
              const exit = after && isActiveTransition(after.transitionIn) && after.from === clipEnd(need.clip) ? after.transitionIn : undefined;
              return (
                <Sequence key={need.clip.id} from={need.clip.from} durationInFrames={need.clip.durationInFrames + (exit?.durationInFrames ?? 0)} name={`people ${need.clip.id}`}>
                  <ClipFrame clip={need.clip} track={under} composition={composition} assets={assets} exitTransition={exit} cutout={cutouts.get(need.clip.id)} peopleOnly={need} music={musicOf(need.clip)} />
                </Sequence>
              );
            })}
          </React.Fragment>
        );
      })}
    </>
  );
};
