import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { useTranslations, type Translations } from "@/lib/i18n";
import { locateClip } from "@/lib/video/timelineOps";
import type { Composition } from "@/lib/video/timelineSchema";
import { useComposition, useTimeline, useTimelineStore } from "@/lib/video/timelineStore";
import { Button } from "@/components/ui/button";
import { canFill, changeFit, closeGap, dismissReplaceNotice, fillBySlowing, replaceOldSound, type ReplaceNotice as Notice } from "./replaceActions";
import { clipBox, focusTimeline } from "./clipElement";
import { secondsText } from "./seconds";

const GAP = 8;

/** What didn't match after replacing a clip's file, over the clip, with what can be done about it.
 *  It goes at the next change of that clip: by then it would be telling something else. */
export function ReplaceNotice({ notice }: { notice: Notice }) {
  const comp = useComposition();
  const now = comp ? locateClip(comp, notice.clip.id)?.clip : null;
  const stale = now !== notice.clip;
  useEffect(() => {
    if (stale) dismissReplaceNotice();
  }, [stale]);
  if (!comp || stale) return null;
  return <Card notice={notice} comp={comp} />;
}

function shapeTitle(notice: Notice, comp: Composition, t: Translations["videoPanel"]): string {
  const { width = 0, height = 0, name } = notice.asset;
  const text = height > width && comp.width > comp.height ? t.replaceVertical : width > height && comp.height > comp.width ? t.replaceHorizontal : t.replaceOtherShape;
  return text.replace("{name}", name);
}

function Card({ notice, comp }: { notice: Notice; comp: Composition }) {
  const t = useTranslations().videoPanel;
  const timeline = useTimeline();
  const compositionId = useTimelineStore((s) => s.compositionId);
  const ref = useRef<HTMLDivElement>(null);
  const { note, clip, asset } = notice;

  // Over the clip, wherever scrolling, zooming or another window size leaves it. Read from the
  // page: the timeline's own layout isn't known out here.
  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current;
      const at = clipBox(clip.id);
      if (!el || !at) return;
      const r = el.getBoundingClientRect();
      const above = at.top - r.height - GAP;
      el.style.left = `${Math.max(GAP, Math.min(at.left, window.innerWidth - r.width - GAP))}px`;
      el.style.top = `${above >= GAP ? above : Math.min(at.bottom + GAP, window.innerHeight - r.height - GAP)}px`;
      el.style.visibility = "visible";
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  });

  const secs = (frames: number) => secondsText(frames / comp.fps);
  const press = (act: () => void) => () => {
    act();
    focusTimeline(clip.id);
  };
  const parts: ReactNode[] = [];
  if (note.missingFrames > 0) {
    const fill = canFill(timeline, compositionId, notice);
    parts.push(
      <Part key="short" title={t.replaceShorter.replace("{name}", asset.name).replace("{secs}", secs(clip.durationInFrames)).replace("{missing}", secs(note.missingFrames))} text={note.curveCut ? t.replaceCurveCut : note.canClose ? t.replaceGapLeft : t.replaceEndsBefore}>
        {fill && <Button variant="primary" className="px-2.5 text-[12.5px]" onClick={press(() => fillBySlowing(notice))}>{t.replaceSlow}</Button>}
        {note.canClose && <Plain onClick={press(() => closeGap(notice))}>{t.replaceCloseGap}</Plain>}
      </Part>,
    );
  }
  if (note.shape) {
    const { fills, at } = note.shape;
    const text = fills ? (at === "sides" ? t.replaceCropSides : t.replaceCropTop) : at === "sides" ? t.replaceBarsSides : t.replaceBarsTop;
    parts.push(
      <Part key="shape" title={shapeTitle(notice, comp, t)} text={text}>
        <Plain onClick={press(() => changeFit(notice))}>{fills ? t.replaceShowWhole : t.replaceFillScreen}</Plain>
      </Part>,
    );
  }
  if (note.covers > 0) parts.push(<Part key="covers" title={t.replaceCovers} text={t.replaceCoversHint} />);
  if (note.lost.includes("sound")) parts.push(<Part key="sound" text={t.replaceLostSound} />);
  if (note.lost.includes("zoom")) parts.push(<Part key="zoom" text={t.replaceLostZoom} />);
  if (note.oldSound.length > 0) {
    parts.push(
      <Part key="old-sound" text={t.replaceOldSound}>
        {asset.kind === "video" && <Plain onClick={press(() => replaceOldSound(notice))}>{t.replaceOldSoundToo}</Plain>}
      </Part>,
    );
  }
  if (note.oldCaptions) parts.push(<Part key="captions" text={t.replaceOldCaptions} />);

  return (
    <div
      ref={ref}
      role="status"
      data-webview-hole
      className="fixed z-40 w-[min(372px,calc(100vw-16px))] rounded-[8px] border border-bg-300 bg-bg-100 py-2.5 pl-3 pr-10 shadow-lg"
      // Placed before it's seen; a clip scrolled out of the drawn part has no box to go by.
      style={{ visibility: "hidden" }}
    >
      <button type="button" onClick={press(dismissReplaceNotice)} aria-label={t.dismiss} className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-[6px] text-text-300 hover:bg-bg-200 hover:text-text-100">
        <X className="h-3.5 w-3.5" />
      </button>
      <div className="space-y-2.5">{parts}</div>
    </div>
  );
}

function Plain({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <Button variant="ghost" className="bg-bg-200 px-2.5 text-[12.5px] text-text-100" onClick={onClick}>{children}</Button>;
}

function Part({ title, text, children }: { title?: string; text: string; children?: ReactNode }) {
  return (
    <div>
      {title && <p className="break-words text-[13px] font-semibold leading-snug text-text-100">{title}</p>}
      <p className="mt-0.5 text-[12px] leading-snug text-text-300">{text}</p>
      <div className="mt-2 flex flex-wrap gap-1.5 empty:hidden">{children}</div>
    </div>
  );
}
