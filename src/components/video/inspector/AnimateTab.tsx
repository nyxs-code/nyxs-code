import { useCallback, useMemo, type ReactNode } from "react";
import { Ban, Move } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslations, type Translations } from "@/lib/i18n";
import { MOTION_STRENGTH } from "@/lib/video/motionLook";
import { clearSide, setKeyEasing, setMotion, setMotionBlur, setTextMotion, setTextSide, type MotionSide } from "@/lib/video/motionEdits";
import { atPace, countParts, textAnimationOf, textPace, type TextAnimationId } from "@/lib/video/textMotions";
import { goesByParts } from "@/lib/video/textParts";
import { getAnimatable, keyframedPaths, setAnimatable, type AnimPath } from "@/lib/video/timelineOps";
import { followedSounds, TEXT_ORDERS, TEXT_PART_KINDS, type Animatable, type Clip, type MotionMoveKind, type TextAnimation, type Timeline } from "@/lib/video/timelineSchema";
import { timelineActions, usePlayhead } from "@/lib/video/timelineStore";
import { MovePicture } from "../library/MovePicture";
import { TextMotionPicture } from "../library/TextMotionPicture";
import { patchOfCard } from "../library/moveActions";
import { moveCardOf, moveName, textAnimationName, type MoveCard, type MoveSide } from "../library/moveCards";
import { openLibrary } from "../library/openLibrary";
import { formatClock } from "../timecode";
import { AnimRow, type AnimRowProps } from "./AnimRow";
import type { ClipEditor } from "./ClipInspector";
import { keyLabels } from "./animatable";
import { CurveButton } from "./CurveMenu";
import { Pair, Row, SecondsField, Section, SectionAction, Segmented, Select, SliderField, Toggle, ToggleRow } from "./fields";
import { segmentAt } from "./keyCurve";
import { PickCards, type PickCard } from "./PickCards";

type T = Translations["videoPanel"];

/** The choices one click away; the library has the rest. */
const QUICK: Record<MoveSide, MoveCard[]> = { in: ["fade", "slide", "grow"], loop: ["float", "pulse", "shake"], out: ["fade", "slide", "shrink"] };
const QUICK_TEXT: TextAnimationId[] = ["ripple", "mist", "tide"];
const PICK_BOX = "h-[39px]";

type Edit = (key: string, change: (tl: Timeline, compId: string) => Timeline) => void;

/** The inspector's Animate tab: how the clip comes in, moves and leaves, its keyframes, and what the clip's type
 *  adds (`still`, `transition`). */
export function AnimateTab({ ed, t, still, transition }: { ed: ClipEditor; t: T; still?: ReactNode; transition: ReactNode }) {
  const { clip } = ed;
  // Drags and the commit that ends them share a key, so a scrub is one undo step.
  const edit = useCallback<Edit>((key, change) => void timelineActions.apply(change, { coalesce: `inspector:${clip.id}:${key}` }), [clip.id]);
  return (
    <>
      <SideSection ed={ed} edit={edit} side="in" t={t} />
      <LoopSection ed={ed} edit={edit} t={t} />
      <SideSection ed={ed} edit={edit} side="out" t={t} />
      <KeyframesSection ed={ed} edit={edit} t={t} />
      {still}
      {transition}
      <BlurSection ed={ed} edit={edit} t={t} />
    </>
  );
}

/** The quick cards, with the one the clip wears among them: it takes the last place when it isn't one. */
const withCurrent = <V extends string>(quick: V[], current: V | null): V[] => (!current || quick.includes(current) ? quick : [...quick.slice(0, -1), current]);

const none = (t: T): PickCard<"none"> => ({
  id: "none",
  name: t.maskNone,
  picture: () => (
    <span className="absolute inset-0 flex items-center justify-center bg-[#1a1a1a] text-white/60">
      <Ban aria-hidden className="h-4 w-4" />
    </span>
  ),
});

const useMoveCards = (side: MoveSide) => {
  const t = useTranslations().videoLibrary;
  return (cards: MoveCard[]): PickCard<`move:${MoveCard}`>[] =>
    cards.map((card) => ({ id: `move:${card}`, name: moveName(side, card, t), picture: (playing) => <MovePicture side={side} card={card} playing={playing} size="pick" /> }));
};

