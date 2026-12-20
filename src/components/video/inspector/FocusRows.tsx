import { useRef } from "react";
import type { Translations } from "@/lib/i18n";
import { focusAt, type FocusValues } from "@/lib/video/frameEdits";
import { resolveAnimatable, type Animatable, type ClipFocus } from "@/lib/video/timelineSchema";
import { getPlayhead } from "@/lib/video/timelineStore";
import { AnimRow } from "./AnimRow";
import { keyLabels } from "./animatable";
import type { ClipEditor } from "./ClipInspector";

type Phase = "drag" | "commit";

/** Which part of a picture that covers its frame is seen. A number typed or dragged while the picture holds still
 *  goes to all that stretch, as a drag over the video does; the keyframe buttons work on the playhead's frame. */
export function FocusRows({ ed, focus, t }: { ed: ClipEditor; focus: ClipFocus; t: Translations["videoPanel"] }) {
  const { clip } = ed;
  /** As it was when the drag began, so passing by another shot's number on the way doesn't join both. */
  const held = useRef<ClipFocus | null>(null);
  const set = (field: keyof ClipFocus) => (v: Animatable<number>, phase: Phase) => {
    const dragged = held.current !== null;
    const was = held.current ?? focus;
    held.current = phase === "drag" ? was : null;
    const frame = Math.min(Math.max(0, getPlayhead() - clip.from), clip.durationInFrames - 1);
    const now = resolveAnimatable(v, frame);
    const moved = dragged || phase === "drag" || Math.abs(now - resolveAnimatable(focus[field] ?? 1, frame)) > 1e-9;
    const values: FocusValues = { [field]: now };
    ed.edit({ focus: moved ? focusAt(was, frame, values) : { ...focus, [field]: v } }, `focus.${field}`, phase);
  };
  const common = { factor: 100, suffix: "%", from: clip.from, durationInFrames: clip.durationInFrames, labels: keyLabels(t) };
  return (
    <>
      <AnimRow label={t.focusX} value={focus.x} fallback={0.5} range={[0, 100]} min={0} max={100} onChange={set("x")} {...common} />
      <AnimRow label={t.focusY} value={focus.y} fallback={0.5} range={[0, 100]} min={0} max={100} onChange={set("y")} {...common} />
      <AnimRow label={t.focusZoom} value={focus.zoom} fallback={1} range={[100, 300]} min={100} max={1000} onChange={set("zoom")} {...common} />
    </>
  );
}
