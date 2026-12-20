import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlignCenter, AlignLeft, AlignRight, Captions, Crop, Loader2, Move } from "lucide-react";
import { useTranslations, type Translations } from "@/lib/i18n";
import { framesPicture } from "@/lib/video/frameFields";
import {
  clipFit,
  defaultTransform,
  type Animatable,
  type Asset,
  type CaptionActiveStyle,
  type Clip,
  type Composition,
  type TextAnimation,
  type TextAnimationKind,
  type TextStyle,
  type Timeline,
  type Transform,
  type Transition,
  type TransitionKind,
  resolveFocus,
  type ClipFocus,
} from "@/lib/video/timelineSchema";
import { CaptionsError, generateCaptions } from "@/lib/video/captions";
import { BOX_DEFAULT_BACKGROUND, DEFAULT_TEXT_GRADIENT, parseTextGradient, textGradientCss, type TextGradient } from "@/lib/video/textPresets";
import { checkExternalChange, flushSave, timelineActions } from "@/lib/video/timelineStore";
import { Button } from "@/components/ui/button";
import { AnimRow } from "./AnimRow";
import { EffectsEditor } from "./EffectsEditor";
import { FontPicker } from "./FontPicker";
import { DetachAudioButton, FootageSection } from "./FootageSection";
import { BehindPeopleRow } from "./CutoutSection";
import { FrameSections } from "./FrameSections";
import { useFramePart } from "./framePart";
import { PropsForm } from "./PropsForm";
import { AdjustSection, LooksSection } from "./PictureSections";
import { ColorInput, NumberInput, Pair, Row, SecondsField, Section, SectionAction, Segmented, Select, SliderField, TextInput, Toggle } from "./fields";
import { openLibrary } from "../library/openLibrary";
import { ReplaceRow } from "../replace/ReplaceRow";
import { ReframeDialog } from "./ReframeDialog";
import { SoundSection } from "./SoundSection";
import { SpeedCurveEditor } from "./SpeedCurveEditor";
import { curveUsage, defaultCurve, fitSpeedCurve } from "@/lib/video/speedCurve";
import { clipTabs, useInspectorFocus, useInspectorTab, type ClipTab, type InspectorSection } from "@/lib/video/inspectorFocus";
import { keyLabels } from "./animatable";

type T = Translations["videoPanel"];

export interface ClipEditor {
  clip: Clip;
  comp: Composition;
  /** Merges a patch into the clip. `phase: "drag"` edits coalesce into one undo step. */
  edit: (patch: Partial<Clip>, key: string, phase?: "drag" | "commit") => void;
}

