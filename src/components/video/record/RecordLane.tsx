import { useEffect, useRef } from "react";
import { useTranslations } from "@/lib/i18n";
import { PEAKS_PER_SEC, subscribeLevel, useRecorder, voicePeaks } from "@/lib/video/recorder";

const HEIGHT = 34;

/** The voice growing under the tracks as it is recorded, where its clip will be. */
export function RecordLane({ compositionId, top, zoom, fps, viewLeft, viewRight }: { compositionId: string | null; top: number; zoom: number; fps: number; viewLeft: number; viewRight: number }) {
  const t = useTranslations().videoRecord;
  const s = useRecorder();
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const on = s.phase === "recording" && s.kind === "voice" && s.compositionId === compositionId;
  const left = s.frame * zoom;

  useEffect(() => {
    if (on) boxRef.current?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }, [on]);

  // Saved, its clip may be on a new track, out of sight.
  useEffect(() => {
    if (s.placed) document.querySelector(`[data-clip-id="${CSS.escape(s.placed)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }, [s.placed]);

  useEffect(() => {
    if (!on) return;
    let due = 0;
    const paint = () => {
      due = 0;
      const box = boxRef.current;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!box || !canvas || !ctx) return;
      const peaks = voicePeaks();
      const step = (fps / PEAKS_PER_SEC) * zoom;
      const width = Math.max(2, peaks.length * step);
      box.style.width = `${width}px`;
      // Only what is on screen: an hour of it is far wider than a canvas can be.
      const from = Math.max(0, Math.min(width, viewLeft - left));
      const shown = Math.max(1, Math.min(width, viewRight - left) - from);
      canvas.style.left = `${from}px`;
      canvas.style.width = `${shown}px`;
      const scale = window.devicePixelRatio || 1;
      canvas.width = Math.round(shown * scale);
      canvas.height = Math.round(HEIGHT * scale);
      ctx.scale(scale, scale);
      ctx.fillStyle = "#fca5a5";
      const jump = Math.max(1, Math.ceil(3 / step));
      for (let i = Math.floor(from / step / jump) * jump; i < peaks.length && i * step < from + shown; i += jump) {
        let peak = 0;
        for (let k = i; k < Math.min(peaks.length, i + jump); k++) peak = Math.max(peak, peaks[k]);
        const h = Math.max(1, Math.sqrt(peak) * (HEIGHT - 8));
        ctx.fillRect(i * step - from, (HEIGHT - h) / 2, Math.max(1, step * jump - 1.2), h);
      }
    };
    const later = () => {
      due ||= requestAnimationFrame(paint);
    };
    later();
    const off = subscribeLevel(later);
    return () => {
      off();
      cancelAnimationFrame(due);
    };
  }, [on, fps, zoom, left, viewLeft, viewRight]);

  if (!on) return null;
  return (
    <div ref={boxRef} className="pointer-events-none absolute z-[5] overflow-hidden rounded-[6px] bg-red-900 shadow-[inset_0_0_0_1.5px_#f87171]" style={{ left, top, height: HEIGHT }}>
      <canvas ref={canvasRef} className="absolute top-0" style={{ height: HEIGHT }} />
      <span className="absolute left-[5px] top-[9px] whitespace-nowrap rounded-[4px] bg-red-900 px-1.5 text-[11px] font-semibold leading-[15px] text-red-100">{t.voice}</span>
    </div>
  );
}
