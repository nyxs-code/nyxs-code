import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Camera, Loader2, Scissors, Snowflake, Unlink } from "lucide-react";
import type { Translations } from "@/lib/i18n";
import { cutRanges, silencesInClip, type FrameRange } from "@/lib/video/cutRanges";
import { isUnreadable } from "@/lib/video/soundFormat";
import { clipEnd, type Clip, type Composition, type Timeline } from "@/lib/video/timelineSchema";
import { getPlayhead, subscribePlayhead, timelineActions } from "@/lib/video/timelineStore";
import * as videoApi from "@/lib/video/videoApi";
import { Button } from "@/components/ui/button";
import { withAssets } from "../media";
import { startStill } from "../render/renderJobs";
import { detachAudio, insertHold } from "./footageOps";
import { NumberInput, Section, SliderField } from "./fields";

type T = Translations["videoPanel"];
type Media = Extract<Clip, { type: "video" | "audio" }>;

/** The exact frame of the clip's asset (not the composition, whose other tracks would be baked
 *  into the hold); the composition's still at that frame if that fails. */
async function frameImage(workspace: string, slug: string, comp: Composition, clip: Media, playhead: number, name: string): Promise<string> {
  const rate = clip.type === "video" ? clip.playbackRate ?? 1 : 1;
  const secs = (clip.trimStart + (playhead - clip.from) * rate) / comp.fps;
  try {
    return await videoApi.assetFrame(workspace, slug, clip.assetId, secs);
  } catch {
    // An asset the backend can't take a frame from: the composition's still instead.
  }
  return videoApi.still(workspace, slug, comp.id, playhead, name);
}

/** Whether the playhead sits inside the clip. Follows it without repainting on every frame: it
 *  only re-renders when the answer flips. */
function useUnderPlayhead(clip: Pick<Clip, "from" | "durationInFrames">): boolean {
  const from = clip.from;
  const end = clipEnd(clip);
  return useSyncExternalStore(subscribePlayhead, () => getPlayhead() >= from && getPlayhead() < end);
}

/** The video's sound on a track of its own; only at normal speed, which the sound can't follow. */
export function DetachAudioButton({ clip, t }: { clip: Extract<Clip, { type: "video" }>; t: T }) {
  const sped = (clip.playbackRate ?? 1) !== 1;
  return (
    <span className="block [&>button]:disabled:pointer-events-none" data-tooltip={sped ? t.detachAudioSpeed : undefined}>
      <Button variant="secondary" className="h-7 w-full text-[12px]" disabled={sped} onClick={() => timelineActions.apply((tl, c) => detachAudio(tl, c, clip.id)?.timeline ?? tl)}>
        <Unlink className="h-3.5 w-3.5" />
        <span className="truncate">{t.detachAudio}</span>
      </Button>
    </span>
  );
}

/** Editing helpers for footage, by the tab they belong to: the silences of its sound, or one of
 *  its frames (hold it, save it as a picture). */
export function FootageSection({ part, clip, comp, timeline, workspace, slug, t }: { part: "sound" | "frame"; clip: Media; comp: Composition; timeline: Timeline; workspace: string; slug: string; t: T }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [holdSecs, setHoldSecs] = useState(2);
  const [thresholdDb, setThresholdDb] = useState(-40);
  const [minSilenceMs, setMinSilenceMs] = useState(600);
  const [paddingMs, setPaddingMs] = useState(150);
  const underPlayhead = useUnderPlayhead(clip);
  const base = (clip.name ?? clip.id).replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "-");

  const run = async (key: string, fn: () => Promise<string | null>) => {
    setBusy(key);
    setNote(null);
    try {
      const text = await fn();
      if (text) setNote({ text });
    } catch (e) {
      setNote({ text: isUnreadable(e) ? t.soundCantRead : e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setBusy(null);
    }
  };

  const freeze = () =>
    run("freeze", async () => {
      const frame = getPlayhead();
      const path = await frameImage(workspace, slug, comp, clip, frame, `${base}-hold-${frame}`);
      const [image] = await videoApi.importMedia(workspace, slug, [path]);
      if (!image) return null;
      timelineActions.apply((tl, c) => {
        const r = insertHold(withAssets(tl, [image]), c, clip.id, frame, image, holdSecs * comp.fps);
        return r?.timeline ?? tl;
      });
      return null;
    });

  const extract = () =>
    run("still", async () => {
      const frame = getPlayhead();
      await startStill(workspace, slug, `${comp.name} · ${t.formats.png}`, comp.id, frame, `${base}-${frame}`);
      return t.stillSaved;
    });

  const removeSilences = () =>
    run("silences", async () => {
      const silences = (await videoApi.detectSilences(workspace, slug, clip.assetId, thresholdDb, minSilenceMs)) as FrameRange[];
      const asset = timeline.assets.find((a) => a.id === clip.assetId);
      const ranges = silencesInClip(clip, comp.fps, asset?.fps || comp.fps, silences, Math.round((paddingMs * comp.fps) / 1000));
      if (!ranges.length) return t.noSilences;
      let removed = 0;
      timelineActions.apply((tl, c) => {
        const r = cutRanges(tl, c, ranges);
        removed = r.removedFrames;
        return r.timeline;
      });
      return t.silencesRemoved.replace("{n}", String(ranges.length)).replace("{secs}", (removed / comp.fps).toFixed(1));
    });

  const action = (key: string, icon: ReactNode, label: string, onClick: () => void, disabled = false, hint?: string) => (
    <Button variant="secondary" className="h-7 w-full justify-start text-[12px]" disabled={!!busy || disabled} onClick={onClick} data-tooltip={hint}>
      {busy === key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : icon}
      <span className="truncate">{label}</span>
    </Button>
  );

  return (
    <Section title={part === "sound" ? t.removeSilences : t.frame}>
      {part === "frame" && (
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            {action("freeze", <Snowflake className="h-3.5 w-3.5" />, t.freezeFrame, () => void freeze(), !underPlayhead, !underPlayhead ? t.playheadOutside : undefined)}
          </div>
          <NumberInput aria-label={t.holdFor} className="max-w-[64px] flex-none [&_input]:h-7" value={holdSecs} min={0.1} max={60} step={0.5} precision={1} suffix="s" onChange={(v) => setHoldSecs(v)} />
        </div>
      )}
      {part === "frame" && action("still", <Camera className="h-3.5 w-3.5" />, t.extractStill, () => void extract(), !underPlayhead, !underPlayhead ? t.playheadOutside : undefined)}
      {part === "sound" && (
        <>
          <SliderField label={t.silenceThreshold} value={thresholdDb} range={[-80, -10]} min={-80} max={-10} suffix="dB" onChange={(v) => setThresholdDb(v)} />
          <SliderField label={t.minSilence} value={minSilenceMs} range={[100, 3000]} min={100} max={10000} step={50} suffix="ms" onChange={(v) => setMinSilenceMs(v)} />
          <SliderField label={t.silencePadding} value={paddingMs} range={[0, 1000]} min={0} max={2000} step={10} suffix="ms" onChange={(v) => setPaddingMs(v)} />
          {action("silences", <Scissors className="h-3.5 w-3.5" />, t.removeSilences, () => void removeSilences())}
        </>
      )}
      {note && <p className={note.error ? "text-[11.5px] leading-snug text-red-600 dark:text-red-400" : "text-[11.5px] leading-snug text-text-300"}>{note.text}</p>}
    </Section>
  );
}