/** One selected clip, the part of it the inspector's tab shows. */
export function ClipInspector({ clip, comp, timeline, workspace, slug }: { clip: Clip; comp: Composition; timeline: Timeline; workspace: string; slug: string }) {
  const t = useTranslations().videoPanel;
  const [reframe, setReframe] = useState(false);
  const [framePart, setFramePart] = useFramePart();
  const asked = useInspectorTab();
  const tabs = clipTabs(clip.type);
  const tab = tabs.includes(asked as ClipTab) ? asked : tabs[0];
  // No playhead here: each row that shows a value at the playhead subscribes to it on its own.
  const ed: ClipEditor = {
    clip,
    comp,
    // Drags and the commit that ends them share a key, so a scrub is one undo step.
    edit: (patch, key) => void timelineActions.updateClip(clip.id, patch, `inspector:${clip.id}:${key}`),
  };
  const asset = "assetId" in clip ? timeline.assets.find((a) => a.id === clip.assetId) : undefined;
  const projectFonts = timeline.assets.filter((a) => a.kind === "font").map((a) => a.name);
  const picture = clip.type === "video" || clip.type === "image";
  const footage = clip.type === "video" || clip.type === "audio" ? clip : null;

  if (tab === "audio") {
    return (
      <>
        {clip.type === "audio" && <ReplaceRow clip={clip} asset={asset} workspace={workspace} slug={slug} />}
        <AudioSection ed={ed} t={t} workspace={workspace} slug={slug} />
        <SoundSection clip={clip} comp={comp} workspace={workspace} slug={slug} t={t} />
        {footage && <FootageSection part="sound" clip={footage} comp={comp} timeline={timeline} workspace={workspace} slug={slug} t={t} />}
      </>
    );
  }
  if (tab === "timing") {
    return (
      <>
        <TimingSection ed={ed} t={t} fps={comp.fps} asset={asset} />
        {clip.type === "video" && <FootageSection part="frame" clip={clip} comp={comp} timeline={timeline} workspace={workspace} slug={slug} t={t} />}
        <Section title={t.name}>
          <TextInput aria-label={t.clipName} value={clip.name ?? ""} placeholder={t.clipTypes[clip.type]} onCommit={(name) => ed.edit({ name: name.trim() || undefined }, "name")} />
        </Section>
      </>
    );
  }
  if (tab === "animate") {
    return (
      <>
        <TextAnimationSection ed={ed} t={t} />
        {clip.type === "image" && <KenBurnsSection ed={ed} t={t} />}
        <TransitionSection ed={ed} t={t} />
        {clip.type !== "scene" && clip.type !== "captions" && (
          <div className="px-3 pt-3.5">
            <Button variant="secondary" className="w-full" onClick={() => openLibrary("motion")}>
              <Move className="h-3.5 w-3.5" />
              {t.moreMotion}
            </Button>
          </div>
        )}
      </>
    );
  }
  return (
    <>
      {picture && <ReplaceRow clip={clip} asset={asset} workspace={workspace} slug={slug} />}
      {clip.type === "text" && <TextSection ed={ed} t={t} projectFonts={projectFonts} behind={<BehindPeopleRow clip={clip} comp={comp} timeline={timeline} workspace={workspace} slug={slug} t={t} />} />}
      {clip.type === "captions" && <CaptionsSection ed={ed} t={t} projectFonts={projectFonts} />}
      {clip.type === "shape" && <ShapeSection ed={ed} t={t} />}
      {clip.type === "scene" && (
        <Section title={t.scene}>
          <Row label={t.sceneFile}>
            <span className="truncate font-mono text-[11.5px] text-text-200">{clip.file} · {clip.exportName}</span>
          </Row>
          <PropsForm props={clip.props ?? {}} onChange={(props) => ed.edit({ props }, "props")} t={t} />
        </Section>
      )}
      <TransformSection ed={ed} t={t} {...(framesPicture(clip) ? { open: framePart === "framing", onOpenChange: (open: boolean) => setFramePart("framing", open) } : {})} />
      {framesPicture(clip) && <FrameSections ed={ed} asset={asset} timeline={timeline} workspace={workspace} slug={slug} part={framePart} setPart={setFramePart} t={t} />}
      {picture && <LooksSection clip={clip} asset={asset} workspace={workspace} slug={slug} t={t} />}
      {picture && <AdjustSection ed={ed} t={t} />}
      {picture && <FitSection ed={ed} t={t} onReframe={clip.type === "video" ? () => setReframe(true) : undefined} />}
      {reframe && clip.type === "video" && <ReframeDialog workspace={workspace} slug={slug} comp={comp} clip={clip} onClose={() => setReframe(false)} />}
      {clip.type !== "audio" && (
        <EffectsEditor
          effects={clip.effects ?? []}
          onChange={(effects, phase) => ed.edit({ effects: effects.length ? effects : undefined }, "effects", phase)}
          from={clip.from}
          durationInFrames={clip.durationInFrames}
          t={t}
        />
      )}
    </>
  );
}

/** Brings a row into view and marks it when the clip menu, a transition's badge or the agent ask
 *  for that part of this clip. */
function useSectionFocus(section: InspectorSection, clipId: string) {
  const focus = useInspectorFocus();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus || focus.clipId !== clipId || focus.section !== section) return;
    const el = ref.current;
    if (!el) return;
    el.scrollIntoView({ block: "nearest" });
    el.style.boxShadow = "0 0 0 1px var(--accent)";
    el.style.borderRadius = "6px";
    const timer = window.setTimeout(() => {
      el.style.boxShadow = "";
    }, 1400);
    return () => {
      window.clearTimeout(timer);
      el.style.boxShadow = "";
    };
  }, [focus, clipId, section]);
  return ref;
}

function TimingSection({ ed, t, fps, asset }: { ed: ClipEditor; t: T; fps: number; asset?: Asset }) {
  const { clip } = ed;
  // What the curve consumes against what the asset has left after the trim, in seconds.
  const assetFps = asset?.fps && asset.fps > 0 ? asset.fps : fps;
  const trimStart = "trimStart" in clip ? clip.trimStart : 0;
  const available = asset ? Math.max(0, (asset.durationInFrames ?? 0) / assetFps - trimStart / fps) : 0;
  const used = clip.type === "video" && clip.speedCurve ? curveUsage(clip.speedCurve, clip.durationInFrames) / fps : 0;
  const speedRef = useSectionFocus("speed", clip.id);
  return (
    <Section title={t.timing}>
      <Pair>
        <SecondsField label={t.start} value={clip.from} fps={fps} onChange={(v, p) => ed.edit({ from: v }, "from", p)} />
        <SecondsField label={t.length} value={clip.durationInFrames} fps={fps} min={1} onChange={(v, p) => ed.edit({ durationInFrames: v }, "duration", p)} />
      </Pair>
      {(clip.type === "video" || clip.type === "audio") && (
        <SecondsField label={t.trimStart} value={clip.trimStart} fps={fps} onChange={(v, p) => ed.edit({ trimStart: v }, "trim", p)} />
      )}
      {clip.type === "video" && (
        <div ref={speedRef} data-inspector-section="speed">
          <div className="space-y-1.5">
            <Segmented
              value={clip.speedCurve ? "curve" : "fixed"}
              options={[{ value: "fixed", label: t.speedFixed }, { value: "curve", label: t.speedCurveMode }]}
              onChange={(mode) =>
                mode === "curve"
                  ? ed.edit({ speedCurve: defaultCurve(clip.durationInFrames), playbackRate: undefined }, "curve")
                  : ed.edit({ speedCurve: undefined }, "curve")
              }
            />
            {!clip.speedCurve && (
              <SliderField label={t.speed} value={clip.playbackRate ?? 1} range={[0.25, 2]} min={0.25} max={4} step={0.05} precision={2} suffix="×" onChange={(v, p) => ed.edit({ playbackRate: v === 1 ? undefined : v }, "rate", p)} />
            )}
          </div>
          {clip.speedCurve && (
            <SpeedCurveEditor
              curve={clip.speedCurve}
              frames={clip.durationInFrames}
              fps={fps}
              used={used}
              available={available}
              t={t}
              onChange={(speedCurve) => {
                // A curve past the end of the file shortens the clip instead of breaking the timeline.
                const fit = fitSpeedCurve(speedCurve, clip.durationInFrames, Math.floor(available * fps));
                ed.edit({ speedCurve: fit.curve, ...(fit.frames !== clip.durationInFrames ? { durationInFrames: fit.frames } : {}) }, "curve", "drag");
              }}
              onRemove={() => ed.edit({ speedCurve: undefined }, "curve")}
            />
          )}
        </div>
      )}
    </Section>
  );
}