/** How a clip comes in, or leaves. A text has its own ways, by letters or words, and the ones every clip has. */
function SideSection({ ed, edit, side, t }: { ed: ClipEditor; edit: Edit; side: MotionSide; t: T }) {
  const { clip, comp } = ed;
  const all = useTranslations();
  const moves = useMoveCards(side);
  const textId = clip.type === "text" ? textAnimationOf(clip, side) : null;
  const move = moveCardOf(clip, side);
  const title = side === "in" ? t.animationIn : t.animationOut;
  // A text is offered its own ways to come in; to leave, the plain ones, unless it has another.
  const textCards = (ids: TextAnimationId[]): PickCard<`text:${TextAnimationId}`>[] =>
    ids.map((id) => ({ id: `text:${id}`, name: textAnimationName(id, all), picture: (playing) => <TextMotionPicture id={id} playing={playing} short className="absolute inset-0 aspect-auto" /> }));
  const ownWays = clip.type === "text" && side === "in";
  const cards: PickCard<string>[] = ownWays
    ? move && !textId
      ? [...textCards(QUICK_TEXT.slice(0, 2)), ...moves([move])]
      : textCards(withCurrent(QUICK_TEXT, textId))
    : textId
      ? [...moves(QUICK[side].slice(0, 2)), ...textCards([textId])]
      : moves(withCurrent(QUICK[side], move));
  const value = textId ? `text:${textId}` : move ? `move:${move}` : "none";
  const pick = (id: string) => {
    const [of, name] = id.split(":");
    edit(`${side}.kind`, (tl, compId) => {
      if (of === "none") return clearSide(tl, compId, [clip.id], side);
      if (of === "text") return setTextMotion(tl, compId, [clip.id], name as TextAnimationId, side);
      return setMotion(tl, compId, [clip.id], patchOfCard(side, name as MoveCard));
    });
  };
  const seeAll = () => (ownWays ? openLibrary("text", { text: "motions" }) : openLibrary("motion", { motion: "moves", side }));
  return (
    <Section title={title} summary={cards.find((c) => c.id === value)?.name ?? t.maskNone} actions={<SectionAction label={t.moveAll} onClick={seeAll} />}>
      <PickCards label={title} value={value} cards={[none(t), ...cards]} onPick={pick} box={PICK_BOX} />
      {textId && clip.type === "text" ? (
        <TextSettings a={clip.animation![side]!} text={clip.text} fps={comp.fps} t={t} onChange={(key, patch) => edit(`${side}.${key}`, (tl, compId) => setTextSide(tl, compId, [clip.id], side, patch))} />
      ) : move ? (
        <MoveSettings clip={clip} side={side} fps={comp.fps} edit={edit} t={t} />
      ) : null}
    </Section>
  );
}

const WAYS = ["left", "right", "top", "bottom"] as const;
type Way = (typeof WAYS)[number];
/** Where a slide comes from, and where it goes: the kinds are named by where they go. */
const FROM: Record<Way, MotionMoveKind> = { left: "slide-right", right: "slide-left", top: "slide-down", bottom: "slide-up" };
const TO: Record<Way, MotionMoveKind> = { left: "slide-left", right: "slide-right", top: "slide-up", bottom: "slide-down" };

function MoveSettings({ clip, side, fps, edit, t }: { clip: Clip; side: MotionSide; fps: number; edit: Edit; t: T }) {
  const move = clip.motion![side]!;
  const set = (key: string, patch: Partial<typeof move>) => edit(`${side}.${key}`, (tl, compId) => setMotion(tl, compId, [clip.id], { [side]: patch }));
  const kinds = side === "in" ? FROM : TO;
  const labels: Record<Way, string> =
    side === "in"
      ? { left: t.directions.fromLeft, right: t.directions.fromRight, top: t.directions.fromTop, bottom: t.directions.fromBottom }
      : { left: t.directionsTo.toLeft, right: t.directionsTo.toRight, top: t.directionsTo.toTop, bottom: t.directionsTo.toBottom };
  const way = WAYS.find((w) => kinds[w] === move.kind);
  const length = <SecondsField label={t.length} value={move.durationInFrames} fps={fps} min={1} onChange={(durationInFrames) => set("length", { durationInFrames })} />;
  return (
    <>
      {way && (
        <Row label={t.direction}>
          <Select aria-label={t.direction} value={way} options={WAYS.map((w) => ({ value: w, label: labels[w] }))} onChange={(w) => set("way", { kind: kinds[w], durationInFrames: move.durationInFrames, easing: move.easing })} />
        </Row>
      )}
      {/* Fading has no more or less: it's there or it isn't. */}
      {move.kind === "fade" ? (
        length
      ) : (
        <Pair second="wide">
          <Strength value={move.strength} onChange={(strength) => set("strength", { strength })} t={t} />
          {length}
        </Pair>
      )}
    </>
  );
}

const Strength = ({ value, onChange, t }: { value: number | undefined; onChange: (v: number) => void; t: T }) => (
  <SliderField label={t.strength} value={(value ?? MOTION_STRENGTH) * 100} range={[0, 100]} min={0} max={100} suffix="%" onChange={(v) => onChange(v / 100)} />
);

