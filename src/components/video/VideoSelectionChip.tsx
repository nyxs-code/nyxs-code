import { useEffect, useRef, useState } from "react";
import { Film, X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { VideoDrawing } from "@/lib/video/drawing";
import type { VideoSelection } from "@/lib/video/editorSelection";
import { DrawingThumb } from "./marks/DrawingThumb";
import { formatClock, formatDuration } from "./timecode";
import { selectionWhat, selectionWhen } from "./videoSelectionLabel";

/** What goes with a message about the video: "2 clips 0:04 – 0:07" for one sent with "Ask Nyxs…", or "2 drawings
 *  · 0:05" with its picture for one drawn over it. While the pointer is over it, a card with what Nyxs got (the
 *  same data as the block it reads). With `onRemove` it's still in the message box, and can be taken off. */
export function VideoSelectionChip({ selection, onRemove }: { selection: VideoSelection; onRemove?: () => void }) {
  const words = useTranslations();
  const t = words.videoTimeline;
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);
  const show = () => {
    window.clearTimeout(closeTimer.current);
    setOpen(true);
  };
  // A short delay lets the pointer travel from the chip to the card without closing it.
  const hide = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), 150);
  };
  const when = selectionWhen(selection, formatDuration);
  const s = selection;
  const { drawing } = s;
  const inOut = s.inPoint === null && s.outPoint === null ? "–" : `${s.inPoint ?? 0}–${s.outPoint ?? "…"}`;
  return (
    <div className={cn("relative max-w-full animate-fade-in", onRemove && "self-start")} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      <div
        tabIndex={0}
        className={cn(
          "inline-flex max-w-[260px] items-center rounded-[6px] border border-bg-300 bg-bg-100 text-[13px] text-text-200 outline-none focus-visible:ring-1 focus-visible:ring-accent",
          drawing ? "gap-2 py-1.5 pl-1.5 pr-[11px] leading-5" : "gap-1.5 px-3 py-2",
        )}
      >
        {drawing ? (
          <>
            <DrawingThumb drawing={drawing} />
            <span className="min-w-0 truncate">
              {drawing.marks.length === 1 ? t.selOneDrawing : t.selDrawings.replace("{n}", String(drawing.marks.length))} <span className="text-text-400">· {drawnWhen(drawing, s.fps)}</span>
            </span>
          </>
        ) : (
          <>
            <Film className="h-3.5 w-3.5 shrink-0 text-text-300" aria-hidden />
            <span className="min-w-0 truncate">{selectionWhat(s, t)}</span>
            {when && <span className="shrink-0 text-text-400">{when}</span>}
          </>
        )}
      </div>
      {onRemove && open && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={words.chatInput.removeItem}
          className="absolute -right-2 -top-2 z-10 rounded-full border border-bg-300 bg-bg-100 p-0.5 text-text-400 shadow-sm transition-colors hover:text-text-100"
        >
          <X className="h-3 w-3" />
        </button>
      )}
      {open && (
        <div className={cn("absolute bottom-full z-50 pb-2", onRemove ? "left-0" : "right-0")}>
          <div className="w-80 max-h-[340px] overflow-y-auto rounded-[8px] border border-bg-300 bg-bg-100 p-3 text-left text-[13px] shadow-lg custom-scrollbar">
            {drawing && <DrawnCard drawing={drawing} />}
            <p className="text-text-300">{t.selTitle}</p>
            <dl className="mt-2 grid grid-cols-[86px_minmax(0,1fr)] gap-x-3 gap-y-1">
              <dt className="text-text-400">{t.selProject}</dt>
              <dd className="break-words font-mono text-[12px] text-text-100">
                {s.slug} · {s.compositionId}
              </dd>
              {s.clips.length > 0 && (
                <>
                  <dt className="text-text-400">{t.selClipsRow}</dt>
                  <dd className="break-words font-mono text-[12px] text-text-100">
                    {s.clips.map((c) => (
                      <span key={c.id} className="block">
                        {c.id} {t.clipTypes[c.type]}, {t.selTrack.replace("{track}", c.trackId)}, {c.from}–{c.to}
                      </span>
                    ))}
                  </dd>
                </>
              )}
              {s.point && (
                <>
                  <dt className="text-text-400">{t.selPoint}</dt>
                  <dd className="break-words font-mono text-[12px] text-text-100">
                    {s.point.frame}
                    {s.point.trackId && `, ${t.selTrack.replace("{track}", s.point.trackId)}`}
                  </dd>
                </>
              )}
              {s.marker && (
                <>
                  <dt className="text-text-400">{t.marker}</dt>
                  <dd className="break-words font-mono text-[12px] text-text-100">
                    {s.marker.id} · {s.marker.frame}
                    {s.marker.label && ` «${s.marker.label}»`}
                  </dd>
                </>
              )}
              <dt className="text-text-400">{t.selPlayhead}</dt>
              <dd className="font-mono text-[12px] text-text-100">{s.playhead}</dd>
              <dt className="text-text-400">{t.selInOut}</dt>
              <dd className="font-mono text-[12px] text-text-100">{inOut}</dd>
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}

/** The moment drawn on, or the first and the last. */
function drawnWhen({ marks }: VideoDrawing, fps: number): string {
  const frames = marks.map((m) => m.frame);
  const [from, to] = [Math.min(...frames), Math.max(...frames)].map((f) => formatClock(f, fps));
  return from === to ? from : `${from} – ${to}`;
}

/** The pictures the message has, big enough to see the marks, and the clips under each one. The small picture of
 *  the message box has no marks on it: they are in its list. */
function DrawnCard({ drawing }: { drawing: VideoDrawing }) {
  const t = useTranslations().videoTimeline;
  return (
    <div className="mb-3">
      {drawing.pictures.map((p) => p.dataUrl && <img key={p.frame} src={p.dataUrl} alt="" className="mb-2 max-h-40 max-w-full rounded-[6px]" />)}
      <ul className="grid gap-1 text-[12px]">
        {drawing.marks.map((m) => (
          <li key={m.n} className="flex min-w-0 items-center gap-2">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/20" style={{ background: m.color }} />
            <span className="tabular-nums text-text-400">{m.n}</span>
            <span className="min-w-0 truncate text-text-100">{m.clips?.length ? m.clips.slice(0, 2).map((c) => c.label ?? t.clipTypes[c.type]).join(", ") : "–"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