function TransformSection({ ed, t, open, onOpenChange }: { ed: ClipEditor; t: T; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const { clip, comp } = ed;
  const tr: Transform = clip.transform ?? defaultTransform(comp);
  const set = (field: keyof Transform) => (v: Animatable<number>, phase: "drag" | "commit") =>
    ed.edit({ transform: { ...tr, [field]: v } }, `transform.${field}`, phase);
  const common = { from: clip.from, durationInFrames: clip.durationInFrames, labels: keyLabels(t) };
  const picture = clip.type === "video" || clip.type === "image";
  const focus = resolveFocus(clip, 0) && (clip.type === "video" || clip.type === "image") ? clip.focus : undefined;
  const setFocus = (field: keyof ClipFocus) => (v: Animatable<number>, phase: "drag" | "commit") => focus && ed.edit({ focus: { ...focus, [field]: v } }, `focus.${field}`, phase);
  const percent = { factor: 100, suffix: "%" };
  const reset = clip.transform || clip.opacity !== undefined || focus
    ? <SectionAction label={t.framingReset} onClick={() => ed.edit({ transform: undefined, opacity: undefined, ...(focus ? { focus: undefined } : {}) }, "transform.reset")} />
    : undefined;
  return (
    <Section title={picture ? t.framing : t.transform} actions={open === false ? undefined : reset} open={open} onOpenChange={onOpenChange}>
      {focus && (
        <>
          <AnimRow label={t.focusX} value={focus.x} fallback={0.5} range={[0, 100]} min={0} max={100} onChange={setFocus("x")} {...percent} {...common} />
          <AnimRow label={t.focusY} value={focus.y} fallback={0.5} range={[0, 100]} min={0} max={100} onChange={setFocus("y")} {...percent} {...common} />
          <AnimRow label={t.focusZoom} value={focus.zoom} fallback={1} range={[100, 300]} min={100} max={1000} onChange={setFocus("zoom")} {...percent} {...common} />
        </>
      )}
      <AnimRow label={picture ? t.frameSize : t.scale} value={tr.scale} fallback={1} factor={100} range={[0, 200]} min={0} suffix="%" onChange={set("scale")} {...common} />
      <AnimRow label={t.rotation} value={tr.rotation} fallback={0} range={[-180, 180]} suffix="°" onChange={set("rotation")} {...common} />
      <AnimRow
        label={t.opacity}
        value={clip.opacity}
        fallback={1}
        factor={100}
        range={[0, 100]}
        min={0}
        max={100}
        suffix="%"
        onChange={(v, phase) => ed.edit({ opacity: v === 1 ? undefined : v }, "opacity", phase)}
        {...common}
      />
      <Pair>
        <AnimRow label={t.posX} value={tr.x} fallback={comp.width / 2} onChange={set("x")} {...common} />
        <AnimRow label={t.posY} value={tr.y} fallback={comp.height / 2} onChange={set("y")} {...common} />
      </Pair>
      {(!picture || tr.anchor === "top-left") && (
        // Where the position is measured from: footage is centered, unless the agent placed it by a corner.
        <Row label={t.anchor}>
          <Segmented
            value={tr.anchor ?? "center"}
            options={[{ value: "center", label: t.anchorCenter }, { value: "top-left", label: t.anchorTopLeft }]}
            onChange={(anchor) => ed.edit({ transform: { ...tr, anchor: anchor === "center" ? undefined : anchor } }, "transform.anchor")}
          />
        </Row>
      )}
    </Section>
  );
}

function FitSection({ ed, t, onReframe }: { ed: ClipEditor; t: T; onReframe?: () => void }) {
  const { clip } = ed;
  if (clip.type !== "video" && clip.type !== "image") return null;
  return (
    <Section title={t.fit}>
      <Segmented
        value={clipFit(clip)}
        options={[{ value: "cover", label: t.fitCover }, { value: "contain", label: t.fitContain }, { value: "fill", label: t.fitFill }]}
        onChange={(fit) => ed.edit({ fit }, "fit")}
      />
      {onReframe && (
        <Button variant="secondary" className="mt-1 w-full" onClick={onReframe}>
          <Crop className="h-3.5 w-3.5" />
          {t.reframeButton}
        </Button>
      )}
    </Section>
  );
}

function KenBurnsSection({ ed, t }: { ed: ClipEditor; t: T }) {
  const { clip } = ed;
  if (clip.type !== "image") return null;
  const kb = clip.kenBurns;
  const setKb = (patch: Partial<NonNullable<typeof kb>>, phase: "drag" | "commit") =>
    kb && ed.edit({ kenBurns: { ...kb, ...patch } } as Partial<Clip>, "kenBurns", phase);
  return (
    <Section
      title={t.kenBurns}
      actions={
        <Toggle
          on={!!kb}
          label={t.kenBurns}
          onChange={(on) =>
            ed.edit({ kenBurns: on ? { fromScale: 1, toScale: 1.15, fromX: 0, toX: 0, fromY: 0, toY: 0 } : undefined } as Partial<Clip>, "kenBurns")
          }
        />
      }
    >
      {kb && (
        <>
          <Row label={t.frameSize}>
            <NumberInput aria-label={`${t.frameSize} · ${t.kenBurnsFrom}`} value={kb.fromScale * 100} min={10} suffix="%" onChange={(v, p) => setKb({ fromScale: v / 100 }, p)} />
            <NumberInput aria-label={`${t.frameSize} · ${t.kenBurnsTo}`} value={kb.toScale * 100} min={10} suffix="%" onChange={(v, p) => setKb({ toScale: v / 100 }, p)} />
          </Row>
          <Row label={t.posX}>
            <NumberInput aria-label={`${t.posX} · ${t.kenBurnsFrom}`} value={kb.fromX} suffix="px" onChange={(v, p) => setKb({ fromX: v }, p)} />
            <NumberInput aria-label={`${t.posX} · ${t.kenBurnsTo}`} value={kb.toX} suffix="px" onChange={(v, p) => setKb({ toX: v }, p)} />
          </Row>
          <Row label={t.posY}>
            <NumberInput aria-label={`${t.posY} · ${t.kenBurnsFrom}`} value={kb.fromY} suffix="px" onChange={(v, p) => setKb({ fromY: v }, p)} />
            <NumberInput aria-label={`${t.posY} · ${t.kenBurnsTo}`} value={kb.toY} suffix="px" onChange={(v, p) => setKb({ toY: v }, p)} />
          </Row>
          <p className="text-[11px] text-text-400">{t.kenBurnsFrom} → {t.kenBurnsTo}</p>
        </>
      )}
    </Section>
  );
}

const ANIM_LABEL_KEYS: Record<TextAnimationKind, keyof T["animations"]> = {
  fade: "fade",
  "slide-up": "slideUp",
  "slide-down": "slideDown",
  "slide-left": "slideLeft",
  "slide-right": "slideRight",
  scale: "scale",
  blur: "blur",
  typewriter: "typewriter",
  words: "words",
  underline: "underline",
  highlight: "highlight",
  count: "count",
  countdown: "countdown",
  spoiler: "spoiler",
};

function TextSection({ ed, t, projectFonts, behind }: { ed: ClipEditor; t: T; projectFonts: string[]; behind: ReactNode }) {
  const { clip } = ed;
  if (clip.type !== "text") return null;
  return (
    <Section title={t.text}>
      <TextInput multiline aria-label={t.text} value={clip.text} placeholder={t.textPlaceholder} onCommit={(text) => ed.edit({ text } as Partial<Clip>, "text")} />
      {behind}
      <TextStyleRows style={clip.style} onChange={(style, phase) => ed.edit({ style } as Partial<Clip>, "style", phase)} t={t} projectFonts={projectFonts} withLook />
    </Section>
  );
}

function TextAnimationSection({ ed, t }: { ed: ClipEditor; t: T }) {
  const { clip } = ed;
  if (clip.type !== "text") return null;
  const anim = clip.animation ?? {};
  const animOptions = [{ value: "none", label: t.none }, ...Object.entries(ANIM_LABEL_KEYS).map(([value, key]) => ({ value, label: t.animations[key] }))];
  const setAnim = (side: "in" | "out", next: TextAnimation | undefined) => {
    const merged = { ...anim, [side]: next };
    if (!merged.in) delete merged.in;
    if (!merged.out) delete merged.out;
    ed.edit({ animation: merged.in || merged.out ? merged : undefined } as Partial<Clip>, `animation.${side}`);
  };
  const animRow = (side: "in" | "out", label: string) => {
    const cur = anim[side];
    return (
      <Row label={label}>
        <Select
          aria-label={`${t.animation} · ${label}`}
          value={cur?.kind ?? "none"}
          options={animOptions}
          onChange={(kind) => setAnim(side, kind === "none" ? undefined : { kind: kind as TextAnimationKind, durationInFrames: cur?.durationInFrames ?? Math.round(ed.comp.fps / 2) })}
        />
        {cur && (
          <SecondsInput label={`${label} · ${t.length}`} frames={cur.durationInFrames} fps={ed.comp.fps} onChange={(v) => setAnim(side, { ...cur, durationInFrames: v })} />
        )}
      </Row>
    );
  };
  return (
    <Section title={t.animation}>
      {animRow("in", t.animationIn)}
      {animRow("out", t.animationOut)}
    </Section>
  );
}

/** A short length next to another control, in seconds. */
function SecondsInput({ label, frames, fps, onChange }: { label: string; frames: number; fps: number; onChange: (frames: number, phase: "drag" | "commit") => void }) {
  return (
    <NumberInput
      className="max-w-[68px] flex-none"
      aria-label={label}
      value={frames / fps}
      min={1 / fps}
      step={1 / fps}
      precision={2}
      suffix="s"
      onChange={(v, p) => onChange(Math.max(1, Math.round(v * fps)), p)}
    />
  );
}

const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

/** The full TextStyle, shared by text and captions clips. `withLook` adds the gradient and the
 *  box shape, which only text clips draw. */
function TextStyleRows({ style, onChange, t, projectFonts, withLook }: { style: TextStyle; onChange: (s: TextStyle, phase: "drag" | "commit") => void; t: T; projectFonts: string[]; withLook?: boolean }) {
  const set = <K extends keyof TextStyle>(key: K, value: TextStyle[K], phase: "drag" | "commit" = "commit") => {
    const next = { ...style, [key]: value };
    if (value === undefined) delete next[key];
    onChange(next, phase);
  };
  const grad = parseTextGradient(style.gradient);
  const gradBase = grad ?? DEFAULT_TEXT_GRADIENT;
  const setGrad = (patch: Partial<TextGradient>) => set("gradient", textGradientCss({ ...gradBase, ...patch }));
  const setBox = (box: "none" | "ribbon" | "bubble") => {
    // A box is only drawn over a background, so picking one paints it when the text had none.
    if (box === "none") return set("box", undefined);
    const patch: Partial<TextStyle> = { box };
    if (!style.background) {
      patch.background = BOX_DEFAULT_BACKGROUND[box];
      patch.padding ??= Math.round(style.fontSize * 0.5);
    }
    onChange({ ...style, ...patch }, "commit");
  };
  return (
    <>
      <Row label={t.font}>
        <FontPicker value={style.fontFamily} onChange={(f) => set("fontFamily", f)} projectFonts={projectFonts} label={t.font} searchLabel={t.fontSearch} />
      </Row>
      <Row label={t.fontSize}>
        <NumberInput aria-label={t.fontSize} value={style.fontSize} min={1} suffix="px" onChange={(v, p) => set("fontSize", v, p)} />
        <Select
          aria-label={t.fontWeight}
          className="max-w-[72px]"
          value={String(style.fontWeight)}
          options={WEIGHTS.map((w) => ({ value: String(w), label: String(w) }))}
          onChange={(w) => set("fontWeight", Number(w))}
        />
      </Row>
      <Row label={t.color}>
        <ColorInput aria-label={t.color} value={style.color} onChange={(c) => c && set("color", c)} />
      </Row>
      <Row label={t.align}>
        <Segmented
          value={style.align}
          options={[
            { value: "left", label: t.alignLeft, icon: <AlignLeft className="h-3.5 w-3.5" /> },
            { value: "center", label: t.alignCenter, icon: <AlignCenter className="h-3.5 w-3.5" /> },
            { value: "right", label: t.alignRight, icon: <AlignRight className="h-3.5 w-3.5" /> },
          ]}
          onChange={(a) => set("align", a)}
        />
      </Row>
      <SliderField label={t.lineHeight} value={style.lineHeight ?? 1.2} range={[0.7, 2.5]} min={0.5} max={4} step={0.05} precision={2} onChange={(v, p) => set("lineHeight", v, p)} />
      <SliderField label={t.letterSpacing} value={style.letterSpacing ?? 0} range={[-20, 60]} step={0.5} precision={1} suffix="px" onChange={(v, p) => set("letterSpacing", v || undefined, p)} />
      <SliderField label={t.maxWidth} value={style.maxWidth ?? 0} min={0} suffix="px" onChange={(v, p) => set("maxWidth", v || undefined, p)} />
      <Row label={t.textBackground}>
        <ColorInput aria-label={t.textBackground} allowEmpty value={style.background} onChange={(c) => set("background", c)} />
      </Row>
      {style.background && (
        <>
          <SliderField label={t.padding} value={style.padding ?? 0} range={[0, 120]} min={0} suffix="px" onChange={(v, p) => set("padding", v || undefined, p)} />
          <SliderField label={t.radius} value={style.radius ?? 0} range={[0, 120]} min={0} suffix="px" onChange={(v, p) => set("radius", v || undefined, p)} />
        </>
      )}
      {withLook && (
        <>
          <Row label={t.textGradient}>
            <Toggle on={!!style.gradient} label={t.textGradient} onChange={(on) => set("gradient", on ? textGradientCss(gradBase) : undefined)} />
          </Row>
          {style.gradient && (
            <>
              <Row label={`${t.textGradientFrom} · ${t.textGradientTo}`}>
                <ColorInput aria-label={t.textGradientFrom} value={gradBase.from} onChange={(c) => c && setGrad({ from: c })} />
                <ColorInput aria-label={t.textGradientTo} value={gradBase.to} onChange={(c) => c && setGrad({ to: c })} />
              </Row>
              <Row label={t.textGradientAngle}>
                <NumberInput aria-label={t.textGradientAngle} value={gradBase.angle} min={-360} max={360} suffix="°" onChange={(v) => setGrad({ angle: v })} />
              </Row>
            </>
          )}
          <Row label={t.textBox}>
            <Segmented
              value={style.box ?? "none"}
              options={[
                { value: "none", label: t.boxNone },
                { value: "ribbon", label: t.boxRibbon },
                { value: "bubble", label: t.boxBubble },
              ]}
              onChange={setBox}
            />
          </Row>
        </>
      )}
      <Row label={t.stroke}>
        <ColorInput aria-label={t.stroke} allowEmpty value={style.stroke} onChange={(c) => set("stroke", c)} />
      </Row>
      {style.stroke && (
        <SliderField
          label={t.strokeWidth}
          value={style.strokeWidth ?? Math.max(1, Math.round(style.fontSize / 28)) * 2}
          range={[0, 80]}
          min={0}
          max={80}
          suffix="px"
          onChange={(v, p) => set("strokeWidth", v, p)}
        />
      )}
      <Row label={t.shadow}>
        <TextInput aria-label={t.shadow} value={style.shadow ?? ""} placeholder="0 4px 24px rgba(0,0,0,.5)" onCommit={(s) => set("shadow", s.trim() || undefined)} />
      </Row>
    </>
  );
}

function CaptionsSection({ ed, t, projectFonts }: { ed: ClipEditor; t: T; projectFonts: string[] }) {
  const { clip } = ed;
  if (clip.type !== "captions") return null;
  // The spoken word's look: an empty value drops that part, and nothing left drops the whole look.
  const setActive = (patch: Partial<CaptionActiveStyle>, phase: "drag" | "commit" = "commit") => {
    const next: CaptionActiveStyle = { ...clip.active, ...patch };
    for (const k of Object.keys(next) as (keyof CaptionActiveStyle)[]) if (next[k] === undefined) delete next[k];
    ed.edit({ active: Object.keys(next).length ? next : undefined } as Partial<Clip>, "active", phase);
  };
  return (
    <Section title={t.captions}>
      <div className="text-[11.5px] text-text-400">{t.captionsCount.replace("{n}", String(clip.captions.length))}</div>
      <Row label={t.captionsMode}>
        <Select
          aria-label={t.captionsMode}
          value={clip.mode}
          options={[
            { value: "line", label: t.captionsModes.line },
            { value: "word-highlight", label: t.captionsModes.wordHighlight },
            { value: "karaoke", label: t.captionsModes.karaoke },
          ]}
          onChange={(mode) => ed.edit({ mode } as Partial<Clip>, "mode")}
        />
      </Row>
      <Row label={t.captionsAnimation}>
        <Select
          aria-label={t.captionsAnimation}
          value={clip.animation ?? "none"}
          options={(["none", "pop", "bounce", "fade", "typewriter"] as const).map((a) => ({ value: a, label: t.captionsAnimations[a] }))}
          onChange={(animation) => ed.edit({ animation: animation === "none" ? undefined : animation } as Partial<Clip>, "animation")}
        />
      </Row>
      <Row label={t.captionsUppercase}>
        <Toggle on={clip.uppercase === true} onChange={(on) => ed.edit({ uppercase: on || undefined } as Partial<Clip>, "uppercase")} label={t.captionsUppercase} />
      </Row>
      {clip.mode !== "line" && (
        <Row label={t.highlightColor}>
          <ColorInput aria-label={t.highlightColor} allowEmpty value={clip.highlightColor} onChange={(c) => ed.edit({ highlightColor: c } as Partial<Clip>, "highlight")} />
        </Row>
      )}
      {clip.mode === "word-highlight" && (
        <>
          <Row label={t.captionsActiveBg}>
            <ColorInput aria-label={t.captionsActiveBg} allowEmpty value={clip.active?.background} onChange={(c) => setActive({ background: c })} />
          </Row>
          <Row label={t.captionsActiveScale}>
            <NumberInput
              aria-label={t.captionsActiveScale}
              value={Math.round((clip.active?.scale ?? 1) * 100)}
              min={50}
              max={200}
              suffix="%"
              onChange={(v, p) => setActive({ scale: v === 100 ? undefined : v / 100 }, p)}
            />
          </Row>
          <Row label={t.captionsActiveGlow}>
            <ColorInput aria-label={t.captionsActiveGlow} allowEmpty value={clip.active?.glow} onChange={(c) => setActive({ glow: c })} />
          </Row>
        </>
      )}
      {clip.mode !== "line" && (
        <Row label={t.captionsDim}>
          <NumberInput
            aria-label={t.captionsDim}
            value={Math.round((clip.dim ?? 1) * 100)}
            min={0}
            max={100}
            suffix="%"
            onChange={(v, p) => ed.edit({ dim: v === 100 ? undefined : v / 100 } as Partial<Clip>, "dim", p)}
          />
        </Row>
      )}
      <Row label={t.captionsReveal}>
        <Toggle on={clip.reveal === true} onChange={(on) => ed.edit({ reveal: on || undefined } as Partial<Clip>, "reveal")} label={t.captionsReveal} />
      </Row>
      <Row label={t.captionsTilt}>
        <NumberInput aria-label={t.captionsTilt} value={clip.tilt ?? 0} min={-45} max={45} suffix="°" onChange={(v, p) => ed.edit({ tilt: v || undefined } as Partial<Clip>, "tilt", p)} />
      </Row>
      <TextStyleRows style={clip.style} onChange={(style, phase) => ed.edit({ style } as Partial<Clip>, "style", phase)} t={t} projectFonts={projectFonts} />
    </Section>
  );
}

function ShapeSection({ ed, t }: { ed: ClipEditor; t: T }) {
  const { clip } = ed;
  if (clip.type !== "shape") return null;
  const set = (patch: Partial<typeof clip>, key: string, phase: "drag" | "commit" = "commit") => ed.edit(patch as Partial<Clip>, key, phase);
  return (
    <Section title={t.shape}>
      <Row label={t.shape}>
        <Segmented
          value={clip.shape}
          options={[{ value: "rect", label: t.shapeRect }, { value: "circle", label: t.shapeCircle }, { value: "line", label: t.shapeLine }]}
          onChange={(shape) => set({ shape }, "shape")}
        />
      </Row>
      <Pair>
        <SliderField label={t.width} value={clip.width} min={1} onChange={(v, p) => set({ width: v }, "width", p)} />
        <SliderField label={t.height} value={clip.height} min={1} onChange={(v, p) => set({ height: v }, "height", p)} />
      </Pair>
      <Row label={t.fill}>
        <ColorInput aria-label={t.fill} value={clip.fill} onChange={(c) => set({ fill: c ?? "transparent" }, "fill")} />
      </Row>
      <Row label={t.stroke}>
        <ColorInput aria-label={t.stroke} allowEmpty value={clip.stroke} onChange={(c) => set({ stroke: c }, "stroke")} />
      </Row>
      {clip.stroke && (
        <Row label={t.strokeWidth}>
          <NumberInput aria-label={t.strokeWidth} value={clip.strokeWidth ?? 2} min={0} suffix="px" onChange={(v, p) => set({ strokeWidth: v }, "strokeWidth", p)} />
        </Row>
      )}
      {clip.shape === "rect" && (
        <Row label={t.radius}>
          <NumberInput aria-label={t.radius} value={clip.radius ?? 0} min={0} suffix="px" onChange={(v, p) => set({ radius: v || undefined }, "radius", p)} />
        </Row>
      )}
    </Section>
  );
}

function AudioSection({ ed, t, workspace, slug }: { ed: ClipEditor; t: T; workspace: string; slug: string }) {
  const { clip, comp } = ed;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const tAgent = useTranslations().videoAgent;
  if (clip.type !== "video" && clip.type !== "audio") return null;
  const caption = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      // generateCaptions reads and writes timeline.json itself: save pending edits first, and
      // load its result right after instead of waiting for the file watcher.
      await flushSave();
      const r = await generateCaptions({ workspace, slug, compositionId: comp.id, clipId: clip.id });
      await checkExternalChange();
      setResult(tAgent.captionsAdded.replace("{words}", String(r.words)) + (r.timing === "estimated" ? ` · ${tAgent.captionsEstimated}` : ""));
    } catch (e) {
      const reason = e instanceof CaptionsError ? e.reason : "failed";
      const text = e instanceof Error ? e.message : String(e);
      setError(
        reason === "not-signed-in" ? tAgent.captionsNotSignedIn
        : reason === "empty" ? tAgent.captionsNoSpeech
        : reason === "no-audio" ? tAgent.captionsNoAudio
        : reason === "unavailable" ? tAgent.captionsServiceDown
        : tAgent.captionsFailed.replace("{error}", text),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title={t.audio}>
      <AnimRow
        label={t.volume}
        value={clip.volume}
        fallback={1}
        factor={100}
        range={[0, 200]}
        min={0}
        max={200}
        suffix="%"
        from={clip.from}
        durationInFrames={clip.durationInFrames}
        labels={keyLabels(t)}
        onChange={(v, phase) => ed.edit({ volume: v === 1 ? undefined : v } as Partial<Clip>, "volume", phase)}
      />
      {/* One value, not a curve: each pan is a whole file the app makes. */}
      <SliderField
        label={t.pan}
        value={(clip.pan ?? 0) * 100}
        range={[-100, 100]}
        min={-100}
        max={100}
        step={5}
        signed
        suffix="%"
        onChange={(v, p) => ed.edit({ pan: Math.round(v / 5) / 20 || undefined } as Partial<Clip>, "pan", p)}
      />
      {clip.type === "audio" && (
        <>
          <SecondsField label={t.fadeIn} value={clip.fadeIn ?? 0} fps={comp.fps} onChange={(v, p) => ed.edit({ fadeIn: v || undefined } as Partial<Clip>, "fadeIn", p)} />
          <SecondsField label={t.fadeOut} value={clip.fadeOut ?? 0} fps={comp.fps} onChange={(v, p) => ed.edit({ fadeOut: v || undefined } as Partial<Clip>, "fadeOut", p)} />
        </>
      )}
      <Button variant="secondary" className="mt-1 h-7 w-full text-[12px]" disabled={busy} onClick={() => void caption()}>
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Captions className="h-3.5 w-3.5" />}
        {t.generateCaptions}
      </Button>
      {clip.type === "video" && <DetachAudioButton clip={clip} t={t} />}
      {error && <p className="text-[11.5px] leading-snug text-red-600 dark:text-red-400">{error}</p>}
      {result && <p className="text-[11.5px] leading-snug text-text-300">{result}</p>}
    </Section>
  );
}