/** A text's animation: which parts it goes by, in what order and how far apart. */
function TextSettings({ a, text, fps, onChange, t }: { a: TextAnimation; text: string; fps: number; onChange: (key: string, patch: Partial<TextAnimation>) => void; t: T }) {
  const pace = textPace(a, text, fps);
  const setPace = (key: string, next: Partial<typeof pace>) => {
    const { durationInFrames, stagger } = atPace(a, text, fps, next);
    onChange(key, { durationInFrames, stagger });
  };
  const length = <SecondsField label={t.length} value={pace.part * fps} fps={fps} min={1} onChange={(frames) => setPace("length", { part: frames / fps })} />;
  return (
    <>
      {TEXT_PART_KINDS.includes(a.kind) && (
        <Segmented
          value={a.unit}
          options={[{ value: "letter", label: t.byLetter }, { value: "word", label: t.byWord }, { value: "line", label: t.byLine }]}
          // At the same pace: with fewer parts it's shorter, not slower.
          onChange={(unit) => {
            const { durationInFrames, stagger } = atPace({ ...a, unit }, text, fps, a.unit ? pace : { part: pace.part, wait: unit === "letter" ? 0.03 : 0.1 });
            onChange("unit", { unit, durationInFrames, stagger });
          }}
        />
      )}
      {a.unit && (
        <Row label={t.textOrder}>
          <Select aria-label={t.textOrder} value={a.order ?? "start"} options={TEXT_ORDERS.map((o) => ({ value: o, label: t.textOrders[o] }))} onChange={(order) => onChange("order", { order })} />
        </Row>
      )}
      {a.unit && countParts(text, a.unit) > 1 && (
        <SliderField label={t.textSpread} value={pace.wait} range={[0, 0.2]} min={0} max={2} step={0.01} precision={2} suffix="s" onChange={(wait) => setPace("spread", { wait })} />
      )}
      {/* A plain fade by parts comes from nowhere: there is nothing to make stronger. */}
      {goesByParts(a) && (a.kind !== "fade" || a.from) ? (
        <Pair second="wide">
          <Strength value={a.strength} onChange={(strength) => onChange("strength", { strength })} t={t} />
          {length}
        </Pair>
      ) : (
        length
      )}
    </>
  );
}

/** A movement that repeats, by the clock or as strong as the music sounds. */
function LoopSection({ ed, edit, t }: { ed: ClipEditor; edit: Edit; t: T }) {
  const { clip, comp } = ed;
  const moves = useMoveCards("loop");
  const loop = clip.motion?.loop;
  const card = moveCardOf(clip, "loop");
  const cards = moves(withCurrent(QUICK.loop, card));
  const value = card ? `move:${card}` : "none";
  const set = (key: string, patch: Partial<NonNullable<typeof loop>> | null) => edit(`loop.${key}`, (tl, compId) => setMotion(tl, compId, [clip.id], { loop: patch }));
  const music = loop?.sync === "music";
  const quiet = useMemo(() => music && followedSounds(comp, loop?.sound).length === 0, [music, comp, loop?.sound]);
  return (
    <Section
      title={t.motionLoop}
      summary={cards.find((c) => c.id === value)?.name ?? t.maskNone}
      actions={<SectionAction label={t.moveAll} onClick={() => openLibrary("motion", { motion: "moves", side: "loop" })} />}
    >
      <PickCards
        label={t.motionLoop}
        value={value}
        cards={[none(t), ...cards] as PickCard<string>[]}
        onPick={(id) => set("kind", id === "none" ? null : (patchOfCard("loop", id.slice("move:".length) as MoveCard).loop ?? null))}
        box={PICK_BOX}
      />
      {loop && (
        <>
          {music ? (
            <Strength value={loop.strength} onChange={(strength) => set("strength", { strength })} t={t} />
          ) : (
            <Pair>
              <Strength value={loop.strength} onChange={(strength) => set("strength", { strength })} t={t} />
              <SliderField label={t.speed} value={loop.speed ?? 1} range={[0.25, 3]} min={0.1} max={5} step={0.05} precision={2} suffix="×" onChange={(speed) => set("speed", { speed })} />
            </Pair>
          )}
          <ToggleRow label={t.followMusic} on={music} onChange={(on) => set("sync", { sync: on ? "music" : undefined })} />
          {quiet && <p className="text-[11.5px] leading-snug text-text-400">{t.followMusicQuiet}</p>}
        </>
      )}
    </Section>
  );
}

type RowLook = Pick<AnimRowProps, "label" | "fallback" | "factor" | "offset" | "range" | "min" | "max" | "step" | "precision" | "suffix" | "signed">;

