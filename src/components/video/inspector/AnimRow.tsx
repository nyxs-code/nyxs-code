import { useCallback } from "react";
import type { Animatable } from "@/lib/video/timelineSchema";
import { setPlayhead, usePlayhead } from "@/lib/video/timelineStore";
import { adjacentKeys, hasKeyAt, isKeyframed, setValueAt, toggleKeyAt, valueAt } from "./animatable";
import { KeyframeControls, SliderField, type KeyframeLabels } from "./fields";

export interface AnimRowProps {
  label: string;
  value: Animatable<number> | undefined;
  fallback: number;
  /** The clip's first frame, so the row can follow the playhead. */
  from: number;
  durationInFrames: number;
  onChange: (v: Animatable<number>, phase: "drag" | "commit") => void;
  labels: KeyframeLabels;
  /** The slider's ends, in shown values; without it the row is a plain number to drag or type. */
  range?: [number, number];
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  suffix?: string;
  signed?: boolean;
  /** Shown value = stored value × factor + offset (opacity 0..1 shown as 0..100 %, a brightness
   *  of 1.08 as +8). */
  factor?: number;
  offset?: number;
}

/** One animatable number: the value at the playhead, and its keyframe controls. Typing into a
 *  keyframed value writes the keyframe at the playhead. Subscribed to the playhead here, inside
 *  the row, so playback repaints the animated values and not the inspector around them. */
export function AnimRow({ label, value, fallback, from, durationInFrames, onChange, labels, factor = 1, offset = 0, ...field }: AnimRowProps) {
  const playhead = usePlayhead();
  const frameInClip = Math.min(Math.max(0, playhead - from), Math.max(0, durationInFrames - 1));
  const jump = useCallback((frame: number) => setPlayhead(from + frame), [from]);
  const { prev, next } = adjacentKeys(value, frameInClip);
  return (
    <SliderField
      label={label}
      value={valueAt(value, frameInClip, fallback) * factor + offset}
      onChange={(v, phase) => onChange(setValueAt(value, frameInClip, (v - offset) / factor), phase)}
      {...field}
      trailing={
        <KeyframeControls
          keyed={hasKeyAt(value, frameInClip)}
          animated={isKeyframed(value)}
          prev={prev}
          next={next}
          onJump={jump}
          onToggle={() => onChange(toggleKeyAt(value, frameInClip, fallback), "commit")}
          labels={labels}
        />
      }
    />
  );
}