const TRANSITION_LABEL_KEYS: Record<Exclude<TransitionKind, "none">, keyof T["transitions"]> = {
  fade: "fade",
  slide: "slide",
  wipe: "wipe",
  flip: "flip",
  "clock-wipe": "clockWipe",
  iris: "iris",
  zoom: "zoom",
  spin: "spin",
  blur: "blur",
  glitch: "glitch",
  "dip-white": "dipWhite",
  "dip-black": "dipBlack",
  flash: "flash",
  "light-leak": "lightLeak",
  whip: "whip",
  bounce: "bounce",
  "diagonal-wipe": "diagonalWipe",
  blinds: "blinds",
  bars: "bars",
  checker: "checker",
  circle: "circle",
  heart: "heart",
  star: "star",
  "zoom-out": "zoomOut",
  "zoom-spin": "zoomSpin",
  "rgb-split": "rgbSplit",
  cube: "cube",
  "page-turn": "pageTurn",
};

const DIRECTIONS = ["from-left", "from-right", "from-top", "from-bottom"] as const;
const DIRECTION_KEYS: Record<(typeof DIRECTIONS)[number], keyof T["directions"]> = {
  "from-left": "fromLeft",
  "from-right": "fromRight",
  "from-top": "fromTop",
  "from-bottom": "fromBottom",
};