/** An animated value as its own row elsewhere in the inspector shows it. */
function rowOf(path: AnimPath, ed: ClipEditor, t: T): RowLook {
  const { clip, comp } = ed;
  const [part, name, field] = path.split(".");
  const percent = { factor: 100, suffix: "%" };
  switch (path) {
    case "transform.scale":
      return { label: t.frameSize, fallback: 1, range: [0, 200], min: 0, ...percent };
    case "transform.rotation":
      return { label: t.rotation, fallback: 0, range: [-180, 180], suffix: "°" };
    case "transform.x":
      return { label: t.posX, fallback: comp.width / 2 };
    case "transform.y":
      return { label: t.posY, fallback: comp.height / 2 };
    case "opacity":
      return { label: t.opacity, fallback: 1, range: [0, 100], min: 0, max: 100, ...percent };
    case "volume":
      return { label: t.volume, fallback: 1, range: [0, 200], min: 0, max: 200, ...percent };
  }
  if (part === "effects") {
    const effect = clip.effects?.[Number(name)];
    const label = effect?.kind === "cover" ? `${t.cover} · ${field}` : effect ? (t.effectKinds as Record<string, string>)[effect.kind.replace(/-(.)/g, (_, c: string) => c.toUpperCase())] ?? effect.kind : path;
    return { label, fallback: 0, step: 0.05, precision: 2 };
  }
  const parts: Record<string, string> = { crop: t.crop, mask: t.mask, focus: t.framing, cutout: t.amount };
  return { label: `${parts[part] ?? part} · ${name}`, fallback: 0, ...percent };
}

/** The values with keyframes, together: what they are at the playhead and how they go to the next one. */
function KeyframesSection({ ed, edit, t }: { ed: ClipEditor; edit: Edit; t: T }) {
  const { clip, comp } = ed;
  const paths = keyframedPaths(clip);
  const camera = clip.type !== "scene" && clip.type !== "captions";
  return (
    <Section title={t.keyframes} summary={paths.length ? String(paths.length) : t.none} defaultOpen={paths.length > 0} actions={paths.length ? <SegmentTime ed={ed} /> : undefined}>
      {paths.map((path) => (
        <AnimRow
          key={path}
          {...rowOf(path, ed, t)}
          value={getAnimatable(clip, path)}
          from={clip.from}
          durationInFrames={clip.durationInFrames}
          labels={keyLabels(t)}
          onChange={(v: Animatable<number>) => ed.edit(setAnimatable(clip, path, v, comp), path)}
        />
      ))}
      {paths.length ? <CurveRow ed={ed} edit={edit} t={t} /> : <p className="text-[11.5px] leading-snug text-text-400">{t.keyframesHint}</p>}
      {camera && (
        <Button variant="secondary" className="mt-1 w-full" onClick={() => openLibrary("motion", { motion: "camera" })}>
          <Move className="h-3.5 w-3.5" />
          {t.moreMotion}
        </Button>
      )}
    </Section>
  );
}

/** Subscribed to the playhead on its own, as the rows are: playback repaints it and not the section. */
function useSegment({ clip }: ClipEditor) {
  const frame = usePlayhead() - clip.from;
  return segmentAt(clip, frame);
}

function SegmentTime({ ed }: { ed: ClipEditor }) {
  const segment = useSegment(ed);
  return segment && <span className="shrink-0 text-[11.5px] tabular-nums text-text-400">{formatClock(ed.clip.from + segment.from, ed.comp.fps)}</span>;
}

function CurveRow({ ed, edit, t }: { ed: ClipEditor; edit: Edit; t: T }) {
  const segment = useSegment(ed);
  const { clip, comp } = ed;
  // With one keyframe there is nowhere to go yet.
  if (!segment) return null;
  const { from, to, easing } = segment;
  return (
    <Row label={t.curve}>
      <CurveButton
        easing={easing}
        from={formatClock(clip.from + from, comp.fps)}
        to={formatClock(clip.from + to, comp.fps)}
        onChange={(next) => edit(`curve.${from}`, (tl, compId) => setKeyEasing(tl, compId, clip.id, from, next))}
        t={t}
      />
    </Row>
  );
}

/** The clip's own blur, over the whole video's. */
function BlurSection({ ed, edit, t }: { ed: ClipEditor; edit: Edit; t: T }) {
  const { clip, comp } = ed;
  const amount = clip.motionBlur ?? comp.motionBlur ?? 0;
  const set = (key: string, value: number | null) => edit(`blur.${key}`, (tl, compId) => setMotionBlur(tl, compId, [clip.id], value));
  // Off here means off also when the video has it; on again, as the video says.
  const toggle = (on: boolean) => set("on", on ? (comp.motionBlur ? null : MOTION_STRENGTH) : comp.motionBlur ? 0 : null);
  return (
    <Section title={t.motionBlur} open={amount > 0} onOpenChange={toggle} actions={<Toggle on={amount > 0} label={t.motionBlur} onChange={toggle} />}>
      <SliderField label={t.amount} value={amount * 100} range={[0, 100]} min={1} max={100} suffix="%" onChange={(v) => set("amount", v / 100)} />
    </Section>
  );
}
