import { useState } from "react";
import { Crop, MousePointer2 } from "lucide-react";
import { useTranslations, type Translations } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { setMotionBlur } from "@/lib/video/motionEdits";
import { MOTION_STRENGTH } from "@/lib/video/motionLook";
import { locateClip } from "@/lib/video/timelineOps";
import { timelineActions, useTimelineStore } from "@/lib/video/timelineStore";
import type { Composition } from "@/lib/video/timelineSchema";
import { framesPicture } from "@/lib/video/frameFields";
import { ClipInspector } from "./ClipInspector";
import { PlacePair } from "./FrameSections";
import { ReframeDialog } from "./ReframeDialog";
import { ColorInput, NumberInput, Row, SecondsField, Section, Select, SliderField, TextInput, ToggleRow } from "./fields";

const FPS_OPTIONS = [23.976, 24, 25, 29.97, 30, 50, 60];

/** The right column: the selected clip's properties, or the composition's when nothing is
 *  selected. */
export function Inspector({ workspace, slug }: { workspace: string; slug: string }) {
  const t = useTranslations().videoPanel;
  const timeline = useTimelineStore((s) => s.timeline);
  const compositionId = useTimelineStore((s) => s.compositionId);
  const selection = useTimelineStore((s) => s.selection.clipIds);
  const comp = timeline?.compositions.find((c) => c.id === compositionId) ?? null;
  if (!timeline || !comp) return null;

  let body;
  if (selection.length > 1) {
    const pair = selection.length === 2 ? selection.flatMap((id) => locateClip(comp, id) ?? []).filter((l) => framesPicture(l.clip) && !l.track.locked) : [];
    body = (
      <>
      {pair.length === 2 && <PlacePair clips={pair.map((l) => l.clip)} workspace={workspace} slug={slug} t={t} />}
      <div className="flex flex-col items-center gap-1.5 px-4 py-10 text-center">
        <MousePointer2 className="h-5 w-5 text-text-400" />
        <p className="text-[13px] text-text-200">{t.multipleSelected.replace("{n}", String(selection.length))}</p>
        <p className="text-[12px] text-text-400">{t.multipleHint}</p>
      </div>
      </>
    );
  } else {
    const loc = selection.length === 1 ? locateClip(comp, selection[0]) : null;
    body = loc ? (
      <ClipInspector key={loc.clip.id} clip={loc.clip} comp={comp} timeline={timeline} workspace={workspace} slug={slug} />
    ) : (
      <CompositionInspector comp={comp} t={t} workspace={workspace} slug={slug} />
    );
  }

  return <div className="h-full overflow-y-auto custom-scrollbar">{body}</div>;
}

function CompositionInspector({ comp, t, workspace, slug }: { comp: Composition; t: Translations["videoPanel"]; workspace: string; slug: string }) {
  const [reframe, setReframe] = useState(false);
  const video = comp.tracks.flatMap((tr) => tr.clips).find((c) => c.type === "video");
  const set = (patch: Partial<Omit<Composition, "id" | "tracks" | "markers">>, key: string) =>
    timelineActions.updateComposition(patch, `inspector:comp:${comp.id}:${key}`);
  const blur = comp.motionBlur ?? 0;
  const setBlur = (amount: number | null, key: string) => void timelineActions.apply((tl, compId) => setMotionBlur(tl, compId, null, amount), { coalesce: `inspector:comp:${comp.id}:blur.${key}` });
  const fpsOptions = FPS_OPTIONS.includes(comp.fps) ? FPS_OPTIONS : [...FPS_OPTIONS, comp.fps].sort((a, b) => a - b);
  return (
    <Section title={t.compositionSettings}>
      <Row label={t.clipName}>
        <TextInput aria-label={t.clipName} value={comp.name} onCommit={(name) => name.trim() && set({ name: name.trim() }, "name")} />
      </Row>
      <Row label={`${t.width} · ${t.height}`}>
        <NumberInput aria-label={t.width} value={comp.width} min={16} max={7680} step={2} suffix="px" onChange={(width, p) => p === "commit" && set({ width: even(width) }, "width")} />
        <NumberInput aria-label={t.height} value={comp.height} min={16} max={7680} step={2} suffix="px" onChange={(height, p) => p === "commit" && set({ height: even(height) }, "height")} />
      </Row>
      <Row label={t.fps}>
        <Select aria-label={t.fps} value={String(comp.fps)} options={fpsOptions.map((f) => ({ value: String(f), label: String(f) }))} onChange={(f) => set({ fps: Number(f) }, "fps")} />
      </Row>
      <SecondsField label={t.duration} value={comp.durationInFrames} fps={comp.fps} min={1} onChange={(d, p) => p === "commit" && set({ durationInFrames: d }, "duration")} />
      <Row label={t.background}>
        <ColorInput aria-label={t.background} value={comp.background} onChange={(c) => c && set({ background: c }, "background")} />
      </Row>
      <ToggleRow label={t.motionBlur} on={blur > 0} onChange={(on) => setBlur(on ? MOTION_STRENGTH : null, "on")} />
      {blur > 0 && <SliderField label={t.amount} value={blur * 100} range={[0, 100]} min={1} max={100} suffix="%" onChange={(v) => setBlur(v / 100, "amount")} />}
      {video && video.type === "video" && (
        <Button variant="secondary" className="mt-1 w-full" onClick={() => setReframe(true)}>
          <Crop className="h-3.5 w-3.5" />
          {t.reframeButton}
        </Button>
      )}
      {reframe && video?.type === "video" && <ReframeDialog workspace={workspace} slug={slug} comp={comp} clip={video} onClose={() => setReframe(false)} />}
    </Section>
  );
}

/** H.264 needs even dimensions. */
function even(n: number) {
  return Math.max(2, Math.round(n / 2) * 2);
}