function TransitionSection({ ed, t }: { ed: ClipEditor; t: T }) {
  const { clip, comp } = ed;
  const tr = clip.transitionIn && clip.transitionIn.kind !== "none" ? clip.transitionIn : undefined;
  const apply = (next: Transition | null) =>
    timelineActions.setTransition(clip.id, next, `inspector:${clip.id}:transition`);
  const rowRef = useSectionFocus("transition", clip.id);
  const directional = tr && ["slide", "wipe", "flip", "whip", "bounce", "circle"].includes(tr.kind);
  return (
    <Section title={t.transitionIn}>
      <div ref={rowRef} data-inspector-section="transition" className="flex gap-1">
        <Select
          aria-label={t.transitionIn}
          value={tr?.kind ?? "none"}
          options={[{ value: "none", label: t.none }, ...Object.entries(TRANSITION_LABEL_KEYS).map(([value, key]) => ({ value, label: t.transitions[key] }))]}
          onChange={(kind) =>
            apply(kind === "none" ? null : { ...tr, kind: kind as TransitionKind, durationInFrames: tr?.durationInFrames ?? Math.round(comp.fps / 2) })
          }
        />
        {tr && <SecondsInput label={t.length} frames={tr.durationInFrames} fps={comp.fps} onChange={(v) => apply({ ...tr, durationInFrames: v })} />}
      </div>
      {directional && (
        <Row label={t.direction}>
          <Select
            aria-label={t.direction}
            value={tr.direction ?? "from-left"}
            options={DIRECTIONS.map((d) => ({ value: d, label: t.directions[DIRECTION_KEYS[d]] }))}
            onChange={(direction) => apply({ ...tr, direction })}
          />
        </Row>
      )}
    </Section>
  );
}
