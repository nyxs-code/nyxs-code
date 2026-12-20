import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { describeError } from "@/lib/ipc";
import { useTranslations } from "@/lib/i18n";
import { shotFrames, shotsOfClip, splitIntoShots } from "@/lib/video/shots";
import { locateClip } from "@/lib/video/timelineOps";
import type { Clip, VideoClip } from "@/lib/video/timelineSchema";
import { getTimelineState, timelineActions, useComposition, useTimelineStore } from "@/lib/video/timelineStore";
import { JobCancelled } from "@/lib/video/toolJob";
import type { ShotTimes } from "@/lib/video/videoApi";
import { Toggle } from "../inspector/fields";
import { closeShots, markShots, useOpenShots, useShotMarks, type OpenShots } from "./shotsPanel";

/** "Separate into shots…" of a clip's menu: it looks for the cuts of what the clip plays, marks them on it, and
 *  cuts only when the user says so. */

const WIDTH = 300;
const HEIGHT = 140;

export function ShotsPopover() {
  const open = useOpenShots();
  const comp = useComposition();
  const clip = open && comp ? locateClip(comp, open.clipId)?.clip : undefined;
  return open && comp && clip?.type === "video" ? <Panel key={open.clipId} open={open} clip={clip} compId={comp.id} fps={comp.fps} /> : null;
}

function Panel({ open, clip, compId, fps }: { open: OpenShots; clip: VideoClip; compId: string; fps: number }) {
  const tr = useTranslations();
  const t = tr.videoPanel;
  const project = useTimelineStore((s) => s.project);
  const [shots, setShots] = useState<ShotTimes | null>(null);
  const [fades, setFades] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // As it opened: only the agent can edit the clip with the panel over it, and then the frames are counted
  // again from the same times.
  const [asked] = useState({ project, clip, fps, failed: t.shotsFailed, tr });

  useEffect(() => {
    if (!asked.project) return;
    const abort = new AbortController();
    const { workspace, slug } = asked.project;
    shotsOfClip(workspace, slug, asked.clip, asked.fps, { signal: abort.signal, onProgress: (_, p) => p !== null && setProgress(p) })
      .then((found) => {
        setShots(found);
        // With nothing but fades, leaving them out would say there is one shot.
        setFades(!found.cuts.length && found.fades.length > 0);
      })
      .catch((e: unknown) => {
        if (!(e instanceof JobCancelled)) setError(asked.failed.replace("{error}", describeError(e, asked.tr)));
      });
    return () => abort.abort();
  }, [asked]);

  const frames = useMemo(() => (shots ? shotFrames(clip, fps, shots, fades) : []), [clip, fps, shots, fades]);
  useEffect(() => markShots(clip.id, frames), [clip.id, frames]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      closeShots();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const split = () => {
    if (getTimelineState().compositionId === compId) timelineActions.apply((tl, c) => splitIntoShots(tl, c, clip.id, frames).timeline);
    closeShots();
  };
  const left = Math.max(4, Math.min(open.x, window.innerWidth - WIDTH - 4));
  const top = Math.max(4, Math.min(open.y - HEIGHT, window.innerHeight - HEIGHT - 4));
  const n = frames.length + 1;
  return (
    <>
      <div className="fixed inset-0 z-[90]" onPointerDown={closeShots} aria-hidden />
      <div data-mod-menu data-webview-hole role="dialog" aria-label={t.shotsMenu} className="fixed z-[91] rounded-[8px] border border-bg-300 bg-bg-100 p-3 shadow-lg" style={{ left, top, width: WIDTH }}>
        {error ? (
          <p role="alert" className="text-[12px] leading-snug text-danger">{error}</p>
        ) : !shots ? (
          <>
            <p className="text-[13px] font-semibold text-text-100">{t.shotsLooking}</p>
            <div role="progressbar" aria-label={t.shotsLooking} aria-valuenow={Math.round(progress * 100)} className="mt-3 h-1 overflow-hidden rounded-[2px] bg-bg-200">
              <span className="block h-full rounded-[2px] bg-accent transition-[width]" style={{ width: `${progress * 100}%` }} />
            </div>
          </>
        ) : (
          <>
            <p role="status" className="text-[13px] font-semibold text-text-100">{n === 1 ? t.shotsOne : t.shotsCount.replace("{n}", String(n))}</p>
            {shots.fades.length > 0 && (
              <div className="mt-2.5 flex items-center gap-2 text-[12px] text-text-200">
                <span className="min-w-0 flex-1">{t.shotsFades}</span>
                <Toggle on={fades} onChange={setFades} label={t.shotsFades} />
              </div>
            )}
          </>
        )}
        <div className="mt-3 flex justify-end gap-1.5">
          <Button variant="ghost" className="h-7 px-2.5 text-[12px]" onClick={closeShots}>{error || (shots && n === 1) ? t.shotsClose : t.reframeCancel}</Button>
          {shots && n > 1 && <Button variant="primary" className="h-7 px-2.5 text-[12px]" onClick={split}>{t.shotsApply.replace("{n}", String(n))}</Button>}
        </div>
      </div>
    </>
  );
}

/** Where the clip would be cut, over it, while the panel is open. */
export function ShotMarks({ clip, zoom, visFrom, visTo }: { clip: Clip; zoom: number; visFrom: number; visTo: number }) {
  const frames = useShotMarks(clip.id);
  return frames?.map((f) => {
    const x = (f - clip.from) * zoom;
    return x >= visFrom && x <= visTo ? <span key={f} data-shot-mark className="pointer-events-none absolute inset-y-0 z-[1] -ml-px w-0.5 bg-accent" style={{ left: x }} /> : null;
  });
}
