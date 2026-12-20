import { useState, type ReactNode } from "react";
import { Ban, Circle, Loader2, Maximize2, Plus, Square, SquareSplitHorizontal, Trash2 } from "lucide-react";
import type { Translations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { coversOf, DEFAULT_BORDER, editFrame, fillFrame, layoutOf, maskOf, setCrop, type FrameLayout } from "@/lib/video/frameEdits";
import { CROP_SIDES, type CoverEffect, type CropSide } from "@/lib/video/frameFields";
import { hasPeople } from "@/lib/video/cutoutEdits";
import { setFrameEdit, useFrameEdit, type FrameEdit } from "@/lib/video/frameTarget";
import { getPlayhead, timelineActions } from "@/lib/video/timelineStore";
import type { Animatable, Asset, Clip, ClipMask, Timeline } from "@/lib/video/timelineSchema";
import { AnimRow } from "./AnimRow";
import { keyLabels } from "./animatable";
import { ColorInput, Pair, Row, Section, SectionAction, Segmented, SliderField, Toggle } from "./fields";
import { CutoutSection } from "./CutoutSection";
import { placeClips, useFindingFace } from "./frameActions";
import type { FramePart } from "./framePart";
import type { ClipEditor } from "./ClipInspector";

type T = Translations["videoPanel"];

const TILE = "group min-w-0 text-[11px] outline-none";
const tileBox = (on: boolean, height: string) =>
  cn("mb-1.5 flex items-center justify-center rounded-[6px] bg-[var(--studio-well,var(--bg-200))] group-focus-visible:ring-2 group-focus-visible:ring-accent", height, on && "outline-2 outline-offset-1 outline-accent");

/** The six places, each a little frame with its part filled. */
const PLACES: { id: FrameLayout; label: keyof T & string; part: string }[] = [
  { id: "full", label: "placeFull", part: "inset-0" },
  { id: "circle", label: "maskCircle", part: "bottom-[3px] right-[3px] h-[9px] w-[9px] rounded-full" },
  { id: "left", label: "cropLeft", part: "inset-y-0 left-0 w-1/2" },
  { id: "right", label: "cropRight", part: "inset-y-0 right-0 w-1/2" },
  { id: "top", label: "cropTop", part: "inset-x-0 top-0 h-1/2" },
  { id: "bottom", label: "cropBottom", part: "inset-x-0 bottom-0 h-1/2" },
];

/** Places one clip, or two at once, with a click. */
export function PlaceTiles({ clipIds, current, workspace, slug, t }: { clipIds: string[]; current: FrameLayout | null; workspace: string; slug: string; t: T }) {
  const finding = useFindingFace();
  return (
    <>
      <div className="grid grid-cols-3 gap-1.5">
        {PLACES.map(({ id, label, part }) => {
          const on = current === id;
          return (
            <button key={id} type="button" aria-pressed={on} onClick={() => void placeClips(workspace, slug, clipIds, id)} className={cn(TILE, on ? "text-text-100" : "text-text-300 hover:text-text-100")}>
              <span className={tileBox(on, "h-[34px]")}>
                <span aria-hidden className="relative block h-[21px] w-9 overflow-hidden rounded-[3px] bg-[var(--studio-fill,var(--bg-300))]">
                  <span className={cn("absolute", part, on ? "bg-accent" : "bg-text-300")} />
                </span>
              </span>
              <span className="block truncate">{t[label] as string}</span>
            </button>
          );
        })}
      </div>
      {finding && (
        <p role="status" className="flex items-center gap-1.5 pt-0.5 text-[11.5px] text-text-300">
          <Loader2 className="h-3 w-3 animate-spin" />
          {t.placeFinding}
        </p>
      )}
    </>
  );
}

const SHAPES: { id: ClipMask["shape"] | "none"; label: "maskNone" | "maskCircle" | "maskRect" | "maskLine"; icon: typeof Ban }[] = [
  { id: "none", label: "maskNone", icon: Ban },
  { id: "circle", label: "maskCircle", icon: Circle },
  { id: "rect", label: "maskRect", icon: Square },
  { id: "line", label: "maskLine", icon: SquareSplitHorizontal },
];

export function FrameSections({ ed, asset, timeline, workspace, slug, part, setPart, t }: { ed: ClipEditor; asset: Asset | undefined; timeline: Timeline; workspace: string; slug: string; part: FramePart | null; setPart: (part: FramePart, open: boolean) => void; t: T }) {
  const { clip, comp } = ed;
  const group = (id: FramePart) => ({ open: part === id, onOpenChange: (open: boolean) => setPart(id, open) });
  return (
    <>
      <Section title={t.place} {...group("place")}>
        <PlaceTiles clipIds={[clip.id]} current={layoutOf(comp, clip, asset)} workspace={workspace} slug={slug} t={t} />
      </Section>
      <MaskPart ed={ed} group={group("mask")} t={t} />
      <CropPart ed={ed} group={group("crop")} t={t} />
      <CoverPart ed={ed} group={group("cover")} open={() => setPart("cover", true)} t={t} />
      {hasPeople(clip) && <CutoutSection ed={ed} clip={clip} asset={asset} timeline={timeline} workspace={workspace} slug={slug} group={group("cutout")} t={t} />}
    </>
  );
}

interface PartProps {
  ed: ClipEditor;
  group: { open: boolean; onOpenChange: (open: boolean) => void };
  t: T;
}

/** "Adjust on the video", which the bar over the video ends. */
function AdjustAction({ clip, target, t }: { clip: Clip; target: FrameEdit["target"]; t: T }) {
  const edit = useFrameEdit();
  const on = !!edit && JSON.stringify(edit.target) === JSON.stringify(target);
  return <SectionAction label={on ? t.adjustDone : t.adjustOnVideo} onClick={() => setFrameEdit(on ? null : { clipId: clip.id, target })} />;
}

const rowsOf = (ed: ClipEditor, t: T) => ({ from: ed.clip.from, durationInFrames: ed.clip.durationInFrames, labels: keyLabels(t) });

function MaskPart({ ed, group, t }: PartProps) {
  const { clip } = ed;
  const mask = clip.mask;
  const common = rowsOf(ed, t);
  const set = (patch: Partial<ClipMask>, key: string, phase: "drag" | "commit" = "commit") => {
    if (!mask) return;
    const next = { ...mask, ...patch } as Record<string, unknown>;
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    ed.edit({ mask: next as unknown as ClipMask }, `mask.${key}`, phase);
  };
  const choose = (shape: ClipMask["shape"] | "none") => {
    setFrameEdit(null);
    ed.edit({ mask: shape === "none" ? undefined : maskOf(shape, mask) }, "mask.shape");
  };
  const percent = { factor: 100, suffix: "%" };
  return (
    <Section title={t.mask} {...group} actions={mask && group.open ? <AdjustAction clip={clip} target="mask" t={t} /> : undefined}>
      <div role="radiogroup" aria-label={t.mask} className="grid grid-cols-4 gap-1.5">
        {SHAPES.map(({ id, label, icon: Icon }) => {
          const on = (mask?.shape ?? "none") === id;
          return (
            <button key={id} type="button" role="radio" aria-checked={on} onClick={() => choose(id)} className={cn(TILE, on ? "text-text-100" : "text-text-300 hover:text-text-100")}>
              <span className={tileBox(on, "h-10")}>
                <Icon className="h-[18px] w-[18px]" strokeWidth={1.75} />
              </span>
              <span className="block truncate">{t[label]}</span>
            </button>
          );
        })}
      </div>
      {mask && (
        <div className="space-y-1.5 pt-1">
          {mask.shape !== "line" &&
            (mask.shape === "circle" && mask.height === undefined ? (
              <AnimRow label={t.frameSize} value={mask.width} fallback={0.8} range={[0, 100]} min={1} max={400} {...percent} {...common} onChange={(width, p) => set({ width }, "width", p)} />
            ) : (
              <Pair>
                <AnimRow label={t.width} value={mask.width} fallback={0.8} min={1} max={400} {...percent} {...common} onChange={(width, p) => set({ width }, "width", p)} />
                <AnimRow label={t.height} value={mask.height ?? mask.width} fallback={0.8} min={1} max={400} {...percent} {...common} onChange={(height, p) => set({ height }, "height", p)} />
              </Pair>
            ))}
          {(mask.shape !== "circle" || mask.height !== undefined) && (
            <AnimRow label={t.rotation} value={mask.rotation} fallback={0} range={[-180, 180]} suffix="°" {...common} onChange={(v, p) => set({ rotation: v === 0 ? undefined : v }, "rotation", p)} />
          )}
          <AnimRow label={t.maskSoft} value={mask.feather} fallback={0} range={[0, 100]} min={0} max={100} {...percent} {...common} onChange={(v, p) => set({ feather: v === 0 ? undefined : v }, "feather", p)} />
          {mask.shape === "rect" && <SliderField label={t.maskCorners} value={(mask.radius ?? 0) * 100} range={[0, 100]} min={0} max={100} suffix="%" onChange={(v, p) => set({ radius: v === 0 ? undefined : v / 100 }, "radius", p)} />}
          <Pair>
            <AnimRow label={t.posX} value={mask.x} fallback={0.5} {...percent} {...common} onChange={(x, p) => set({ x }, "x", p)} />
            <AnimRow label={t.posY} value={mask.y} fallback={0.5} {...percent} {...common} onChange={(y, p) => set({ y }, "y", p)} />
          </Pair>
          <SwitchRow label={t.maskInvert} on={!!mask.invert} onChange={(on) => set({ invert: on || undefined }, "invert")} />
          <SwitchRow label={t.maskBorder} on={!!mask.border} onChange={(on) => set({ border: on ? { ...DEFAULT_BORDER } : undefined }, "border")} />
          {mask.border && (
            <>
              <SliderField label={t.maskBorderWidth} value={mask.border.width * 100} range={[0, 20]} min={0} max={50} step={0.5} precision={1} suffix="%" onChange={(v, p) => mask.border && set({ border: { ...mask.border, width: v / 100 } }, "border", p)} />
              <Row label={t.color}>
                <ColorInput aria-label={`${t.maskBorder} · ${t.color}`} value={mask.border.color} onChange={(color) => color && mask.border && set({ border: { ...mask.border, color } }, "border")} />
              </Row>
            </>
          )}
        </div>
      )}
    </Section>
  );
}

function SwitchRow({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex h-7 items-center text-[12px] text-text-300">
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <Toggle label={label} on={on} onChange={onChange} />
    </div>
  );
}

const SIDE_LABELS: Record<CropSide, "cropLeft" | "cropTop" | "cropRight" | "cropBottom"> = { left: "cropLeft", top: "cropTop", right: "cropRight", bottom: "cropBottom" };

function CropPart({ ed, group, t }: PartProps) {
  const { clip } = ed;
  const common = rowsOf(ed, t);
  const side = (name: CropSide): ReactNode => (
    <AnimRow
      key={name}
      label={t[SIDE_LABELS[name]]}
      value={clip.crop?.[name]}
      fallback={0}
      factor={100}
      suffix="%"
      min={0}
      max={95}
      {...common}
      onChange={(v) => {
        // Two opposite sides never take the whole picture between them.
        const other = clip.crop?.[name === "left" ? "right" : name === "right" ? "left" : name === "top" ? "bottom" : "top"];
        const value = typeof v === "number" && typeof other === "number" ? Math.min(v, 0.98 - other) : v;
        timelineActions.apply((tl, c) => setCrop(tl, c, clip.id, { ...clip.crop, [name]: value }), { coalesce: `inspector:${clip.id}:crop` });
      }}
    />
  );
  return (
    <Section
      title={t.crop}
      {...group}
      actions={
        group.open ? (
          <>
            {clip.crop && <SectionAction label={t.framingReset} onClick={() => timelineActions.apply((tl, c) => setCrop(tl, c, clip.id, undefined))} />}
            <AdjustAction clip={clip} target="crop" t={t} />
          </>
        ) : undefined
      }
    >
      <Pair>{[side("left"), side("right")]}</Pair>
      <Pair>{[side("top"), side("bottom")]}</Pair>
      {clip.crop && CROP_SIDES.some((s) => clip.crop?.[s]) && (
        <Button variant="secondary" className="mt-1 w-full" onClick={() => timelineActions.apply((tl, c) => fillFrame(tl, c, clip.id, getPlayhead() - clip.from))}>
          <Maximize2 className="h-3.5 w-3.5" />
          {t.cropFill}
        </Button>
      )}
    </Section>
  );
}

function CoverPart({ ed, group, open, t }: PartProps & { open: () => void }) {
  const { clip } = ed;
  const common = rowsOf(ed, t);
  const covers = coversOf(clip);
  const [chosen, setChosen] = useState(0);
  const at = Math.min(chosen, covers.length - 1);
  const now = covers[at];
  const add = () => {
    timelineActions.apply((tl, c) => editFrame(tl, c, { action: "cover", clip_id: clip.id }).timeline);
    setChosen(covers.length);
    open();
    setFrameEdit({ clipId: clip.id, target: { cover: clip.effects?.length ?? 0 } });
  };
  const remove = () => {
    setFrameEdit(null);
    timelineActions.apply((tl, c) => editFrame(tl, c, { action: "uncover", clip_id: clip.id, index: at }).timeline);
  };
  const set = (patch: Partial<CoverEffect>, key: string, phase: "drag" | "commit" = "commit") =>
    ed.edit({ effects: (clip.effects ?? []).map((e, i) => (i === now.index ? ({ ...e, ...patch } as CoverEffect) : e)) }, `cover.${now.index}.${key}`, phase);
  const row = (label: string, name: "x" | "y" | "width" | "height", min?: number) => (
    <AnimRow label={label} value={now.cover[name]} fallback={0.3} factor={100} suffix="%" min={min} {...common} onChange={(v: Animatable<number>, p) => set({ [name]: v }, name, p)} />
  );
  return (
    <Section
      title={t.cover}
      {...group}
      actions={
        <>
          {now && group.open && <AdjustAction clip={clip} target={{ cover: now.index }} t={t} />}
          <button type="button" onClick={add} aria-label={t.coverAdd} data-tooltip={t.coverAdd} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-text-300 hover:bg-bg-200 hover:text-text-100">
            <Plus className="h-3.5 w-3.5" />
          </button>
        </>
      }
    >
      {!now && <p className="text-[12px] leading-snug text-text-400">{t.coverHint}</p>}
      {covers.length > 1 && (
        <Segmented
          value={String(at)}
          options={covers.map((_, i) => ({ value: String(i), label: t.coverArea.replace("{n}", String(i + 1)) }))}
          onChange={(v) => {
            setChosen(Number(v));
            setFrameEdit({ clipId: clip.id, target: { cover: covers[Number(v)].index } });
          }}
        />
      )}
      {now && (
        <>
          <Segmented value={now.cover.mode} options={[{ value: "blur", label: t.coverBlur }, { value: "color", label: t.color }]} onChange={(mode) => set({ mode }, "mode")} />
          <Segmented value={now.cover.shape} options={[{ value: "rect", label: t.maskRect }, { value: "circle", label: t.maskCircle }]} onChange={(shape) => set({ shape }, "shape")} />
          {now.cover.mode === "blur" ? (
            <AnimRow label={t.coverStrength} value={now.cover.amount} fallback={0.4} factor={100} range={[0, 100]} min={0} max={100} suffix="%" {...common} onChange={(amount, p) => set({ amount }, "amount", p)} />
          ) : (
            <Row label={t.color}>
              <ColorInput aria-label={`${t.cover} · ${t.color}`} value={now.cover.color ?? "#000000"} onChange={(color) => color && set({ color }, "color")} />
            </Row>
          )}
          <Pair>
            {row(t.width, "width", 1)}
            {row(t.height, "height", 1)}
          </Pair>
          <Pair>
            {row(t.posX, "x")}
            {row(t.posY, "y")}
          </Pair>
          <Button variant="secondary" className="mt-1 w-full" onClick={remove}>
            <Trash2 className="h-3.5 w-3.5" />
            {t.remove}
          </Button>
        </>
      )}
    </Section>
  );
}

/** Two pictures selected: place them together. */
export function PlacePair({ clips, workspace, slug, t }: { clips: Clip[]; workspace: string; slug: string; t: T }) {
  return (
    <Section title={t.place}>
      <p className="pb-1 text-[12px] leading-snug text-text-400">{t.placePair}</p>
      <PlaceTiles clipIds={clips.map((c) => c.id)} current={null} workspace={workspace} slug={slug} t={t} />
    </Section>
  );
}
